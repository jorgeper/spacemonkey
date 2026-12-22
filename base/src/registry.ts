import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { RpcError } from "../../src/index.ts";
import { acquireLock, LockHeldError, releaseLock } from "../../src/lock.ts";
import { AppName, localFolder, Version } from "./inspect.ts";

export const InstallationId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const Repository = z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}$/i);
export const Folder = z.string().refine(localFolder).refine((s) => !/[\x00-\x1f?#=@]|:\/\//.test(s));
export const Commit = z.string().regex(/^[a-f0-9]{7,64}$/);
export const Port = z.int().min(1).max(65535);
const Origin = z.httpUrl().regex(/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/?$/i)
  .refine((s) => URL.parse(s)?.port !== "0");
export const AdminOrigin = z.union([z.literal("local"), z.httpUrl().regex(/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?(?:\/[\w-]+)*$/i)]);

export const Backup = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  createdAt: z.iso.datetime(),
  folder: Folder.optional(),
  appVersion: Version.optional(),
  commit: Commit.optional(),
  formatVersion: z.int().positive().optional(),
  reason: z.enum(["manual", "before-restore", "before-update", "before-rollback"]).optional(),
});

const BuildChange = z.strictObject({
  at: z.iso.datetime(), action: z.enum(["install", "update", "rollback"]),
  kind: z.enum(["trial", "release"]), version: Version, commit: Commit,
});
export const Digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);

const Source = z.strictObject({
  folder: Folder,
  main: Folder.optional(),
  declaredVersion: Version.nullable().default(null),
});

// Missing observations are not evidence that an app is stopped or has no backups.
export const Installation = z.strictObject({
  id: InstallationId,
  name: AppName,
  repository: Repository.optional(),
  lastRelease: z.strictObject({ version: Version, commit: Commit, digest: Digest }).optional(),
  sourceOnly: z.literal(true).optional(),
  source: Source.nullable().default(null),
  snapshot: z.strictObject({
    folder: Folder,
    kind: z.enum(["release", "trial", "preview"]).nullable().default(null),
    generatorCommit: Commit.optional(),
    digest: Digest.optional(),
    version: Version.nullable().default(null),
    commit: Commit.nullable().default(null),
  }).nullable().default(null),
  previous: z.strictObject({
    slot: z.uuid(), version: Version, commit: Commit, source: Source.nullable(), kind: z.enum(["trial", "release"]).optional(), digest: Digest.optional(),
  }).optional(),
  history: z.array(BuildChange).max(50).optional(),
  home: Folder.nullable().default(null),
  startup: z.enum(["manual", "scheduled-task", "launch-agent"]).nullable().default(null),
  corePort: Port.nullable().default(null),
  pagePort: Port.nullable().default(null),
  network: z.enum(["local", "tailscale", "dev-tunnel"]).nullable().default(null),
  origin: Origin.nullable().default(null),
  runtime: z.strictObject({
    observedAt: z.iso.datetime(),
    state: z.enum(["running", "stopped"]),
    version: Version.nullable().default(null),
    commit: Commit.nullable().default(null),
    health: z.enum(["healthy", "unhealthy"]).nullable().default(null),
    admin: AdminOrigin.nullable().optional(),
  }).nullable().default(null),
  backupFolder: Folder.optional(),
  backups: z.array(Backup).nullable().default(null),
});
export type Installation = z.infer<typeof Installation>;

const Registry = z.strictObject({ version: z.literal(1), installations: z.array(Installation), retained: z.array(Installation).default([]) });
const maxBytes = 1024 * 1024;

async function privateState(home: string) {
  const state = join(home, "state");
  const dir = await lstat(state);
  if (!dir.isDirectory() || (process.platform !== "win32" && (dir.mode & 0o077) !== 0)) {
    throw new RpcError("invalid_registry", "Use Base's private state directory for the registry.");
  }
  return state;
}

async function registry(home: string) {
  let data: unknown;
  try {
    const file = join(await privateState(home), "installations.json");
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info) return { installations: [] as Installation[], retained: [] as Installation[] };
    if (!info.isFile() || info.size > maxBytes) {
      throw new RpcError("invalid_registry", "Use a regular registry file no larger than 1 MiB.");
    }
    data = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw new RpcError("invalid_registry", "The installation registry is not valid JSON.");
    if (error instanceof RpcError || !(error instanceof Error && "code" in error)) throw error;
    throw new RpcError("unreadable", "Cannot read the installation registry.");
  }
  const parsed = Registry.safeParse(data);
  if (!parsed.success) {
    const index = parsed.error.issues[0]?.path[1];
    const message = typeof index === "number" ? `Check installation record ${index + 1}.` : "Expected a version 1 installation registry.";
    throw new RpcError("invalid_registry", message);
  }
  const rows = [...parsed.data.installations, ...parsed.data.retained];
  if (new Set(rows.map((row) => row.id)).size !== rows.length) {
    throw new RpcError("invalid_registry", "Each installation needs a different ID.");
  }
  parsed.data.installations.sort((a, b) => a.id.localeCompare(b.id));
  return parsed.data;
}

export async function readRegistry(home: string): Promise<Installation[]> {
  return (await registry(home)).installations;
}

// The registry is one file. Reserve IDs and ports under the same lock as publication.
export async function withRegistry<T>(home: string, change: (rows: Installation[], save: () => Promise<void>, retained: Installation[]) => Promise<T>): Promise<T> {
  const state = await privateState(home);
  const lock = join(state, "installations.lock");
  try {
    acquireLock(lock);
  } catch (error) {
    if (error instanceof LockHeldError) throw new RpcError("busy", "Another installation change is in progress.");
    throw error;
  }
  try {
    const { installations: rows, retained } = await registry(home);
    return await change(rows, async () => {
      if (retained.some(old => rows.some(row => row.id === old.id))) throw new RpcError("taken", "This ID has retained app data.");
      const text = JSON.stringify({ version: 1, installations: rows, retained: retained.length ? retained : undefined }, null, 2) + "\n";
      if (Buffer.byteLength(text) > maxBytes) throw new RpcError("invalid_registry", "The registry would exceed 1 MiB.");
      const temp = join(state, `installations-${crypto.randomUUID()}.tmp`);
      try {
        await writeFile(temp, text, { flag: "wx", mode: 0o600 });
        await rename(temp, join(state, "installations.json"));
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
    }, retained);
  } finally {
    releaseLock(lock);
  }
}
