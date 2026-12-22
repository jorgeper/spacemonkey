import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { RpcError } from "../../src/index.ts";
import { AppName, inspectManifest, Version } from "./inspect.ts";
import { appPaths, installDependencies, safePath, writeFiles } from "./snapshot.ts";

const os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "unsupported";
export const Target = z.enum(["windows-x64", "windows-arm64", "macos-x64", "macos-arm64"]);
export const machine = Target.safeParse(`${os}-${process.arch}`).data;
export const hash = (bytes: Buffer | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
export const bundleName = (name: string, version: string) => `${name}-v${version}-${machine}.bundle.json`;
const max = 128 * 1024 * 1024;
const invalid = () => new RpcError("invalid", "The release package is incomplete, unsafe or does not match this app, machine and digest.");
const Package = z.strictObject({
  format: z.literal(2), name: AppName, version: Version, target: Target,
  commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  files: z.array(z.tuple([z.string(), z.string()])).max(30000),
});

export function unpack(bytes: Buffer, name: string, version: string, digest: string) {
  if (!machine || bytes.length > max || hash(bytes) !== digest) throw invalid();
  let data: unknown;
  try { data = JSON.parse(bytes.toString()); }
  catch (error) { if (error instanceof SyntaxError) throw invalid(); throw error; }
  const parsed = Package.safeParse(data);
  if (!parsed.success || parsed.data.target !== machine || parsed.data.name !== name || parsed.data.version !== version) throw invalid();
  const seen = new Set<string>();
  const files = parsed.data.files.map(([path, encoded]) => {
    const key = path.normalize().toLowerCase();
    const modules = path.startsWith("node_modules/");
    if (seen.has(key) || !safePath(path, modules) || (!modules && !appPaths.includes(path.split("/")[0]!))) throw invalid();
    seen.add(key);
    const data = Buffer.from(encoded, "base64");
    if (data.toString("base64") !== encoded) throw invalid();
    return { path, data };
  });
  const manifest = files.find(file => file.path === "package.json");
  if (!manifest || !["src/app.ts", "src/main.ts", "bun.lock", "node_modules/spacemonkey/package.json"]
    .every(p => files.some(f => f.path === p))) throw invalid();
  const app = inspectManifest(manifest.data.toString());
  if (app.name !== name || app.declaredVersion !== version) throw invalid();
  return { name, version, commit: parsed.data.commit, files, portable: true };
}

// Bundle frozen production dependencies on the build machine, never during a target install.
export async function bundle(name: string, version: string, build: { commit: string; files: { path: string; data: Buffer }[] }) {
  if (!machine) throw new RpcError("unsupported", "Build on a supported target machine.");
  const root = await mkdtemp(join(tmpdir(), "base-package-"));
  try {
    await writeFiles(root, build.files);
    await installDependencies(root);
    const files = build.files.map(({ path, data }) => [path, data.toString("base64")]);
    const modules = join(root, "node_modules");
    for (const entry of await readdir(modules, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name).slice(root.length + 1).replaceAll("\\", "/");
      if (entry.isDirectory() || path.split("/").includes(".bin") || path.endsWith("/.bun-tag")) continue;
      if (!entry.isFile() || !safePath(path, true)) throw invalid();
      files.push([path, (await readFile(join(root, path))).toString("base64")]);
    }
    files.sort(([a], [b]) => a! < b! ? -1 : a! > b! ? 1 : 0);
    const bytes = Buffer.from(JSON.stringify({ format: 2, name, version, target: machine, commit: build.commit, files }));
    unpack(bytes, name, version, hash(bytes));
    return bytes;
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function asset(repository: string, id: number, size: number) {
  if (size <= 0 || size > max) throw invalid();
  const proc = Bun.spawn(["gh", "api", "--hostname", "github.com", `repos/${repository}/releases/assets/${id}`,
    "-H", "Accept: application/octet-stream"], {
    stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 120_000,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
  });
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const part of proc.stdout) {
    total += part.length;
    if (total > size) { proc.kill(); await proc.exited; throw invalid(); }
    chunks.push(Buffer.from(part));
  }
  if (await proc.exited !== 0 || total !== size) throw new RpcError("unavailable", "Cannot download the complete package. Check GitHub access.");
  return Buffer.concat(chunks);
}
