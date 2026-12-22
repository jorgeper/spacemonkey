import { lstat, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Ctx, method, RpcError } from "../../src/index.ts";
import { track } from "./activity.ts";
import { AppName, inspectManifest, Version } from "./inspect.ts";
import { diagnostics, summary } from "./inventory.ts";
import { observe } from "./lifecycle.ts";
import { checkPort, freePorts, prepareHome } from "./local.ts";
import { Digest, Installation, InstallationId, Repository, withRegistry } from "./registry.ts";
import { downloadBuild, publishedBuilds, Releases } from "./releases.ts";
import { writeFiles } from "./snapshot.ts";
import { github } from "./source.ts";
import { trialProcess } from "./trial.ts";

const Selection = z.object({ repository: Repository });
const Install = Selection.extend({
  name: AppName, id: InstallationId, version: Version, digest: Digest,
  reuse: z.boolean().optional(), confirm: z.literal(true),
});
const Retained = Installation.pick({ id: true, name: true, home: true, snapshot: true, backupFolder: true }).strip();
const Listing = Releases.extend({ name: AppName, retained: z.array(Retained) });
export type Listing = z.infer<typeof Listing>;

export async function discover() {
  const text = await github(["api", "--hostname", "github.com", "--paginate", "user/repos?per_page=100",
    "--jq", `.[] | select(.archived == false and (.topics | index("spacemonkey-app"))) | .full_name`]);
  return z.array(Repository).parse(text.split(/\r?\n/).filter(Boolean)).sort();
}

async function listing(repository: string) {
  if (!(await discover()).includes(repository)) throw new RpcError("changed", "Refresh Library and select a connected app repository.");
  const manifest = await github(["api", "--hostname", "github.com", `repos/${repository}/contents/package.json`,
    "-H", "Accept: application/vnd.github.raw+json"]);
  const { name } = inspectManifest(manifest);
  return { name, ...await publishedBuilds(repository, name) };
}

async function install(ctx: Ctx, input: z.infer<typeof Install>) {
  const { repository, id, name, version, digest, reuse } = input;
  const releases = await listing(repository);
  if (name !== releases.name) throw new RpcError("changed", "The app changed. Review Library again.");
  const { files, commit } = await downloadBuild(repository, name, version, digest, releases);
  const base = await realpath(ctx.home);
  const root = join(base, "state", `app-${id}`);
  const folder = join(root, "snapshot");
  const home = join(root, "home");
  const backupFolder = join(root, "backups");
  return withRegistry(base, async (rows, save, retained) => {
    if (rows.some(row => row.id === id)) throw new RpcError("taken", "This ID is already installed.");
    const old = retained.find(row => row.id === id);
    if (old && !reuse) throw new RpcError("taken", "This ID has retained data. Review it before reinstalling or choose another ID.");
    if (reuse && (!old || old.name !== name || old.repository !== repository || old.snapshot?.digest !== digest ||
        old.snapshot.commit !== commit || old.snapshot.version !== version || old.home !== home || old.backupFolder !== backupFolder ||
        !old.corePort || !old.pagePort)) {
      throw new RpcError("changed", "Reinstall the exact release removed from this home before updating it.");
    }
    const { corePort, pagePort } = old ?? freePorts();
    const at = new Date(ctx.clock.now()).toISOString();
    const kind = "release";
    const row = Installation.parse({
      id, name, repository, snapshot: { kind, version, commit, folder, digest }, home, backupFolder,
      lastRelease: { version, commit, digest },
      startup: "manual", network: "local", corePort, pagePort, backups: old?.backups ?? [], source: old?.source,
      history: [{ at, action: "install", kind, version, commit }, ...(old?.history ?? []).slice(0, 49)],
    });
    rows.push(row);
    const conflict = diagnostics(rows).find(f => f.id === id && f.code === "conflict");
    if (conflict) throw new RpcError("taken", conflict.message);
    checkPort(corePort!);
    checkPort(pagePort!);
    if (old) {
      for (const dir of [root, home, join(home, "state")]) {
        if (!(await lstat(dir)).isDirectory()) throw new RpcError("invalid", "Check the retained home before reinstalling.");
      }
      retained.splice(retained.indexOf(old), 1);
    } else {
      try { await mkdir(root, { mode: 0o700 }); }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") throw new RpcError("taken", "The installation folder already exists.");
        throw error;
      }
    }
    const receipt = join(root, "trial.json");
    let created = false;
    let recorded = false;
    try {
      await mkdir(folder, { mode: 0o700 });
      created = true;
      await writeFiles(folder, files);
      if (!old) await prepareHome(home, name, corePort!, pagePort!);
      await writeFile(receipt, JSON.stringify({ id, name, version, kind, commit, corePort, pagePort }), { flag: "wx", mode: 0o600 });
      recorded = true;
      await trialProcess(base, row);
      await observe(row, null);
      await save();
      return row;
    } catch (error) {
      if (!old) await rm(root, { recursive: true, force: true });
      else {
        if (recorded) await rm(receipt);
        if (created) await rm(folder, { recursive: true, force: true });
      }
      throw error;
    }
  });
}

export const library = {
  "library.list": method({
    about: "Find accessible GitHub repositories with the spacemonkey-app topic. No code is downloaded or run.",
    output: z.array(Repository), run: discover,
  }),
  "library.releases": method({
    about: "Review a Library app's official packages and retained installations on this computer.",
    input: Selection, output: Listing,
    async run(ctx, { repository }) {
      const builds = await listing(repository);
      const retained = await withRegistry(ctx.home, async (_, __, old) => old.filter(row => row.repository === repository));
      return { ...builds, retained };
    },
  }),
  "app.install": method({
    about: "Install a confirmed GitHub bundle, stopped. Reuse retained data only with its exact previous release.",
    changes: true, input: Install, output: Installation, show: summary,
    run: (ctx, input) => track(ctx, input.id, "install", () => install(ctx, input)),
  }),
};
