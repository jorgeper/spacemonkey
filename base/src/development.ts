import { lstat, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { z } from "zod";
import { method, RpcError } from "../../src/index.ts";
import { track } from "./activity.ts";
import { checkoutSource } from "./install.ts";
import { Commit, Folder, Installation, InstallationId, withRegistry } from "./registry.ts";
import { checkoutHead, git } from "./snapshot.ts";
import { Source } from "./source.ts";

export const connect = method({
  about: "Record a trusted Space Monkey checkout without installing or running the app.",
  changes: true,
  input: z.object({ id: InstallationId, folder: Folder }), output: Installation,
  async run(ctx, { id, folder }) {
    const { source, name } = await checkoutSource(ctx.home, folder);
    if (!source.main || relative(source.main, source.folder)) throw new RpcError("invalid", "Choose the app's main Git clone.");
    await checkoutHead(source.main);
    return track(ctx, id, "connect", () => withRegistry(ctx.home, async (rows, save) => {
      const existing = rows.find(row => row.id === id);
      if (existing) {
        if (existing.sourceOnly && existing.source?.folder === source.folder && existing.name === name) return existing;
        throw new RpcError("taken", "That ID is already in use. No checkout was changed.");
      }
      const row = Installation.parse({ id, source, name, sourceOnly: true });
      rows.push(row);
      await save();
      return row;
    }));
  },
  show: row => `Connected ${row.id}. Nothing was installed.`,
});

const selection = z.object({ id: InstallationId, root: Folder, commit: Commit, confirm: z.literal(true) });
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(72);
const branch = z.string().regex(/^work\/[a-z0-9]+(?:-[a-z0-9]+)*$/);
const remote = selection.extend({ repository: z.string() });
const change = z.discriminatedUnion("action", [
  remote.extend({ action: z.literal("fetch") }),
  remote.extend({ action: z.literal("pull"), target: Commit }),
  selection.extend({ action: z.literal("create"), slug }),
  selection.extend({ action: z.literal("remove"), branch, tip: Commit, path: Folder }),
  selection.extend({ action: z.literal("delete"), branch, tip: Commit }),
]);

const changed = () => new RpcError("changed", "The source changed. Refresh Source before trying again.");

export const editSource = method({
  about: "Change the selected local checkout after reviewing its current commit.",
  changes: true, input: z.object({ request: change }), output: z.boolean(),
  async run(ctx, { request }) {
    const { id, root, commit, action } = request;
    return track(ctx, id, action, () => withRegistry(ctx.home, async rows => {
      const source = Source.parse(await ctx.call("app.source", { id }));
      const main = source.trees[0];
      if (!main?.main || root !== source.root || commit !== main.commit || main.branch !== source.base ||
        !source.base || await checkoutHead(root) !== commit) throw changed();
      const run = async (...args: string[]) => {
        try {
          return (await git(root, ["--git-dir=.git", "-c", "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
            "-c", "core.fsmonitor=false", ...args])).toString().trim();
        } catch (error) {
          if (!(error instanceof RpcError)) throw error;
          throw new RpcError("unavailable", "Git refused the operation. Refresh Source and check the checkout locally.");
        }
      };
      if (action === "fetch" || action === "pull") {
        const base = source.base;
        const tracking = source.branches.find(b => b.name === base);
        if (request.repository !== source.repository || tracking?.upstream !== `origin/${base}`) throw changed();
        if (action === "fetch") {
          await run("fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--refmap=", "origin",
            `refs/heads/${base}:refs/remotes/origin/${base}`);
        } else {
          if (main.changes !== 0 || !tracking.comparison?.behind || tracking.comparison.ahead) {
            throw new RpcError("invalid", "Pull needs a clean, behind-only main clone. No merge or reset was attempted.");
          }
          if (await run("rev-parse", "--verify", `refs/remotes/origin/${base}`) !== request.target) throw changed();
          await run("merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", request.target);
        }
        return true;
      }
      const parent = `${root}-work`;
      if (action === "create") {
        const actual = await realpath(parent).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return parent;
          throw error;
        });
        const path = join(parent, request.slug);
        const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (relative(parent, actual) || existing) throw new RpcError("invalid", "Choose a new worktree folder without links.");
        await run("worktree", "add", "-b", `work/${request.slug}`, path, commit);
        return true;
      }
      const selected = source.branches.find(b => b.name === request.branch);
      const tree = source.trees.find(t => t.branch === request.branch);
      if (!selected?.merged || selected.commit !== request.tip || selected.comparison?.ahead ||
        (selected.upstream && !selected.comparison)) {
        throw new RpcError("invalid", "Review unmerged or unpublished work locally. Nothing was removed.");
      }
      if (action === "delete") {
        if (tree) throw new RpcError("busy", "Remove the worktree before deleting this local branch.");
        await run("branch", "-d", "--", request.branch);
      } else {
        const path = join(parent, request.branch.slice(5));
        if (!tree || tree.main || tree.path !== request.path || relative(path, tree.path) || tree.commit !== request.tip ||
          tree.changes !== 0 || rows.some(row => row.source && !relative(row.source.folder, path)) ||
          !(await lstat(path)).isDirectory() || relative(path, await realpath(path))) throw changed();
        // Git's normal worktree removal can also discard ignored files. Never do that here.
        const status = await git(path, ["--git-dir=.git", "-c", "core.fsmonitor=false", "status", "--porcelain",
          "--untracked-files=normal", "--ignored", "--ignore-submodules=none"]);
        if (status.length) throw new RpcError("busy", "The worktree contains changes or ignored files. Review it locally.");
        await run("worktree", "remove", "--", path);
      }
      return true;
    }));
  },
});
