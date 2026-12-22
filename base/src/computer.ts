import { constants, existsSync } from "node:fs";
import { access, lstat, mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { z } from "zod";
import { type Ctx, method, RpcError } from "../../src/index.ts";
import { scaffold } from "../../src/new.ts";
import { AppName } from "./inspect.ts";
import { checkoutSource } from "./install.ts";
import { discover } from "./library.ts";
import { machine } from "./package.ts";
import { Folder, Installation, InstallationId, Repository, withRegistry } from "./registry.ts";
import { git, safePath } from "./snapshot.ts";
import { github } from "./source.ts";

const Setup = z.object({ root: Folder.nullable(), suggested: Folder, git: z.boolean(), github: z.boolean() });
export type Setup = z.infer<typeof Setup>;
const Status = Setup.extend({
  install: z.enum(["ready", "unsupported", "missing-cli", "check-github"]).optional(),
  development: z.enum(["ready", "missing-git", "choose-folder", "check-folder"]).optional(),
});
export type Status = z.infer<typeof Status>;
const confirmed = z.object({ root: Folder, confirm: z.literal(true) });
const project = confirmed.extend({ name: AppName });
const setting = "development-root";

function setup(ctx: Ctx): Setup {
  const row = ctx.db.query<{ value: string }, [string]>("SELECT value FROM spacemonkey_meta WHERE key = ?").get(setting);
  return { root: row?.value ?? null, suggested: join(homedir(), "src"), git: !!Bun.which("git"), github: !!Bun.which("gh") };
}

async function installStatus(tools: Setup) {
  if (!machine) return "unsupported";
  if (!tools.github) return "missing-cli";
  try {
    await github(["api", "--hostname", "github.com", "user", "--silent"]);
    return "ready";
  } catch (error) {
    if (error instanceof RpcError && error.code === "unavailable") return "check-github";
    throw error;
  }
}

async function developmentStatus({ root, git }: Setup) {
  if (!git) return "missing-git";
  if (!root) return "choose-folder";
  try {
    if (!(await lstat(root)).isDirectory() || relative(root, await realpath(root))) return "check-folder";
    await access(root, constants.W_OK);
    return "ready";
  } catch (error) {
    if (error instanceof Error && "code" in error) return "check-folder";
    throw error;
  }
}

async function destination(ctx: Ctx, root: string, name: string) {
  if (setup(ctx).root !== root || relative(root, await realpath(root)) || !safePath(name)) {
    throw new RpcError("changed", "Review the development folder on this computer first.");
  }
  const folder = join(root, name);
  if (existsSync(folder)) throw new RpcError("taken", "That folder already exists. No project was changed.");
  return folder;
}

export const computer = {
  "computer.status": method({
    about: "Show development tools and the source root. Use --check to verify GitHub access and the development folder.",
    input: z.object({ check: z.boolean().optional() }), output: Status,
    async run(ctx, { check }) {
      const tools = setup(ctx);
      if (!check) return tools;
      const [install, development] = await Promise.all([installStatus(tools), developmentStatus(tools)]);
      return { ...tools, install, development };
    },
  }),
  "computer.development": method({
    about: "Choose a local source directory for new projects and clones. Existing projects stay where they are.",
    input: confirmed, output: Setup, changes: true,
    async run(ctx, { root }) {
      const parent = await realpath(homedir());
      const child = relative(parent, root);
      if (!/^[a-z0-9][a-z0-9 _-]{0,63}$/i.test(child) || !safePath(child)) {
        throw new RpcError("invalid", "Choose a folder directly under your user folder, such as src.");
      }
      const path = join(parent, child);
      await mkdir(path, { recursive: true });
      if (relative(path, await realpath(path))) throw new RpcError("invalid", "Choose a development folder without links.");
      ctx.db.run("INSERT OR REPLACE INTO spacemonkey_meta (key,value) VALUES (?,?)", [setting, path]);
      return setup(ctx);
    },
  }),
  "project.create": method({
    about: "Generate an app in a new folder and initialize a local main branch. Nothing is committed or published.",
    input: project, output: Folder, changes: true,
    async run(ctx, { root, name }) {
      const folder = await destination(ctx, root, name);
      if (!Bun.which("git")) throw new RpcError("unavailable", "Install Git before creating a project.");
      scaffold(name, folder);
      await git(folder, ["init", "-q", "-b", "main"]);
      return folder;
    },
  }),
  "project.repository": method({
    about: "Create an empty private GitHub repository, connect origin and add the app topic. No push.",
    input: project.extend({ repository: Repository }), output: Repository, changes: true,
    async run(ctx, { root, name, repository }) {
      if (setup(ctx).root !== root || repository !== `${await github(["api", "user", "--jq", ".login"])}/${name}`) {
        throw new RpcError("changed", "Choose your signed-in GitHub account and the exact project name.");
      }
      const folder = join(root, name);
      if (relative(folder, await realpath(folder)) || (await checkoutSource(ctx.home, folder)).name !== name ||
          (await git(folder, ["--git-dir=.git", "remote"])).length) {
        throw new RpcError("invalid", "Choose a local project without a remote.");
      }
      await github(["repo", "create", repository, "--private", "--source", folder, "--remote", "origin"]);
      try { await github(["repo", "edit", repository, "--add-topic", "spacemonkey-app"]); }
      catch (error) {
        if (!(error instanceof RpcError)) throw error;
        throw new RpcError("incomplete", "The repository was created. Check GitHub and add the spacemonkey-app topic before discovery.");
      }
      return repository;
    },
  }),
  "project.clone": method({
    about: "Clone an installed Library app into the development folder and connect it without changing installed code.",
    input: confirmed.extend({ id: InstallationId, repository: Repository }), output: Installation, changes: true,
    async run(ctx, { id, root, repository }) {
      if (!(await discover()).includes(repository)) throw new RpcError("changed", "Refresh Library first.");
      return withRegistry(ctx.home, async (rows, save) => {
        const row = rows.find(row => row.id === id);
        if (!row || row.repository !== repository || row.source) throw new RpcError("changed", "Check the installation and connected source.");
        const folder = await destination(ctx, root, row.name);
        await mkdir(folder);
        await github(["repo", "clone", repository, folder, "--", "--no-recurse-submodules"]);
        const { name, source } = await checkoutSource(ctx.home, folder);
        if (name !== row.name || !source.main) throw new RpcError("invalid", "Review the downloaded clone. It was not connected.");
        row.source = source;
        await save();
        return row;
      });
    },
  }),
};
