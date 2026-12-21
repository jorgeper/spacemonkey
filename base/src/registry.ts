import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { RpcError } from "../../src/index.ts";
import { AppName, localFolder, Version } from "./inspect.ts";

export const InstallationId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const Folder = z.string().refine(localFolder).refine((s) => !/[\x00-\x1f?#=@]|:\/\//.test(s));
const Commit = z.string().regex(/^[a-f0-9]{7,64}$/);
const Port = z.int().min(1).max(65535);
const Origin = z.httpUrl().regex(/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/?$/i)
  .refine((s) => URL.parse(s)?.port !== "0");

// Missing observations are not evidence that an app is stopped or has no backups.
export const Installation = z.strictObject({
  id: InstallationId,
  name: AppName,
  source: z.strictObject({
    folder: Folder,
    declaredVersion: Version.nullable().default(null),
  }).nullable().default(null),
  snapshot: z.strictObject({
    folder: Folder,
    kind: z.enum(["release", "trial"]).nullable().default(null),
    version: Version.nullable().default(null),
    commit: Commit.nullable().default(null),
  }).nullable().default(null),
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
  }).nullable().default(null),
  backups: z.array(z.strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    createdAt: z.iso.datetime(),
  })).nullable().default(null),
});
export type Installation = z.infer<typeof Installation>;

const Registry = z.strictObject({ version: z.literal(1), installations: z.array(Installation) });

export async function readRegistry(home: string): Promise<Installation[]> {
  const state = join(home, "state");
  const file = join(state, "installations.json");
  let data: unknown;
  try {
    const dir = await lstat(state);
    if (!dir.isDirectory() || (process.platform !== "win32" && (dir.mode & 0o077) !== 0)) {
      throw new RpcError("invalid_registry", "Use Base's private state directory for the registry.");
    }
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info) return [];
    if (!info.isFile() || info.size > 1024 * 1024) {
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
  const rows = parsed.data.installations;
  if (new Set(rows.map((row) => row.id)).size !== rows.length) {
    throw new RpcError("invalid_registry", "Each installation needs a different ID.");
  }
  return rows.sort((a, b) => a.id.localeCompare(b.id));
}
