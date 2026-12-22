import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { repository } from "../../package.json";
import { RpcError } from "../../src/index.ts";

export const AppName = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export const Version = z.string().regex(/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/);

export function localFolder(folder: string): boolean {
  return isAbsolute(folder) && (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(folder));
}

const Manifest = z.object({
  name: AppName,
  version: Version,
  dependencies: z.object({ spacemonkey: z.string().trim().min(1) }),
  patchedDependencies: z.record(z.string(), z.string()).optional(),
});

export const SourceReport = z.object({
  name: z.string(),
  declaredVersion: z.string(),
  frameworkTag: z.string().nullable(),
  hasFrameworkPatch: z.boolean(),
});

export async function inspectSource(folder: string): Promise<z.infer<typeof SourceReport>> {
  if (!localFolder(folder)) {
    throw new RpcError("invalid", "Give the full path to the checkout on this computer.");
  }
  const file = join(folder, "package.json");
  let contents: string;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 1024 * 1024) {
      throw new RpcError("invalid", "Choose a regular package.json file no larger than 1 MiB.");
    }
    contents = await readFile(file, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error) || error instanceof RpcError) throw error;
    throw new RpcError("unreadable", "Cannot read package.json in that checkout.");
  }

  return inspectManifest(contents);
}

export function inspectManifest(contents: string): z.infer<typeof SourceReport> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(contents);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new RpcError("invalid", "The checkout's package.json is not valid JSON.");
  }
  const parsed = Manifest.safeParse(manifest);
  if (!parsed.success) throw new RpcError("invalid", "Expected a Space Monkey app with a name, version and framework dependency.");
  const { name, version, dependencies, patchedDependencies } = parsed.data;
  // A dependency spec can contain credentials or a private path. Only report a recognized release tag.
  const prefix = `${repository}#`;
  const spec = dependencies.spacemonkey;
  const tag = spec.startsWith(prefix) ? spec.slice(prefix.length) : "";
  return {
    name,
    declaredVersion: version,
    frameworkTag: /^v\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(tag) ? tag : null,
    hasFrameworkPatch: Object.keys(patchedDependencies ?? {}).some((key) => key.startsWith("spacemonkey@")),
  };
}
