// Installing an app on this computer: a copy of its code in the app's home, from the worktree it is being
// worked on in, the local `main`, or a release fetched from where the code is published. The copy before it is
// kept, so one command goes back. The folder the code is worked on in is never what runs.
import { Database } from "bun:sqlite";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { networkCommand } from "./network.ts";
import { BUN_FLAGS, entryOf, holder, whyNoStartup, setStartup, startApp, startupState, stopApp } from "./background.ts";
import { appRoot, type Build, BUILD_FILE, buildWords, readBuild } from "./build.ts";
import { kitTables } from "./access.ts";
import { CliError, usageError } from "./errors.ts";
import type { AppDef } from "./core.ts";
import { ensureHome, ensureInstaller, ensureToken, installerOf, installerWritten, network, paths, ports, requireConfig, setConfig, titleOf } from "./home.ts";
import type { Io } from "./serve.ts";
import { tablesIn } from "./store.ts";
import { complaint, isDefaultHome, samePath, type Sys, withoutLogin, within } from "./system.ts";

/** What installing last did in a home, kept in `install.json` there. */
export type Installed = {
  /** The folder the code is worked on in (the main checkout), and where it is published: with no login in the address, which Git's own keeping of credentials is for. */
  source: string | null;
  origin: string | null;
  build: Build;
  /** The build of the copy kept for rolling back. */
  previous: Build | null;
  /** The folder in `backups` with the data as it was before this build was installed, when it was saved. */
  backup: string | null;
  /** The store's file, when this build keeps it outside the state folder: what a backup of it holds besides. */
  store?: string | null;
};

export function readInstalled(home: string, name: string): Installed | null {
  try {
    return JSON.parse(readFileSync(paths(home, name).installed, "utf8")) as Installed;
  } catch {
    return null;
  }
}

/** What the new code says about itself, asked of it before it is installed. `tables` are its kit's own, null from a kit that could not say them yet. */
type Facts = { migrations: number; tables: string[] | null; store: string | null };

/** What an install would do, worked out before anything is changed. */
type Plan = {
  /** The app's home it would install into, and whether that is the usual one (`~/.<name>`). */
  home: string;
  usualHome: boolean;
  build: Build;
  /** The build that runs now. */
  installed: Build | null;
  /** Nothing is installed here yet. */
  first: boolean;
  running: boolean;
  /** Whether the new code would change the data's tables, the app's or the kit's own: `older` is code that the data is too new for. */
  database: "same" | "changes" | "older" | "unknown";
  /** Whether the data is saved first. */
  backup: boolean;
  /** Whether that was settled for this app once and for all (`[install] backup` in config.toml). */
  backupRemembered: boolean;
  /** Whether it would start when the person signs in, once installed. */
  startup: boolean;
  /** Why it cannot start then in this home, whatever is asked; null when it can. */
  whyNoStartup: string | null;
  /** The id the person who installs it has to the app, and whether config.toml says it already or this install would write it. */
  installer: { id: string; written: boolean };
  ports: { core: number; page: number };
};

function git(sys: Sys, cwd: string, args: string[], env?: Record<string, string>): string {
  const r = sys.run(["git", ...args], { cwd, env, timeout: 300_000 });
  if (r.code === 127) throw new CliError("Git is needed to install, and it is not on this computer.", "git");
  if (r.code !== 0) throw new CliError(`git ${args[0]} did not work: ${complaint(r)}`, "git");
  return r.stdout.trim();
}

/**
 * A rename that waits out a folder Windows has not let go of yet, just after its program stopped. One that
 * cannot be made at all is said in a sentence, with what usually keeps a folder.
 */
async function move(sys: Sys, from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      sys.rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i < 40 && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        await sys.sleep(250);
        continue;
      }
      throw new CliError(`${from} could not be moved${code === undefined ? "" : ` (${code})`}: something has it open, a shell standing in it or a program reading it. Close that, then run this again.`, "not_moved");
    }
  }
}

/**
 * What a command has done since it stopped the app, each thing with how it is taken back. `back` takes all
 * of it back, the last first, and gives what could not be: one thing that will not go back never keeps the
 * rest from going back.
 */
type Journal = { did(what: string, undo: () => unknown): void; back(): Promise<string[]> };

function journal(): Journal {
  const done: { what: string; undo: () => unknown }[] = [];
  return {
    did: (what, undo) => void done.push({ what, undo }),
    async back() {
      const left: string[] = [];
      for (const { what, undo } of done.splice(0).reverse()) {
        try {
          await undo();
        } catch (e) {
          left.push(`${what} (${e instanceof Error ? e.message : String(e)})`);
        }
      }
      return left;
    },
  };
}

/** A move written in the journal, to be made the other way when what follows it fails. */
async function moveIn(done: Journal, sys: Sys, from: string, to: string): Promise<void> {
  await move(sys, from, to);
  done.did(`${from}, which is now ${to}`, () => move(sys, to, from));
}

/**
 * After something failed while the app was stopped: takes back what was done, starts the app again when it
 * ran, and says how things stand, never more than is so. `outcome` is the sentence up to the build the app
 * is on (`… was not installed, so notes is still on`); with no build, nothing ran here before. The exit code.
 */
async function backOut(def: AppDef, home: string, sys: Sys, io: Io, done: Journal, outcome: string, on: Build | null, running: boolean, e: unknown): Promise<number> {
  const said = (x: unknown) => (x instanceof Error ? x.message : String(x));
  const left = await done.back();
  let now = "";
  if (running) {
    try {
      await startApp(def, home, sys);
      now = " and running";
    } catch (again) {
      now = `, but it did not start again: start it with \`${def.name} start\`. ${said(again)}`;
    }
  }
  io.err(on === null ? `${outcome}.` : `${outcome} ${buildWords(on)}${now}${now.endsWith(".") ? "" : "."}`);
  if (left.length > 0) io.err(`Not everything could be put back as it was: ${left.join("; ")}.`);
  io.err(said(e));
  return 1;
}

/**
 * Refuses a command typed in a folder it moves. Windows does not let go of a folder someone stands in, so
 * the move would fail once the app was stopped; where the system does let go, nothing is refused.
 */
function requireElsewhere(def: AppDef, home: string, sys: Sys, command: "install" | "rollback"): void {
  if (sys.platform !== "win32") return;
  const p = paths(home, def.name);
  const here = sys.cwd();
  // The copies change places, and the data's folder is moved aside when saved data is put back.
  const inTheWay = [p.app, p.previous, p.next, join(home, "state")].find((dir) => within(dir, here));
  if (inTheWay !== undefined) throw new CliError(`Run \`${def.name} ${command}\` from another folder: this one is in ${inTheWay}, which it moves. Nothing was changed.`, "standing_in");
}

const VERSION = /^v?(\d+\.\d+\.\d+)$/;

type Source = { kind: "worktree" } | { kind: "main" } | { kind: "release"; version: string | null };
type Asked = { source: Source | null; plan: boolean; backup: boolean | null; remember: boolean; startup: boolean | null };

function parse(name: string, args: readonly string[]): Asked {
  const how = `Use it as: ${name} install [worktree | main | release [<version>]] [--plan] [--backup | --no-backup [--remember]] [--startup | --no-startup]`;
  const words = args.filter((a) => !a.startsWith("--"));
  const flags = args.filter((a) => a.startsWith("--"));
  const known = ["--plan", "--backup", "--no-backup", "--remember", "--startup", "--no-startup"];
  if (flags.some((f) => !known.includes(f))) throw usageError(how);
  const has = (f: string) => flags.includes(f);
  if ((has("--backup") && has("--no-backup")) || (has("--startup") && has("--no-startup"))) throw usageError(how);
  if (has("--remember") && !has("--backup") && !has("--no-backup")) throw usageError(`--remember goes with --backup or --no-backup: it is that answer it keeps.\n${how}`);
  let source: Source | null = null;
  const [first, second, ...more] = words;
  if (more.length > 0) throw usageError(how);
  if (first === "worktree" || first === "main") {
    if (second !== undefined) throw usageError(how);
    source = { kind: first };
  } else if (first === "release") {
    if (second !== undefined && !VERSION.test(second)) throw usageError(how);
    source = { kind: "release", version: second === undefined ? null : VERSION.exec(second)![1]! };
  } else if (first !== undefined) {
    if (!VERSION.test(first) || second !== undefined) throw usageError(how);
    source = { kind: "release", version: VERSION.exec(first)![1]! };
  }
  return {
    source,
    plan: has("--plan"),
    backup: has("--backup") ? true : has("--no-backup") ? false : null,
    remember: has("--remember"),
    startup: has("--startup") ? true : has("--no-startup") ? false : null,
  };
}

/** Where the code that was started is: a checkout it is worked on in, or the installed copy. */
type Where = { root: string; installed: boolean; checkout: string | null; main: string | null; origin: string | null };

function whereAmI(def: AppDef, home: string, sys: Sys): Where {
  const root = def.root ?? appRoot();
  const before = readInstalled(home, def.name);
  if (root === null) throw new CliError("The app's own folder could not be found.", "install");
  if (samePath(root, paths(home, def.name).app)) {
    return { root, installed: true, checkout: null, main: before?.source ?? null, origin: before?.origin ?? null };
  }
  const top = sys.run(["git", "rev-parse", "--show-toplevel"], { cwd: root });
  if (top.code !== 0) throw new CliError(`${root} is not in a Git repository: install from the folder the code is kept in.`, "install");
  const checkout = resolve(top.stdout.trim());
  if (!samePath(checkout, root)) throw new CliError(`${titleOf(def)} must be at the top of its repository to be installed from it (${checkout}).`, "install");
  const main = resolve(/^worktree (.*)$/m.exec(git(sys, checkout, ["worktree", "list", "--porcelain"]))?.[1] ?? checkout);
  const origin = sys.run(["git", "remote", "get-url", "origin"], { cwd: checkout });
  return { root, installed: false, checkout, main, origin: origin.code === 0 ? origin.stdout.trim() : (before?.origin ?? null) };
}

/** The newest release at `origin`: the highest `vX.Y.Z` tag there. */
function newest(sys: Sys, at: string, origin: string): string {
  const tags = git(sys, at, ["ls-remote", "--tags", "--refs", origin])
    .split(/\r?\n/)
    .map((line) => /refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(line)?.[1])
    .filter((v): v is string => v !== undefined)
    .sort((a, b) => Bun.semver.order(b, a));
  if (tags[0] === undefined) throw new CliError(`There is no release at ${withoutLogin(origin)} yet.`, "install");
  return tags[0];
}

/** Puts the code of `source` in `into` (which is not there yet), and says which build it is. */
function stage(def: AppDef, sys: Sys, at: Where, source: Source, into: string): Build {
  mkdirSync(into, { recursive: true });
  if (source.kind === "worktree") {
    if (at.checkout === null) throw new CliError(`Install a worktree from its own folder: there, run \`bun src/main.ts install\`.`, "install");
    // The files as they are: what is committed, what is changed and what is new, and nothing Git ignores.
    for (const file of git(sys, at.checkout, ["ls-files", "-co", "--exclude-standard", "-z"]).split("\0")) {
      if (file === "" || !existsSync(join(at.checkout, file))) continue;
      mkdirSync(dirname(join(into, file)), { recursive: true });
      copyFileSync(join(at.checkout, file), join(into, file));
    }
    const dirty = git(sys, at.checkout, ["status", "--porcelain"]) !== "";
    return { kind: "worktree", name: basename(at.checkout), commit: git(sys, at.checkout, ["rev-parse", "HEAD"]), dirty };
  }
  if (source.kind === "main") {
    if (at.main === null || !existsSync(at.main)) throw new CliError(`The folder ${titleOf(def)}'s code is kept in is not known here. Install from that folder once: there, run \`bun src/main.ts install main\`.`, "install");
    const commit = git(sys, at.main, ["rev-parse", "--verify", "main^{commit}"]);
    // `main` as it is committed, whatever is checked out or changed in that folder, through an index of its own.
    const index = { GIT_INDEX_FILE: `${into}.index` };
    try {
      git(sys, at.main, ["read-tree", commit], index);
      git(sys, at.main, ["checkout-index", "--all", `--prefix=${into.replaceAll("\\", "/")}/`], index);
    } finally {
      rmSync(index.GIT_INDEX_FILE, { force: true });
    }
    return { kind: "main", commit };
  }
  if (at.origin === null) throw new CliError(`Where ${titleOf(def)} is published is not known: its repository has no \`origin\`.`, "install");
  const version = source.version ?? newest(sys, at.main ?? dirname(into), at.origin);
  rmSync(into, { recursive: true, force: true });
  git(sys, dirname(into), ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch", `v${version}`, at.origin, into]);
  const commit = git(sys, into, ["rev-parse", "HEAD"]);
  rmSync(join(into, ".git"), { recursive: true, force: true });
  return { kind: "release", version, commit };
}

/** Installs what the staged code depends on, as its lockfile says when it has one. */
function dependencies(sys: Sys, dir: string): void {
  const locked = existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"));
  const r = sys.run([sys.bun, "install", "--production", ...(locked ? ["--frozen-lockfile"] : [])], { cwd: dir, timeout: 600_000 });
  if (r.code !== 0) throw new CliError(`What the code depends on could not be installed:\n${withoutLogin((r.stderr.trim() || r.stdout.trim()).split("\n").slice(-6).join("\n"))}`, "install");
}

/** Asks the staged code about itself. Null from code built on a kit that could not say yet. */
function factsOf(def: AppDef, home: string, sys: Sys, dir: string): Facts | null {
  const r = sys.run([sys.bun, ...BUN_FLAGS, join(dir, entryOf(dir, def.name)), "_facts"], { cwd: dir, timeout: 60_000 });
  try {
    const said = JSON.parse(r.stdout) as { migrations?: unknown; tables?: unknown; store?: unknown };
    if (r.code !== 0 || typeof said.migrations !== "number") return null;
    return { migrations: said.migrations, tables: Array.isArray(said.tables) ? said.tables.map(String) : null, store: typeof said.store === "string" ? said.store : null };
  } catch {
    return null;
  }
}

/** What the data's store holds: how many of the app's changes to its tables it has had, and the tables there are. */
type Held = { migrations: number; tables: string[] };

/** The same, read from the store; null when there is no data yet. One that cannot be read is taken to hold nothing. */
function heldIn(file: string): Held | null {
  if (!existsSync(file)) return null;
  try {
    const db = new Database(file, { readonly: true });
    try {
      const tables = tablesIn(db);
      // A store from before the app used the kit has had none of its changes run.
      const row = tables.includes("spacemonkey_meta") ? db.query<{ value: string }, []>("SELECT value FROM spacemonkey_meta WHERE key = 'migrations'").get() : null;
      return { migrations: Number(row?.value ?? 0), tables };
    } finally {
      db.close();
    }
  } catch {
    return { migrations: 0, tables: [] };
  }
}

/** What code that says `facts` of itself would do to the tables of a store that holds `had`. */
function changeOf(facts: Facts | null, had: Held | null): Plan["database"] {
  if (had === null) return "same";
  if (facts === null) return "unknown";
  if (facts.migrations !== had.migrations) return facts.migrations < had.migrations ? "older" : "changes";
  // The kit adds its own tables to a store that lacks them, whatever the app's changes are.
  const lacks = (tables: string[]) => tables.some((t) => !had.tables.includes(t));
  if (facts.tables !== null) return lacks(facts.tables) ? "changes" : "same";
  // Code on a kit that cannot say its tables: with all of this kit's there already, it has none to add.
  return lacks(kitTables()) ? "unknown" : "same";
}

const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, "Z").replaceAll(":", "-");
/** What is in the state folder only while the app runs, or only for one moment: never saved, never put back. */
const PASSING = new Set(["core.lock", "core.stop", "link"]);

/** Whether there is any data to save. */
function hasData(home: string, store: string | null): boolean {
  const state = join(home, "state");
  return (store !== null && existsSync(store)) || (existsSync(state) && readdirSync(state).some((name) => !PASSING.has(name)));
}

/** Saves the data (the state folder, and the store when it is kept elsewhere) in a new folder in `backups`. */
function saveData(home: string, name: string, store: string | null, label: string): string {
  const p = paths(home, name);
  const dir = join(p.backups, `${stamp()}-${label}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  cpSync(join(home, "state"), join(dir, "state"), { recursive: true, preserveTimestamps: true, filter: (from) => !PASSING.has(basename(from)) });
  if (store !== null) {
    mkdirSync(join(dir, "store"));
    for (const end of ["", "-wal", "-shm"]) if (existsSync(store + end)) copyFileSync(store + end, join(dir, "store", basename(store) + end));
  }
  return dir;
}

/**
 * Puts saved data back. What is there now is kept beside it, in a folder of `backups` named `…-replaced`.
 * Each step is written in `done`: taken back, the data is what it was before this, and the folder is gone.
 */
async function putBack(home: string, name: string, sys: Sys, backup: string, store: string | null, done: Journal): Promise<string> {
  const p = paths(home, name);
  const replaced = join(p.backups, `${stamp()}-replaced`);
  const state = join(home, "state");
  mkdirSync(replaced, { recursive: true, mode: 0o700 });
  done.did(`the folder ${replaced}`, () => rmSync(replaced, { recursive: true, force: true }));
  await moveIn(done, sys, state, join(replaced, "state"));
  done.did(`the data put in ${state}`, () => rmSync(state, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  cpSync(join(backup, "state"), state, { recursive: true, preserveTimestamps: true });
  if (store !== null && existsSync(join(backup, "store"))) {
    mkdirSync(join(replaced, "store"));
    for (const end of ["", "-wal", "-shm"]) {
      if (existsSync(store + end)) await moveIn(done, sys, store + end, join(replaced, "store", basename(store) + end));
      const saved = join(backup, "store", basename(store) + end);
      if (!existsSync(saved)) continue;
      done.did(`the data put in ${store + end}`, () => rmSync(store + end, { force: true }));
      copyFileSync(saved, store + end);
    }
  }
  return replaced;
}

/** The same, as one thing done or not done at all: for where it is itself the taking back of something. */
async function putBackWhole(home: string, name: string, sys: Sys, backup: string, store: string | null): Promise<void> {
  const own = journal();
  try {
    await putBack(home, name, sys, backup, store, own);
  } catch (e) {
    await own.back();
    throw e;
  }
}

/** The ports to run on: the ones set, or, when another program has one of them, the next pair that is free. */
function freePorts(def: AppDef, home: string, sys: Sys): { core: number; page: number; moved: boolean } {
  const set = ports(def.name, requireConfig(home), def);
  if (sys.portFree(set.core) && sys.portFree(set.page)) return { ...set, moved: false };
  for (let core = set.core + 2; core < set.core + 400 && core < 65534; core += 2) {
    if (sys.portFree(core) && sys.portFree(core + 1)) return { core, page: core + 1, moved: true };
  }
  throw new CliError(`Ports ${set.core} and ${set.page} are taken and no pair near them is free.`, "ports");
}

/** The app's command, on the PATH: for cmd and PowerShell, and for a Unix shell (Git Bash runs no `.cmd` by its bare name). */
export function writeCommand(def: AppDef, home: string, sys: Sys): string | null {
  if (sys.binDir === null) return null;
  const app = paths(home, def.name).app;
  const entry = join(app, entryOf(app, def.name));
  // What `bun link` leaves for the same name would be found first, and runs the folder the code is worked on in.
  // On macOS it is a link to that folder's own file: it is taken away first, or the command would be written into the app's code.
  for (const end of ["", ".exe", ".bunx"]) rmSync(join(sys.binDir, def.name + end), { force: true });
  if (sys.platform === "win32") writeFileSync(join(sys.binDir, `${def.name}.cmd`), `@echo off\r\n"${sys.bun}" ${BUN_FLAGS.join(" ")} "${entry}" %*\r\n`);
  writeFileSync(join(sys.binDir, def.name), `#!/bin/sh\nexec "${sys.bun.replaceAll("\\", "/")}" ${BUN_FLAGS.join(" ")} "${entry.replaceAll("\\", "/")}" "$@"\n`, { mode: 0o755 });
  return join(sys.binDir, def.name);
}

/**
 * The command of the same name that is found before the one written here, when there is one: an installer
 * from before the kit's may have put a folder of its own earlier on the PATH, and what is found first is what runs.
 */
export function commandBefore(name: string, sys: Sys): string | null {
  if (sys.binDir === null) return null;
  const found = sys.command(name);
  return found !== null && !samePath(dirname(found), sys.binDir) ? found : null;
}

/** Says so, in one line, when the command just written is not the one a shell would run. */
function sayCommandBefore(name: string, sys: Sys, io: Io): void {
  const ahead = commandBefore(name, sys);
  if (ahead !== null) io.err(`Another \`${name}\` comes first on the PATH: ${ahead}. Until ${dirname(ahead)} is taken off the PATH, \`${name}\` runs that one and not the installed copy.`);
}

const sameBuild = (a: Build, b: Build) => {
  const { installed: _, ...want } = b as Build & { installed?: string };
  return Object.entries(want).every(([key, value]) => (a as Record<string, unknown>)[key] === value);
};

/** How the page is opened, in a sentence, once the app runs. */
function howToOpen(def: AppDef, home: string): string {
  const config = requireConfig(home);
  const net = network(config);
  const local = `http://127.0.0.1:${ports(def.name, config, def).page}`;
  if (net.mode === "tailscale" && net.host !== null) return `Its page is at https://${net.host} on your tailnet.`;
  if (def.identify !== undefined) return `Its page is at ${local}.`;
  return `Its page is at ${net.mode === "dev-tunnel" && net.host !== null ? `https://${net.host}` : local}: \`${def.name} web link\` prints a link that signs a browser in.`;
}

/** `<app> install`: see `parse` for what it takes. */
export async function install(def: AppDef, home: string, args: readonly string[], io: Io, sys: Sys): Promise<number> {
  const asked = parse(def.name, args);
  const p = paths(home, def.name);
  const at = whereAmI(def, home, sys);
  // From a checkout: the worktree it is, or `main` from the main checkout. From the installed copy, it must be said.
  const source: Source | null = asked.source ?? (at.installed ? null : at.checkout === at.main ? { kind: "main" } : { kind: "worktree" });
  if (source === null) throw usageError(`Say what to install: \`${def.name} install main\`, or \`${def.name} install release\` for the newest release.`);
  if (!asked.plan) requireElsewhere(def, home, sys, "install");
  const before = readInstalled(home, def.name);
  const first = !existsSync(p.app);
  // Asked before anything is fetched: when it cannot be told whether the app runs, nothing is begun.
  const running = holder(home, def.name, titleOf(def)) !== null;
  // A plan changes nothing here: what it looks at is put together in a folder of its own, and thrown away.
  const staged = asked.plan ? join(mkdtempSync(join(tmpdir(), `${def.name}-plan-`)), "app") : p.next;
  if (!asked.plan) {
    ensureHome(home);
    ensureToken(home, def.name);
  }

  io.out(`Getting ${source.kind === "release" ? `release ${source.version ?? "(the newest)"}` : source.kind === "main" ? "main" : "this worktree"} ready…`);
  rmSync(staged, { recursive: true, force: true });
  let build: Build;
  let facts: Facts | null;
  try {
    build = stage(def, sys, at, source, staged);
    if (!existsSync(join(staged, "package.json"))) throw new CliError("What was fetched has no package.json: it is not an app.", "install");
    dependencies(sys, staged);
    writeFileSync(join(staged, BUILD_FILE), `${JSON.stringify({ ...build, installed: new Date().toISOString() }, null, 2)}\n`);
    facts = factsOf(def, home, sys, staged);
  } catch (e) {
    rmSync(asked.plan ? dirname(staged) : staged, { recursive: true, force: true });
    throw e;
  }

  const store = facts?.store ?? def.store ?? null;
  const had = heldIn(store ?? p.db);
  const database = changeOf(facts, had);
  const remembered = (requireConfig(home).install as { backup?: unknown } | undefined)?.backup;
  const mayChange = database === "changes" || database === "unknown";
  // Asked for, the data is saved whatever the tables do: an app may keep more than the store, which only it
  // knows the changes of. What was settled for the app is about a build that changes the tables.
  const backup = database !== "older" && hasData(home, store) && (asked.backup ?? (mayChange && (typeof remembered === "boolean" ? remembered : true)));
  const configured = ports(def.name, requireConfig(home), def);

  if (asked.plan) {
    rmSync(dirname(staged), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    // The ports it would run on: a running app holds its own, so only one that is stopped can be asked about.
    const free = running ? configured : freePorts(def, home, sys);
    const why = whyNoStartup(def, home, sys);
    const startup = why === null && (asked.startup ?? (first ? true : startupState(def, home, sys)));
    const config = requireConfig(home);
    const plan: Plan = {
      home: resolve(home), usualHome: isDefaultHome(home, def.name), build, installed: first ? null : (before?.build ?? readBuild(p.app)), first, running, database, backup, backupRemembered: typeof remembered === "boolean",
      startup, whyNoStartup: why, installer: { id: installerOf(config).id, written: installerWritten(config) }, ports: { core: free.core, page: free.page },
    };
    io.out(JSON.stringify(plan, null, 2));
    return 0;
  }
  if (database === "older") {
    rmSync(p.next, { recursive: true, force: true });
    throw new CliError(`${buildWords(build)} is older than the data here: the data has had ${had!.migrations} changes to its tables and this code knows ${facts!.migrations}. \`${def.name} rollback\` goes back to the build before, with the data as it was then.`, "install");
  }
  if (asked.remember && asked.backup !== null) setConfig(home, "install", "backup", asked.backup);

  if (asked.backup === true && !backup) io.out("There is no data here yet, so none is saved.");

  if (running) {
    io.out(`Stopping ${titleOf(def)}…`);
    await stopApp(def, home, sys);
  }
  // From here until the new build answers, the app is stopped. Whatever fails, what was done is taken back,
  // the app is started again when it ran, and what is said is how things then stand.
  const done = journal();
  const was = first ? null : (before?.build ?? readBuild(p.app));
  let saved: string | null = null;
  let begun = false;
  let free: ReturnType<typeof freePorts>;
  try {
    // The copy made ready goes last of all: by then the copy that did not start is back in its place.
    done.did(`the copy in ${p.next}`, () => rmSync(p.next, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
    if (backup) {
      const copy = saveData(home, def.name, store, "before-install");
      saved = copy;
      if (database === "changes") io.out(`The data's tables change with this build: the data as it is now is saved in ${copy}.`);
      else if (database === "unknown") io.out(`This build may change the data's tables: the data as it is now is saved in ${copy}.`);
      else io.out(`The data as it is now is saved in ${copy}.`);
      // A build that was started may have changed the tables: the data goes back from the copy, which is
      // kept. One that never was leaves the data as the copy has it, and the copy is not left lying.
      done.did("the data as it was", () => (begun ? putBackWhole(home, def.name, sys, copy, store) : rmSync(copy, { recursive: true, force: true })));
    }
    const configBefore = existsSync(p.config) ? readFileSync(p.config, "utf8") : null;
    free = freePorts(def, home, sys);
    if (free.moved || first) {
      // Ports moved for this build go back with it.
      if (free.moved && configBefore !== null) done.did("the ports in config.toml", () => writeFileSync(p.config, configBefore, { mode: 0o600 }));
      setConfig(home, "core", "port", free.core);
      setConfig(home, "page", "port", free.page);
      if (free.moved) io.out(`Ports ${configured.core} and ${configured.page} are taken on this computer: ${titleOf(def)} now uses ${free.core} and ${free.page}.`);
    }
    ensureInstaller(home);

    rmSync(p.previous + ".old", { recursive: true, force: true });
    if (existsSync(p.previous) && !first) await moveIn(done, sys, p.previous, p.previous + ".old");
    if (!first) await moveIn(done, sys, p.app, p.previous);
    await moveIn(done, sys, p.next, p.app);

    io.out(`Starting ${buildWords(build)}…`);
    begun = true;
    const about = await startApp(def, home, sys);
    if (!sameBuild(about.build, build)) throw new CliError(`What answers is ${JSON.stringify(about.build)}, not the build just installed.`, "install");
  } catch (e) {
    if (begun) await stopApp(def, home, sys).catch(() => {});
    const outcome = `${buildWords(build)} ${begun ? "did not start" : "was not installed"}`;
    return await backOut(def, home, sys, io, done, was === null ? outcome : `${outcome}, so ${titleOf(def)} is ${begun ? "back" : "still"} on`, was, running, e);
  }
  rmSync(p.previous + ".old", { recursive: true, force: true });
  const previous = first ? null : (before?.build ?? readBuild(p.previous));
  writeFileSync(p.installed, `${JSON.stringify({ source: at.main, origin: at.origin === null ? null : withoutLogin(at.origin), build, previous, backup: saved, store } satisfies Installed, null, 2)}\n`);

  io.out(`${titleOf(def)} runs ${buildWords(build)}.${previous === null ? "" : ` Before it: ${buildWords(previous)}; \`${def.name} rollback\` goes back.`}`);
  const command = writeCommand(def, home, sys);
  if (first && command !== null) io.out(`Its command is \`${def.name}\` (${command}).`);
  sayCommandBefore(def.name, sys, io);
  if (first && command === null) io.out(`No \`${def.name}\` command was made (this is not its usual folder, or no folder of your own is on the PATH). Run it as \`bun ${BUN_FLAGS.join(" ")} ${join(p.app, entryOf(p.app, def.name))}\`.`);
  const startup = asked.startup ?? (first ? true : null);
  if (startup !== null) {
    try {
      setStartup(def, home, sys, startup);
      io.out(startup ? `It starts when you sign in to this computer. \`${def.name} startup off\` ends that.` : "It does not start when you sign in.");
    } catch (e) {
      // A first install says why once, when starting at sign-in was only the default and was not asked for.
      if (asked.startup !== null) throw e;
      io.out(`It does not start when you sign in: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else if (startupState(def, home, sys)) {
    // What starts it is written again as this kit writes it: one from an earlier install may start the app another way.
    setStartup(def, home, sys, true);
  }
  // The tailnet or the tunnel still points at the port the page had: it is pointed at the new one.
  const mode = network(requireConfig(home)).mode;
  if (free.moved && mode !== "local") {
    try {
      return await networkCommand(def, home, [mode], io, sys);
    } catch (e) {
      if (!(e instanceof CliError)) throw e;
      io.err(`${titleOf(def)} is installed, but its page is not reached from outside at its new port yet: ${e.message}`);
      return e.exit;
    }
  }
  io.out(howToOpen(def, home));
  return 0;
}

/** `<app> rollback`: back to the copy kept at the last install, and to the data saved then, when it was. */
export async function rollback(def: AppDef, home: string, args: readonly string[], io: Io, sys: Sys): Promise<number> {
  if (args.some((a) => a !== "--keep-data")) throw usageError(`Use it as: ${def.name} rollback [--keep-data]`);
  const p = paths(home, def.name);
  if (!existsSync(p.previous)) throw new CliError(`There is no build before this one to go back to.`, "rollback");
  requireElsewhere(def, home, sys, "rollback");
  const before = readInstalled(home, def.name);
  const from = before?.build ?? readBuild(p.app);
  const to = before?.previous ?? readBuild(p.previous);
  const restore = before?.backup != null && existsSync(before.backup) && !args.includes("--keep-data") ? before.backup : null;
  // Code that is older than the data cannot open it: going back then needs the data from before, too.
  const knows = factsOf(def, home, sys, p.previous);
  // The store is where the build that runs keeps it, as installing wrote down; the build gone back to may say otherwise.
  const store = before?.store ?? def.store ?? null;
  const database = changeOf(knows, heldIn(store ?? p.db));
  if (restore === null && database === "older") {
    throw new CliError(`${buildWords(to)} cannot read the data as it is now (its tables were changed since), and no copy of the data from before was kept${before?.backup != null && args.includes("--keep-data") ? ": leave out --keep-data to go back to the copy saved at the install" : ""}.`, "rollback");
  }
  const running = await stopApp(def, home, sys);
  // From here until the copy gone back to answers, the app is stopped. Whatever fails, what was done is
  // taken back, the app is started again when it ran, and what is said is how things then stand.
  const done = journal();
  let saved: string | null = null;
  let begun = false;
  try {
    // Going forward again to a build that changes the tables: the data is saved first, as an install does.
    if (restore === null && database === "changes") {
      const copy = saveData(home, def.name, store, "before-install");
      saved = copy;
      io.out(`The data's tables change with ${buildWords(to)}: the data as it is now is saved in ${copy}.`);
      done.did("the data as it was", () => (begun ? putBackWhole(home, def.name, sys, copy, store) : rmSync(copy, { recursive: true, force: true })));
    }
    // The two copies change places, so the same command goes forward again.
    rmSync(p.next, { recursive: true, force: true });
    await moveIn(done, sys, p.app, p.next);
    await moveIn(done, sys, p.previous, p.app);
    await moveIn(done, sys, p.next, p.previous);
    if (restore !== null) {
      const replaced = await putBack(home, def.name, sys, restore, store, done);
      io.out(`The data is as it was before ${buildWords(from)} was installed. What was there since is kept in ${replaced}.`);
    }
    // Going back is an install of the copy before: it is started and asked, whether or not the app was running.
    begun = true;
    const about = await startApp(def, home, sys);
    if (!sameBuild(about.build, to)) throw new CliError(`What answers is ${JSON.stringify(about.build)}, not ${buildWords(to)}.`, "rollback");
  } catch (e) {
    if (begun) await stopApp(def, home, sys).catch(() => {});
    return await backOut(def, home, sys, io, done, `${buildWords(to)} ${begun ? "did not start" : "was not gone back to"}, so ${titleOf(def)} is still on`, from, running, e);
  }
  writeFileSync(p.installed, `${JSON.stringify({ source: before?.source ?? null, origin: before?.origin ?? null, build: to, previous: from, backup: saved, store: knows?.store ?? store } satisfies Installed, null, 2)}\n`);
  writeCommand(def, home, sys);
  sayCommandBefore(def.name, sys, io);
  if (startupState(def, home, sys)) setStartup(def, home, sys, true);
  io.out(`${titleOf(def)} is back on ${buildWords(to)}. \`${def.name} rollback\` again returns to ${buildWords(from)}${restore !== null ? ", without the data that was replaced" : ""}.`);
  return 0;
}
