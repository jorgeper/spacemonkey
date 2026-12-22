import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { type Ctx, method, RpcError } from "../../src/index.ts";
import { AppName, inspectManifest, Version } from "./inspect.ts";
import { asset, bundle, bundleName, hash, machine, Target, unpack } from "./package.ts";
import { Commit, Digest, Installation, InstallationId, Repository } from "./registry.ts";
import { appPaths, commitFiles, git } from "./snapshot.ts";
import { connectedCheckout, github } from "./source.ts";

const selection = z.object({ id: InstallationId, repository: Repository });
const published = z.object({ version: Version, prerelease: z.boolean(), published: z.iso.datetime(), digest: Digest.nullable(),
  download: z.object({ id: z.int().positive(), size: z.int().positive() }).optional() });
export const Releases = z.object({ machine: Target.nullable(), builds: z.array(published) });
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
  return { files, bytes, commit, digest: hash(bytes) };
}

const Asset = z.object({ name: z.string(), state: z.string(), digest: z.string().nullish(), id: z.int().optional(), size: z.int().optional() });
const Published = z.object({
  tag_name: z.string(), draft: z.boolean(), prerelease: z.boolean(), published_at: z.string().nullable(), assets: z.array(Asset),
});

export function catalog(data: unknown, name: string, target = machine): Releases {
  const builds = z.array(Published).parse(data).flatMap(release => {
    const version = release.tag_name.slice(1);
    if (release.draft || !release.published_at || !release.tag_name.startsWith("v") || !Version.safeParse(version).success) return [];
    const portable = target && target === machine && release.assets.find(a => a.state === "uploaded" && a.name === bundleName(name, version));
    const asset = portable || (target && release.assets.find(a => a.state === "uploaded" && a.name === filename(name, version, target)));
    return [{ version, published: release.published_at, prerelease: release.prerelease,
      download: portable && portable.id && portable.size ? { id: portable.id, size: portable.size } : undefined,
      digest: Digest.safeParse(asset?.digest).data ?? null }];
  });
  return { machine: target ?? null, builds };
}

export async function publishedBuilds(repository: string, name: string) {
  const text = await github(["api", "--hostname", "github.com", `repos/${repository}/releases?per_page=50`]);
  return catalog(JSON.parse(text), name);
}

export async function downloadBuild(repository: string, name: string, version: string, digest: string, releases: Releases) {
  const match = releases.builds.find(r => r.version === version && r.digest === digest)?.download;
  if (!match) throw new RpcError("changed", "Check the published package again.");
  return unpack(await asset(repository, match.id, match.size), name, version, digest);
}

async function list(ctx: Ctx, input: z.infer<typeof selection>) {
  const row = Installation.parse(await ctx.call("app.status", { id: input.id }));
  if (row.repository && row.repository !== input.repository) throw new RpcError("changed", "The installation's repository changed.");
  const root = row.repository ? null : (await connectedCheckout(ctx, input)).root;
  return { row, root, releases: await publishedBuilds(input.repository, row.name) };
}

export async function verifyRelease(ctx: Ctx, input: Review) {
  const { root, row, releases } = await list(ctx, input);
  if (!machine || row.snapshot?.commit !== input.installed ||
      !releases.builds.some(r => r.version === input.version && r.digest === input.digest)) {
    throw new RpcError("changed", "The installation or published package changed. Check releases again.");
  }
  if (releases.builds.some(r => r.version === input.version && r.download)) {
    const build = await downloadBuild(input.repository, row.name, input.version, input.digest, releases);
    return { ...build, folder: row.source?.folder };
  }
  if (!root) throw new RpcError("unsupported", "This release needs a development checkout. Choose a bundled release.");
  const build = await buildPackage(root, row.name, input.version, machine);
  if (build.digest !== input.digest) throw new RpcError("invalid", "The local tag does not reproduce the published package. Nothing was installed.");
  return { ...build, name: row.name, folder: row.source!.folder, portable: false };
}

export const releaseReads = {
  "app.releases": method({
    about: "Check recent published app releases and packages for this computer.", input: selection, output: Releases,
    run: async (ctx, input) => (await list(ctx, input)).releases,
  }),
  "app.verify": method({
    about: "Verify the bundle or local tag against the published package for this computer.", input: Review, output: Commit,
    run: async (ctx, input) => (await verifyRelease(ctx, input)).commit,
  }),
};

// Build only. Publication, installation and choosing a tag are separate decisions.
if (import.meta.main) {
  const [root, name, version, target, portable] = z.tuple([z.string(), AppName, Version, Target, z.literal("--bundle").optional()]).parse(process.argv.slice(2));
  if (portable && target !== machine) throw new Error("Build a bundle on its target operating system and architecture.");
  const pkg = await buildPackage(root, name, version, target);
  const file = portable ? bundleName(name, version) : filename(name, version, target);
  const bytes = portable ? await bundle(name, version, pkg) : pkg.bytes;
  await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  console.log(`${file} ${hash(bytes)}`);
}
