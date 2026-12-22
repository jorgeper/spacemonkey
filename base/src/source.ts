import { relative } from "node:path";
import { z } from "zod";
import { type Ctx, method, RpcError } from "../../src/index.ts";
import { worktrees } from "./locations.ts";
import { Commit, Folder, Installation, InstallationId } from "./registry.ts";
import { git } from "./snapshot.ts";

const target = z.object({ id: InstallationId });
const Counts = z.object({ ahead: z.int().nonnegative(), behind: z.int().nonnegative() });
const Branch = z.object({
  name: z.string(), commit: Commit, subject: z.string(), date: z.string(), merged: z.boolean(),
  upstream: z.string().nullable(), upstreamCommit: Commit.nullable(), comparison: Counts.nullable(), issues: z.array(z.int().positive()),
});
const Tree = z.object({
  path: Folder, branch: z.string().optional(), commit: Commit.optional(), main: z.boolean(),
  changes: z.int().nonnegative().nullable(), installedFrom: z.boolean(),
});
export const Source = z.object({
  root: Folder, repository: z.string().nullable(), branches: z.array(Branch), trees: z.array(Tree),
  base: z.string().nullable(), installed: Commit.nullable(),
});
export type Source = z.infer<typeof Source>;
const Live = z.object({ checked: z.string(), branch: z.string(), remote: Commit, comparison: Counts.nullable() });
export type Live = z.infer<typeof Live>;
const Issue = z.object({
  number: z.int().positive(), title: z.string(), state: z.enum(["OPEN", "CLOSED"]),
  labels: z.array(z.string()), updatedAt: z.iso.datetime(),
});
export type Issue = z.infer<typeof Issue>;

// Never return the configured URL. Only a plain GitHub repository name can be used for links or gh.
export function githubName(url: string) {
  const name = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)\/?$/i.exec(url)?.[1]
    ?.replace(/\.git$/i, "");
  return name && !/\/\.*$/.test(name) ? name : null;
}

function heading(text: string) {
  if (/https?:\/\/\S+@|(?:password|secret|token|api[_-]?key)\s*[:=]|github_pat_|gh[pousr]_|-----BEGIN .*KEY-----/i.test(text)) {
    return "Private text hidden";
  }
  return text.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 240);
}

function branchIssues(branch: string) {
  const numbers = /^work\/(\d+(?:-\d+)*)(?:-|$)/.exec(branch)?.[1];
  return numbers ? numbers.split("-").map(Number).filter(n => Number.isSafeInteger(n) && n > 0) : [];
}

const local = async (root: string, ...args: string[]) =>
  (await git(root, ["--git-dir=.git", "-c", "core.fsmonitor=false", ...args])).toString().trimEnd();

async function changes(path: string) {
  try {
    const output = await local(path, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal", "--ignore-submodules=none");
    return output.split("\0").filter(Boolean).length;
  } catch (error) {
    if (error instanceof RpcError || (error instanceof Error && "code" in error)) return null;
    throw error;
  }
}

async function checkout(ctx: Ctx, input: z.infer<typeof target>) {
  const { source, snapshot, sourceOnly } = Installation.parse(await ctx.call("app.status", input));
  if (!source) throw new RpcError("unavailable", "No source checkout is recorded for this app.");
  const trees = await worktrees(source.main ?? source.folder);
  const root = trees[0]?.path;
  if (!root || !trees[0]?.main || (source.main ? relative(root, source.main) !== "" : !trees.some(t => !relative(t.path, source.folder)))) {
    throw new RpcError("unavailable", "Main clone unavailable. Check the recorded folder in Locations.");
  }
  const remotes = await local(root, "remote");
  const repository = remotes.split(/\r?\n/).includes("origin")
    ? githubName(await local(root, "remote", "get-url", "origin")) : null;
  return { root, trees, repository, source, sourceOnly, installed: snapshot?.commit ?? null };
}

async function inspect(ctx: Ctx, input: z.infer<typeof target>): Promise<Source> {
  const { root, trees, repository, source, sourceOnly, installed } = await checkout(ctx, input);
  const format = ["refname:lstrip=2", "objectname", "committerdate:iso-strict", "upstream:short", "upstream:track,nobracket", "subject"]
    .map(field => `%(${field})`).join("%00");
  const output = await local(root, "for-each-ref", "--sort=-committerdate", `--format=${format}`, "refs/heads/");
  const lines = output.split("\n").filter(Boolean).map(line => line.split("\0"));
  const refs = await local(root, "for-each-ref", "--format=%(refname:short)%00%(objectname)", "refs/remotes/");
  const tips = new Map(refs.split("\n").map(line => {
    const [name, sha] = line.split("\0");
    return [name, sha];
  }));
  const base = ["main", "master"].find(name => lines.some(parts => parts[0] === name)) ?? null;
  const merged = new Set(base ? (await local(root, "for-each-ref", `--merged=refs/heads/${base}`,
    "--format=%(refname:lstrip=2)", "refs/heads/")).split("\n") : []);
  const branches = lines.map(([name = "", commit = "", date = "", upstream, track, subject = ""]) => ({
    name, commit, date, subject: heading(subject), upstream: upstream || null, upstreamCommit: tips.get(upstream) ?? null,
    merged: name !== base && merged.has(name), issues: branchIssues(name),
    comparison: upstream && (!track || /^(?:ahead \d+|behind \d+|ahead \d+, behind \d+)$/.test(track)) ? {
      ahead: Number(/ahead (\d+)/.exec(track ?? "")?.[1] ?? 0),
      behind: Number(/behind (\d+)/.exec(track ?? "")?.[1] ?? 0),
    } : null,
  }));
  const checkouts = [];
  for (const tree of trees) {
    checkouts.push({ ...tree, installedFrom: !sourceOnly && relative(tree.path, source.folder) === "", changes: await changes(tree.path) });
  }
  return { root, repository, installed, base, branches, trees: checkouts };
}

export async function github(args: string[]) {
  const unavailable = () => new RpcError("unavailable", "Cannot read GitHub. Check connectivity, repository access and GitHub CLI sign-in.");
  try {
    const child = Bun.spawn(["gh", ...args], {
      stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 20_000,
      env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    });
    const text = await new Response(child.stdout).text();
    if (await child.exited !== 0) throw unavailable();
    return text.trim();
  } catch (error) {
    if (error instanceof Error && "code" in error) throw unavailable();
    throw error;
  }
}

const connected = target.extend({ repository: z.string() });
export async function connectedCheckout(ctx: Ctx, input: z.infer<typeof connected>) {
  const source = await checkout(ctx, { id: input.id });
  if (!source.repository || source.repository !== input.repository) {
    throw new RpcError("changed", "The GitHub connection is missing or changed. Refresh Source.");
  }
  return source;
}

export const sources = {
  "app.source": method({
    about: "Inspect the recorded clone's branches, worktrees and local tracking information.",
    input: target, output: Source, run: inspect,
    show: (s: Source) => `${s.repository ?? "No GitHub origin"}\n${s.root}\n${s.branches.length} branches, ${s.trees.filter(t => !t.main).length} additional worktrees`,
  }),
  "app.github": method({
    about: "Check the main clone's upstream on GitHub without changing the checkout.",
    input: connected, output: Live,
    async run(ctx, input) {
      const { root, trees } = await connectedCheckout(ctx, input);
      const { branch, commit } = trees[0]!;
      if (!branch || !commit || branch === "Detached HEAD") throw new RpcError("unavailable", "The main clone has no checked-out branch.");
      const upstream = await local(root, "for-each-ref", "--format=%(upstream:remotename)%00%(upstream:remoteref)", `refs/heads/${branch}`);
      const [name, ref] = upstream.split("\0");
      if (name !== "origin" || !ref?.startsWith("refs/heads/")) throw new RpcError("unavailable", "This branch does not track origin.");
      const remoteBranch = ref.slice(11);
      const remote = Commit.parse(await github(["api", "--hostname", "github.com",
        `repos/${input.repository}/commits/${encodeURIComponent(remoteBranch)}`, "--jq", ".sha"]));
      let comparison = null;
      try {
        const counts = await local(root, "rev-list", "--left-right", "--count", `${commit}...${remote}`);
        const [ahead, behind] = counts.split(/\s+/).map(Number);
        comparison = Counts.parse({ ahead, behind });
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        // Only send a revision known to the remote, never a local unpublished commit.
        const tracked = await local(root, "rev-parse", "--verify", `refs/remotes/origin/${remoteBranch}`);
        if (tracked === commit) {
          const changes = await github(["api", "--hostname", "github.com",
            `repos/${input.repository}/compare/${remote}...${tracked}`, "--jq", "[.ahead_by,.behind_by]"]);
          const [ahead, behind] = z.tuple([z.number(), z.number()]).parse(JSON.parse(changes));
          comparison = { ahead, behind };
        }
      }
      return { checked: new Date().toISOString(), branch, remote, comparison };
    },
  }),
  "app.issues": method({
    about: "List recent GitHub issues for the recorded app, without bodies or comments.",
    input: connected, output: z.array(Issue),
    async run(ctx, input) {
      await connectedCheckout(ctx, input);
      const text = await github(["issue", "list", "--repo", `github.com/${input.repository}`, "--state", "all",
        "--limit", "500", "--json", "number,title,state,labels,updatedAt"]);
      const rows = z.array(Issue.extend({ labels: z.array(z.object({ name: z.string() })) })).parse(JSON.parse(text));
      return rows.map(row => ({ ...row, title: heading(row.title), labels: row.labels.map(label => heading(label.name)) }));
    },
  }),
};
