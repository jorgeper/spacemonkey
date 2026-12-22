import { lstat } from "node:fs/promises";
import { dirname, join, normalize, relative } from "node:path";
import { z } from "zod";
import { method, paths, RpcError } from "../../src/index.ts";
import { inspectManifest, Version } from "./inspect.ts";
import { Commit, Folder, Installation, InstallationId } from "./registry.ts";
import { git } from "./snapshot.ts";

const Place = z.object({
  label: z.string(), path: Folder, state: z.enum(["present", "missing", "unavailable", "unexpected type"]),
  branch: z.string().optional(), commit: Commit.optional(), version: Version.optional(),
});
const Locations = Installation.pick({ id: true, source: true, snapshot: true, runtime: true, previous: true }).extend({
  development: z.array(Place),
  files: z.array(Place),
  fileManager: z.enum(["Explorer", "Finder"]).nullable(),
  releases: z.object({ latest: z.string().nullable(), installedTags: z.array(z.string()).nullable() }).nullable(),
});
export type Locations = z.infer<typeof Locations>;

async function place(label: string, path: string, file = false): Promise<z.infer<typeof Place>> {
  try {
    const info = await lstat(path);
    const expected = file ? info.isFile() : info.isDirectory();
    return { label, path, state: expected ? "present" : "unexpected type" };
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    return { label, path, state: error.code === "ENOENT" ? "missing" : "unavailable" };
  }
}

export async function worktrees(folder: string) {
  // Never let Git discover a different repository above a removed checkout.
  try {
    const list = await git(folder, ["--git-dir=.git", "worktree", "list", "--porcelain", "-z"]);
    return list.toString().split("\0\0").flatMap((entry, index) => {
      const [first, ...fields] = entry.split("\0");
      if (!first?.startsWith("worktree ") || fields.includes("bare")) return [];
      const path = Folder.safeParse(normalize(first.slice(9)));
      if (!path.success) return [];
      const commit = Commit.safeParse(fields.find(f => f.startsWith("HEAD "))?.slice(5)).data;
      const branch = fields.find(f => f.startsWith("branch refs/heads/"))?.slice(18);
      return [{
        path: path.data, main: index === 0, commit,
        branch: fields.includes("detached") ? "Detached HEAD" : branch && /^[\w./-]+$/.test(branch) ? branch : undefined,
      }];
    });
  } catch (error) {
    if (error instanceof RpcError || (error instanceof Error && "code" in error)) return [];
    throw error;
  }
}

export async function mainCheckout(folder: string) {
  return (await worktrees(folder)).find(tree => tree.main)?.path;
}

// An annotated tag points at a tag object. Its peeled commit identifies the build.
export function releaseTags(output: string, commit?: string | null) {
  let latest: string | null = null;
  const installedTags: string[] | null = commit && (commit.length === 40 || commit.length === 64) ? [] : null;
  for (const line of output.split(/\r?\n/)) {
    const [tag, object, peeled] = line.split(" ");
    if (!tag?.startsWith("v") || !Version.safeParse(tag.slice(1)).success) continue;
    if ((peeled || object) === commit) installedTags?.push(tag);
    if (!tag.includes("-") && (!latest || Bun.semver.order(tag.slice(1), latest.slice(1)) > 0)) latest = tag;
  }
  return { latest, installedTags };
}

// Only the committed manifest describes the build a trial update would copy.
async function committedVersion(root: string, commit: string, name: string) {
  try {
    const entry = (await git(root, ["--git-dir=.git", "ls-tree", "-l", commit, "--", "package.json"])).toString();
    const blob = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\tpackage\.json\n$/.exec(entry);
    if (!blob || Number(blob[2]) > 1024 * 1024) return;
    const report = inspectManifest((await git(root, ["--git-dir=.git", "cat-file", "blob", blob[1]!])).toString());
    if (report.name === name) return report.declaredVersion;
  } catch (error) {
    if (!(error instanceof RpcError || (error instanceof Error && "code" in error))) throw error;
  }
}

async function development({ name, source, snapshot, sourceOnly }: Installation) {
  const places: Locations["development"] = [];
  if (!source) return { development: places, releases: null };
  const root = source.main ?? source.folder;
  const trees = await worktrees(root);
  for (const { path, main, branch, commit } of trees) {
    const label = main ? "Main clone" : "Worktree";
    const from = !sourceOnly && relative(path, source.folder) === "";
    const entry = await place(from ? `${label} / install source` : label, path);
    const version = from && commit ? await committedVersion(root, commit, name) : undefined;
    places.push({ ...entry, branch, commit, version });
  }
  if (!trees.length && source.main) {
    const same = !sourceOnly && relative(source.main, source.folder) === "";
    places.push(await place(same ? "Main clone / install source" : "Main clone", source.main));
  }
  if (!places.some(entry => relative(entry.path, source.folder) === "")) {
    places.push(await place(sourceOnly ? "Main clone" : "Install source", source.folder));
  }
  let releases = null;
  if (trees.length) {
    try {
      const output = await git(root, ["--git-dir=.git", "tag", "--list", "v*", "--format=%(refname:strip=2) %(objectname) %(*objectname)"]);
      releases = releaseTags(output.toString(), snapshot?.commit);
    } catch (error) {
      if (!(error instanceof RpcError || (error instanceof Error && "code" in error))) throw error;
    }
  }
  return { development: places, releases };
}

export const locations = method({
  about: "Check recorded paths and compare local Git worktrees with installed and last observed builds.",
  input: z.object({ id: InstallationId }), output: Locations,
  async run(ctx, input) {
    const row = Installation.parse(await ctx.call("app.status", input));
    const { id, source, snapshot, runtime, previous, home, backupFolder } = row;
    const files = [];
    if (snapshot) {
      files.push(await place(snapshot.kind === "preview" ? "Generated preview" : "Installed code", snapshot.folder));
      if (previous) files.push(await place("Rollback code", join(dirname(snapshot.folder), `build-${previous.slot}`)));
    }
    if (home) {
      const filesAt = paths(home, row.name);
      files.push(await place("App home", home), await place("Configuration", filesAt.config, true),
        await place("State", dirname(filesAt.db)), await place("Logs", dirname(filesAt.log)));
    }
    if (backupFolder) files.push(await place("Backups", backupFolder));
    files.push(await place("Base home", ctx.home), await place("Registry", join(ctx.home, "state", "installations.json"), true));
    const fileManager: Locations["fileManager"] =
      process.platform === "win32" ? "Explorer" : process.platform === "darwin" ? "Finder" : null;
    return { id, source, snapshot, runtime, previous, files, fileManager, ...await development(row) };
  },
  show: (report: Locations) => {
    const { snapshot, runtime, previous, source, releases } = report;
    const tags = releases?.installedTags;
    return [
      `${report.id}: ${snapshot?.kind ?? "unknown"} ${snapshot?.version ?? "unknown"} ${snapshot?.commit ?? ""}`,
      `Last observed: ${runtime ? `${runtime.state} ${runtime.version ?? ""} ${runtime.commit ?? ""} at ${runtime.observedAt}` : "unknown"}`,
      `Source version at install: ${source?.declaredVersion ?? "unknown"}`,
      `Latest local stable tag: ${releases ? releases.latest ?? "none" : "unknown"}`,
      `Local tags on installed commit: ${tags ? tags.join(", ") || "none" : "unknown"}`,
      ...(previous ? [`Rollback: ${previous.version} ${previous.commit}`] : []),
      ...[...report.development, ...report.files].map(p =>
        `${p.label}: ${p.path} (${[p.state, p.branch, p.version, p.commit].filter(Boolean).join(", ")})`),
    ].join("\n");
  },
});

export function revealCommand(platform: NodeJS.Platform, path: string, file: boolean) {
  if (platform === "win32") return [join(process.env.SystemRoot!, "explorer.exe"), ...(file ? ["/select,"] : []), path];
  if (platform === "darwin") return ["/usr/bin/open", ...(file ? ["-R"] : []), path];
  throw new RpcError("unsupported", "Opening locations requires Windows or macOS.");
}

export async function openLocation(path: string, folderOnly = false) {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() && (folderOnly || !info.isFile())) throw new RpcError("unavailable", "The location has changed.");
    const command = revealCommand(process.platform, path, info.isFile());
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const code = await child.exited;
    // Explorer also returns 1 when it hands a request to an existing desktop.
    if (code === 0 || (process.platform === "win32" && code === 1)) return true;
  } catch (error) {
    if (error instanceof RpcError || !(error instanceof Error && "code" in error)) throw error;
  }
  throw new RpcError("open_failed", "Could not open the location. Copy its path instead.");
}

export const reveal = method({
  about: "Open a listed folder or select a listed file in the local file manager.",
  who: ["operator"], changes: true,
  input: z.object({ id: InstallationId, path: Folder }), output: z.boolean(),
  async run(ctx, { id, path }) {
    // Rebuild the list on every click. Never treat a browser-supplied path as a launch target.
    const report = Locations.parse(await ctx.call("app.locations", { id }));
    const entry = [...report.files, ...report.development].find(p => p.path === path && p.state === "present");
    if (!entry) throw new RpcError("unavailable", "That location is unavailable. Reopen Locations to refresh it.");
    return openLocation(entry.path);
  },
});
