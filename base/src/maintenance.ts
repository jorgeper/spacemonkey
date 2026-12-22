import { Database } from "bun:sqlite";
import { lstat, mkdir, readFile, readdir, rename, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { method, paths, RpcError } from "../../src/index.ts";
import { track } from "./activity.ts";
import { stateBackups } from "./backups.ts";
import { checkoutSource } from "./install.ts";
import { inspectSource } from "./inspect.ts";
import { summary } from "./inventory.ts";
import { observe } from "./lifecycle.ts";
import { worktrees } from "./locations.ts";
import { Folder, Installation, InstallationId } from "./registry.ts";
import { Review, verifyRelease } from "./releases.ts";
import { checkoutHead, installDependencies, snapshot, writeFiles } from "./snapshot.ts";
import { checkSelection, type TrialProcess, trialProcess, withTrial } from "./trial.ts";

const target = z.object({ id: InstallationId, confirm: z.literal(true) });
const FullCommit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const Candidate = z.object({ folder: Folder, installed: FullCommit, commit: FullCommit });
export type Candidate = z.infer<typeof Candidate>;
const migration = () => new RpcError("migration_required",
  "The database migrations differ or cannot be compared. This trial must be migrated separately. No data was restored.");

async function checkBuild(folder: string, name: string, version: string) {
  const child = Bun.spawn([process.execPath, "--no-install", join(import.meta.dir, "check-build.ts")], {
    cwd: folder, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 10_000,
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP },
  });
  const text = await new Response(child.stdout).text();
  const code = await child.exited;
  if (code === 2) throw migration();
  let report: unknown;
  if (code === 0) {
    try {
      report = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new RpcError("unsupported", "Cannot read the build report. Check for output while importing the app.");
    }
  }
  const parsed = z.object({
    name: z.literal(name), version: z.literal(version), count: z.int().nonnegative(), schema: z.string().regex(/^[a-f0-9]{64}$/),
  }).safeParse(report);
  if (!parsed.success) throw new RpcError("unsupported", "Expected a matching app definition with default state backups and a web page.");
  return parsed.data;
}

async function checkSpace(app: TrialProcess) {
  const state = join(app.home, "state");
  let bytes = 0;
  for (const file of await readdir(state, { recursive: true })) {
    const info = await lstat(join(state, file));
    if (!info.isDirectory() && !info.isFile()) throw new RpcError("invalid_state", "State must not contain links.");
    bytes += info.size;
  }
  const disk = await statfs(app.root);
  if (disk.bavail * disk.bsize < bytes + 16 * 1024 * 1024) {
    throw new RpcError("insufficient_space", "Free space for the backup and at least 16 MiB of working room before updating.");
  }
}

function buildFolder(app: TrialProcess, slot: string) {
  return join(app.root, `build-${slot}`);
}

// On Windows the runtime can hold its working directory briefly after it releases the home lock.
async function move(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt >= 10 || !(error instanceof Error && "code" in error && (error.code === "EPERM" || error.code === "EBUSY"))) throw error;
      await Bun.sleep(50);
    }
  }
}

type Change = { folder: string; version: string; commit: string; source: Installation["source"]; kind?: "trial" | "release"; digest?: string };

async function switchBuild(base: string, row: Installation, save: () => Promise<void>, app: TrialProcess, next: Change, rollback: boolean) {
  if (!row.backups || !row.backupFolder || !app.canBackup) {
    throw new RpcError("unsupported", "First start a trial that supports state backups.");
  }
  const current = await checkBuild(app.folder, row.name, app.version);
  const candidate = await checkBuild(next.folder, row.name, next.version);
  if (current.schema !== candidate.schema) throw migration();
  await checkSpace(app);
  const wasRunning = await app.current();
  const saved = stateBackups(row.backupFolder, app.home, row.id, row.name, app.version, app.commit);
  const kind = next.kind ?? "trial";
  const previous = { slot: crypto.randomUUID(), version: app.version, commit: app.commit, source: row.source,
    digest: row.snapshot?.digest, kind: row.snapshot?.kind === "release" ? "release" as const : "trial" as const };
  const archive = buildFolder(app, previous.slot);
  const trial = join(app.root, "trial.json");
  const receipt = join(app.root, "started.json");
  const oldTrial = await readFile(trial);
  const oldReceipt = await readFile(receipt);
  const original = { source: row.source, snapshot: row.snapshot, previous: row.previous, history: row.history, lastRelease: row.lastRelease };
  await app.stop();
  const undo: (() => Promise<void>)[] = [];
  let replacement: TrialProcess | undefined;
  try {
    const backup = await saved.backup(rollback ? "before-rollback" : "before-update");
    row.backups.unshift(backup);
    await observe(row, null);
    await save();
    const db = new Database(paths(backup.folder, row.name).db, { readonly: true });
    try {
      const count = db.query("SELECT value FROM spacemonkey_meta WHERE key = 'migrations'").values()[0]?.[0];
      if (Number(count ?? 0) !== current.count) throw migration();
    } finally {
      db.close();
    }
    await move(app.folder, archive);
    undo.push(() => move(archive, app.folder));
    await move(next.folder, app.folder);
    undo.push(() => move(app.folder, next.folder));
    undo.push(() => writeFile(trial, oldTrial));
    await writeFile(trial, JSON.stringify({
      id: row.id, name: row.name, kind, version: next.version, commit: next.commit, corePort: row.corePort, pagePort: row.pagePort,
    }));
    await rm(receipt);
    undo.push(() => writeFile(receipt, oldReceipt));
    row.source = next.source;
    row.snapshot = { folder: app.folder, kind, version: next.version, commit: next.commit, digest: next.digest };
    if (row.repository && kind === "release" && next.digest) {
      row.lastRelease = { version: next.version, commit: next.commit, digest: next.digest };
    }
    row.previous = previous;
    replacement = await trialProcess(base, row);
    await replacement.start();
    await observe(row, await replacement.current());
    if (row.runtime?.health !== "healthy") throw new RpcError("unhealthy", "The new build did not pass its health check.");
    if (!wasRunning) {
      await replacement.stop();
      await observe(row, null);
    }
    row.history = [{
      at: new Date().toISOString(), action: rollback ? "rollback" : "update", kind,
      version: next.version, commit: next.commit,
    }, ...(row.history ?? []).slice(0, 49)];
    await save();
  } catch (error) {
    try {
      await replacement?.stop();
      for (const restore of undo.reverse()) await restore();
      Object.assign(row, original);
      if (wasRunning) await app.start();
      await observe(row, await app.current());
      await save();
      if (wasRunning && row.runtime?.health !== "healthy") throw new RpcError("unhealthy", "Previous build did not recover.");
    } catch {
      throw new RpcError("recovery_required", "Could not return to the prior build. Keep the installation folder and check the trial before retrying.");
    }
    if (!undo.length) throw error;
    throw new RpcError("recovered", "The change failed. Base put back the previous build without replacing app data.");
  }
}

type Update = { folder: string; expected?: Candidate } | { release: Review; build: Awaited<ReturnType<typeof verifyRelease>> };

async function connectedFolder(row: Installation, folder: string) {
  if (row.source?.folder === folder) return;
  const main = row.source?.main;
  if (!main || !(await worktrees(main)).some(tree => tree.path === folder)) {
    throw new RpcError("changed", "Choose a worktree of the connected clone.");
  }
}

function changeBuild(base: string, id: string, request: Update | { commit: string; kind?: "trial" | "release" }) {
  return withTrial(base, id, async (row, save, app) => {
    const previous = row.previous;
    if ("commit" in request) {
      if (app.commit === request.commit && (!request.kind || request.kind === row.snapshot?.kind)) return row;
      if (!previous || previous.commit !== request.commit || (request.kind && request.kind !== (previous.kind ?? "trial"))) {
        throw new RpcError("invalid", "Choose the previous build shown by app status.");
      }
      const folder = buildFolder(app, previous.slot);
      if (!(await lstat(folder)).isDirectory()) throw new RpcError("unmanaged", "Missing the previous trial folder.");
      const manifest = await inspectSource(folder);
      if (manifest.name !== row.name || manifest.declaredVersion !== previous.version) throw migration();
      await switchBuild(base, row, save, app, { ...previous, folder }, true);
    } else {
      const folder = buildFolder(app, crypto.randomUUID());
      await mkdir(folder, { mode: 0o700 });
      try {
        let next: Change;
        if ("release" in request) {
          const { release, build } = request;
          if (release.installed !== app.commit || build.name !== row.name || build.folder !== row.source?.folder ||
            (row.repository && release.repository !== row.repository)) {
            throw new RpcError("changed", "The installation changed. Check releases again.");
          }
          await writeFiles(folder, build.files);
          next = { folder, version: release.version, commit: build.commit, source: row.source, kind: "release", digest: release.digest };
        } else {
          if (request.expected && app.commit !== request.expected.installed) {
            throw new RpcError("changed", "The installation changed. Check for an update again.");
          }
          if (request.expected) await connectedFolder(row, request.folder);
          const { name, source } = await checkoutSource(base, request.folder);
          if (request.expected && source.folder !== request.folder) throw new RpcError("changed", "The source folder has moved.");
          if (name !== row.name) throw new RpcError("invalid", "Choose a checkout of the installed app.");
          const staged = await snapshot(source.folder, folder, request.expected?.commit);
          if (staged.app.name !== row.name) throw new RpcError("invalid", "The commit names another app.");
          next = { folder, version: staged.app.declaredVersion, commit: staged.commit, source, kind: "trial" };
        }
        if (next.commit === app.commit && next.kind === row.snapshot?.kind) return row;
        if (!("release" in request && request.build.portable)) await installDependencies(folder);
        await switchBuild(base, row, save, app, next, false);
      } finally {
        await rm(folder, { recursive: true, force: true, maxRetries: 3 });
      }
      if (previous) await rm(buildFolder(app, previous.slot), { recursive: true, force: true, maxRetries: 3 });
    }
    return row;
  });
}

export const maintenance = {
  "app.release": method({
    about: "Install a verified published package in the selected installation, keeping its home and previous build.",
    input: target.extend(Review.shape).extend({ commit: FullCommit }), output: Installation, changes: true,
    run: (ctx, input) => track(ctx, input.id, "release", async () => {
      const build = await verifyRelease(ctx, input);
      if (input.commit !== build.commit) throw new RpcError("changed", "Review the published commit again.");
      return changeBuild(ctx.home, input.id, { build, release: input });
    }),
    show: summary,
  }),
  "app.candidate": method({
    about: "Compare the installed trial with the current commit of its recorded checkout.",
    input: z.object({ id: InstallationId, folder: Folder.optional() }), output: Candidate,
    async run(ctx, { id, folder }) {
      const row = Installation.parse(await ctx.call("app.status", { id }));
      const { source, snapshot } = row;
      if (!["trial", "release"].includes(snapshot?.kind ?? "") || !source || !snapshot?.commit) throw new RpcError("unsupported", "Select an installation with a recorded checkout.");
      folder ??= source.folder;
      await connectedFolder(row, folder);
      try {
        return { folder, installed: snapshot.commit, commit: await checkoutHead(folder) };
      } catch (error) {
        if (!(error instanceof RpcError || (error instanceof Error && "code" in error))) throw error;
        throw new RpcError("unavailable", "Cannot read the recorded checkout. Use the owner CLI to choose another trusted checkout.");
      }
    },
    show: (row: Candidate) => `Installed: ${row.installed}\nLocal HEAD: ${row.commit}\nCheckout: ${row.folder}`,
  }),
  "app.apply": method({
    about: "Apply the confirmed commit of the trial's recorded checkout.",
    input: target.extend(Candidate.shape), output: Installation, changes: true,
    run: (ctx, { id, folder, installed, commit }) => track(ctx, id, "update", () =>
      changeBuild(ctx.home, id, { folder, expected: { folder, installed, commit } })),
    show: summary,
  }),
  "app.update": method({
    about: "Update a trial to a trusted checkout's HEAD, keeping its state and the previous build.",
    input: target.extend({ folder: Folder }), output: Installation, changes: true,
    run: (ctx, { id, folder }) => track(ctx, id, "update", () => changeBuild(ctx.home, id, { folder })),
    show: summary,
  }),
  "app.rollback": method({
    about: "Switch back to the previous commit without reverting app data.",
    input: target.extend({ commit: FullCommit, kind: z.enum(["trial", "release"]).optional() }), output: Installation, changes: true,
    run: (ctx, { id, commit, kind }) => track(ctx, id, "rollback", () => changeBuild(ctx.home, id, { commit, kind })),
    show: summary,
  }),
  "app.uninstall": method({
    about: "Stop and remove a manual trial's builds. Keep its home and backups.",
    input: target.extend({ installed: FullCommit.optional() }), output: Installation, changes: true,
    run: (ctx, { id, installed }) => track(ctx, id, "uninstall", () => withTrial(ctx.home, id, async (row, save, app, rows, retained) => {
      checkSelection(ctx, installed, app);
      if (row.startup !== "manual") throw new RpcError("invalid", "Switch startup to manual before uninstalling.");
      const wasRunning = await app.current();
      await app.stop();
      const retired = buildFolder(app, crypto.randomUUID());
      let moved = false;
      try {
        await move(app.folder, retired);
        moved = true;
        await observe(row, null);
        rows.splice(rows.indexOf(row), 1);
        if (row.repository) {
          // A trial may have replaced both build slots. All switches checked migration compatibility.
          const snapshot = row.lastRelease ? { ...row.lastRelease, folder: app.folder, kind: "release" as const } : row.snapshot;
          retained.push({ ...row, snapshot, previous: undefined });
        }
        await save();
      } catch (error) {
        if (moved) await move(retired, app.folder);
        if (wasRunning) await app.start();
        throw error;
      }
      try {
        await rm(retired, { recursive: true, force: true, maxRetries: 3 });
        if (row.previous) await rm(buildFolder(app, row.previous.slot), { recursive: true, force: true, maxRetries: 3 });
        for (const file of ["login.js", "started.json", "trial.json"]) await rm(join(app.root, file), { force: true });
      } catch (error) {
        if (!(error instanceof Error && "code" in error)) throw error;
        throw new RpcError("cleanup_failed", "The trial was unregistered but some installed code remains. Keep the home and backups.");
      }
      row.snapshot = null;
      delete row.previous;
      return row;
    })),
    show: (row: Installation) => `Uninstalled ${row.id}. Kept home: ${row.home}\nBackup folder: ${row.backupFolder}`,
  }),
};
