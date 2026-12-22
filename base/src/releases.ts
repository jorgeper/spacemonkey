import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { type Ctx, method, RpcError } from "../../src/index.ts";
import { AppName, inspectManifest, Version } from "./inspect.ts";
import { Commit, Installation, InstallationId } from "./registry.ts";
import { appPaths, commitFiles, git } from "./snapshot.ts";
import { connectedCheckout, github } from "./source.ts";

const platform = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "unsupported";
const Target = z.enum(["windows-x64", "windows-arm64", "macos-x64", "macos-arm64"]);
const machine = Target.safeParse(`${platform}-${process.arch}`).data;
const Digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const selection = z.object({ id: InstallationId, repository: z.string() });
const published = z.object({ version: Version, prerelease: z.boolean(), published: z.iso.datetime(), digest: Digest.nullable() });
const Releases = z.object({ machine: Target.nullable(), builds: z.array(published) });
export type Releases = z.infer<typeof Releases>;
export const Review = selection.extend({ version: Version, digest: Digest, installed: Commit });
export type Review = z.infer<typeof Review>;
const filename = (name: string, version: string, target: string) => `${name}-v${version}-${target}.sm.json`;

// Rebuild from Git blobs rather than unpacking downloaded paths or running a release installer.
export async function buildPackage(root: string, name: string, version: string, target: z.infer<typeof Target>) {
  const tag = `refs/tags/v${Version.parse(version)}^{commit}`;
  const commit = (await git(root, ["--git-dir=.git", "rev-parse", "--verify", tag])).toString().trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new RpcError("invalid", "Cannot read the tagged commit.");
  const files = await commitFiles(root, commit, appPaths, "src/main.ts");
  const app = inspectManifest(files.find(f => f.path === "package.json")!.data.toString());
  if (app.name !== name || app.declaredVersion !== version) throw new RpcError("invalid", "The tag and app manifest do not match.");
  const bytes = JSON.stringify({ format: 1, name, version, target, commit,
    files: files.map(({ path, data }) => [path, data.toString("base64")]) });
  return { files, bytes, commit, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` };
}

const Asset = z.object({ name: z.string(), state: z.string(), digest: z.string().nullish() });
const Published = z.object({
  tag_name: z.string(), draft: z.boolean(), prerelease: z.boolean(), published_at: z.string().nullable(), assets: z.array(Asset),
});

export function catalog(data: unknown, name: string, target = machine): Releases {
  const builds = z.array(Published).parse(data).flatMap(release => {
    const version = release.tag_name.slice(1);
    if (release.draft || !release.published_at || !release.tag_name.startsWith("v") || !Version.safeParse(version).success) return [];
    const asset = target && release.assets.find(a => a.state === "uploaded" && a.name === filename(name, version, target));
    return [{ version, published: release.published_at, prerelease: release.prerelease,
      digest: Digest.safeParse(asset?.digest).data ?? null }];
  });
  return { machine: target ?? null, builds };
}

async function list(ctx: Ctx, input: z.infer<typeof selection>) {
  const { root } = await connectedCheckout(ctx, input);
  const row = Installation.parse(await ctx.call("app.status", { id: input.id }));
  const text = await github(["api", "--hostname", "github.com", `repos/${input.repository}/releases?per_page=50`]);
  return { row, root, releases: catalog(JSON.parse(text), row.name) };
}

export async function verifyRelease(ctx: Ctx, input: Review) {
  const { root, row, releases } = await list(ctx, input);
  if (!machine || row.snapshot?.commit !== input.installed ||
      !releases.builds.some(r => r.version === input.version && r.digest === input.digest)) {
    throw new RpcError("changed", "The installation or published package changed. Check releases again.");
  }
  const build = await buildPackage(root, row.name, input.version, machine);
  if (build.digest !== input.digest) throw new RpcError("invalid", "The local tag does not reproduce the published package. Nothing was installed.");
  return { ...build, name: row.name, folder: row.source!.folder };
}

export const releaseReads = {
  "app.releases": method({
    about: "Check recent published app releases and packages for this computer.", input: selection, output: Releases,
    run: async (ctx, input) => (await list(ctx, input)).releases,
  }),
  "app.verify": method({
    about: "Check a trusted local tag against the published package for this computer.", input: Review, output: Commit,
    run: async (ctx, input) => (await verifyRelease(ctx, input)).commit,
  }),
};

// Build only. Publication, installation and choosing a tag are separate decisions.
if (import.meta.main) {
  const [root, name, version, target] = z.tuple([z.string(), AppName, Version, Target]).parse(process.argv.slice(2));
  const pkg = await buildPackage(root, name, version, target);
  const file = filename(name, version, target);
  await writeFile(file, pkg.bytes, { flag: "wx", mode: 0o600 });
  console.log(`${file} ${pkg.digest}`);
}
