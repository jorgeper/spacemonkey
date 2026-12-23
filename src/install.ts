// Installing an app on this computer: a copy of its code in the app's home, from the worktree it is being
// worked on in, the local `main`, or a release fetched from where the code is published. The copy before it is
// kept, so one command goes back. The folder the code is worked on in is never what runs.
import { Database } from "bun:sqlite";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { networkCommand } from "./network.ts";
import { BUN_FLAGS, entryOf, holder, setStartup, startApp, startupState, stopApp } from "./background.ts";
import { appRoot, type Build, BUILD_FILE, buildWords, readBuild } from "./build.ts";
import { CliError, usageError } from "./errors.ts";
import type { AppDef } from "./core.ts";
import { ensureHome, ensureInstaller, ensureToken, network, paths, ports, requireConfig, setConfig } from "./home.ts";
import type { Io } from "./serve.ts";
import { complaint, samePath, type Sys, withoutLogin, within } from "./system.ts";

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

/** What the new code says about itself, asked of it before it is installed. */
type Facts = { migrations: number; store: string | null };

/** What an install would do, worked out before anything is changed. */
type Plan = {
  build: Build;
  /** The build that runs now. */
  installed: Build | null;
  /** Nothing is installed here yet. */
  first: boolean;
  running: boolean;
  /** Whether the new code would change the data's tables: `older` is code that the data is too new for. */
  database: "same" | "changes" | "older" | "unknown";
  /** Whether the data is saved first. */
  backup: boolean;
  /** Whether that was settled for this app once and for all (`[install] backup` in config.toml). */
  backupRemembered: boolean;
  /** Whether it would start when the person signs in, once installed. */
  startup: boolean;
  ports: { core: number; page: number };
};

function git(sys: Sys, cwd: string, args: string[], env?: Record<string, string>): string {
  const r = sys.run(["git", ...args], { cwd, env, timeout: 300_000 });
  if (r.code === 127) throw new CliError("Git is needed to install, and it is not on this computer.", "git");
  if (r.code !== 0) throw new CliError(`git ${args[0]} did not work: ${complaint(r)}`, "git");
  return r.stdout.trim();
}

/** A rename that waits out a folder Windows has not let go of yet, just after its program stopped. */
async function move(sys: Sys, from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      sys.rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 40 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw e;
      await sys.sleep(250);
    }
  }
}

/**
 * Makes each move in turn. When one cannot be made, those made before it are taken back, the last first, so
 * that every folder is where it was, and the one that could not be moved is said.
 */
async function moveAll(sys: Sys, steps: readonly (readonly [from: string, to: string])[]): Promise<void> {
  const made: (readonly [string, string])[] = [];
  for (const step of steps) {
    try {
      await move(sys, step[0], step[1]);
      made.push(step);
    } catch (e) {
      for (const [from, to] of made.reverse()) await move(sys, to, from).catch(() => {});
      const code = (e as NodeJS.ErrnoException).code;
      throw new CliError(`${step[0]} could not be moved${code === undefined ? "" : ` (${code})`}: something has it open, a shell standing in it or a program reading it. Close that, then run this again.`, "not_moved");
    }
  }
}

/**
 * Refuses when the command is typed in a folder it is about to move. Where the system does not let go of a
 * folder someone stands in, the move would fail once the app was stopped.
 */
function notStandingIn(def: AppDef, home: string, sys: Sys, command: string): void {
  const p = paths(home, def.name);
  const here = sys.cwd();
  const moved = [p.app, p.previous, p.next].find((dir) => within(dir, here));
  if (moved !== undefined) throw new CliError(`Run \`${def.name} ${command}\` from another folder: this one is in ${moved}, which it moves. Nothing was changed.`, "standing_in");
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
  if (!samePath(checkout, root)) throw new CliError(`${def.name} must be at the top of its repository to be installed from it (${checkout}).`, "install");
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
    if (at.main === null || !existsSync(at.main)) throw new CliError(`The folder ${def.name}'s code is kept in is not known here. Install from that folder once: there, run \`bun src/main.ts install main\`.`, "install");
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
  if (at.origin === null) throw new CliError(`Where ${def.name} is published is not known: its repository has no \`origin\`.`, "install");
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
    const said = JSON.parse(r.stdout) as { migrations?: unknown; store?: unknown };
    if (r.code !== 0 || typeof said.migrations !== "number") return null;
    return { migrations: said.migrations, store: typeof said.store === "string" ? said.store : null };
  } catch {
    return null;
  }
}

/** How many changes to its tables the data has had; null when there is no data yet. */
function applied(file: string): number | null {
  if (!existsSync(file)) return null;
  try {
    const db = new Database(file, { readonly: true });
    try {
      return Number(db.query<{ value: string }, []>("SELECT value FROM spacemonkey_meta WHERE key = 'migrations'").get()?.value ?? 0);
    } finally {
      db.close();
    }
  } catch {
    return 0;
  }
}

const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, "Z").replaceAll(":", "-");
/** What is in the state folder only while the app runs, or only for one moment: never saved, never put back. */
const PASSING = new Set(["core.lock", "core.stop", "link"]);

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

/** Puts saved data back. What is there now is kept beside it, in a folder of `backups` named `…-replaced`. */
async function putBack(home: string, name: string, sys: Sys, backup: string, store: string | null): Promise<string> {
  const p = paths(home, name);
  const replaced = join(p.backups, `${stamp()}-replaced`);
  mkdirSync(replaced, { recursive: true, mode: 0o700 });
  await move(sys, join(home, "state"), join(replaced, "state"));
  cpSync(join(backup, "state"), join(home, "state"), { recursive: true, preserveTimestamps: true });
  if (store !== null && existsSync(join(backup, "store"))) {
    mkdirSync(join(replaced, "store"));
    for (const end of ["", "-wal", "-shm"]) {
      if (existsSync(store + end)) await move(sys, store + end, join(replaced, "store", basename(store) + end));
      const saved = join(backup, "store", basename(store) + end);
      if (existsSync(saved)) copyFileSync(saved, store + end);
    }
  }
  return replaced;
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
function writeCommand(def: AppDef, home: string, sys: Sys): string | null {
  if (sys.binDir === null) return null;
  const app = paths(home, def.name).app;
  const entry = join(app, entryOf(app, def.name));
  // What `bun link` leaves for the same name would be found first, and runs the folder the code is worked on in.
  for (const end of [".exe", ".bunx"]) rmSync(join(sys.binDir, def.name + end), { force: true });
  writeFileSync(join(sys.binDir, `${def.name}.cmd`), `@echo off\r\n"${sys.bun}" ${BUN_FLAGS.join(" ")} "${entry}" %*\r\n`);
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
  if (!asked.plan) notStandingIn(def, home, sys, "install");
  const before = readInstalled(home, def.name);
  const first = !existsSync(p.app);
  // Asked before anything is fetched: when it cannot be told whether the app runs, nothing is begun.
  const running = holder(home, def.name) !== null;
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
  const had = applied(store ?? p.db);
  const database: Plan["database"] = had === null ? "same" : facts === null ? "unknown" : facts.migrations === had ? "same" : facts.migrations < had ? "older" : "changes";
  const remembered = (requireConfig(home).install as { backup?: unknown } | undefined)?.backup;
  const backup = (database === "changes" || database === "unknown") && (asked.backup ?? (typeof remembered === "boolean" ? remembered : true));
  const configured = ports(def.name, requireConfig(home), def);

  if (asked.plan) {
    rmSync(dirname(staged), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    // The ports it would run on: a running app holds its own, so only one that is stopped can be asked about.
    const free = running ? configured : freePorts(def, home, sys);
    const startup = asked.startup ?? (first ? true : startupState(def, home, sys));
    const plan: Plan = { build, installed: first ? null : (before?.build ?? readBuild(p.app)), first, running, database, backup, backupRemembered: typeof remembered === "boolean", startup, ports: { core: free.core, page: free.page } };
    io.out(JSON.stringify(plan, null, 2));
    return 0;
  }
  if (database === "older") {
    rmSync(p.next, { recursive: true, force: true });
    throw new CliError(`${buildWords(build)} is older than the data here: the data has had ${had} changes to its tables and this code knows ${facts!.migrations}. \`${def.name} rollback\` goes back to the build before, with the data as it was then.`, "install");
  }
  if (asked.remember && asked.backup !== null) setConfig(home, "install", "backup", asked.backup);

  if (running) {
    io.out(`Stopping ${def.name}…`);
    await stopApp(def, home, sys);
  }
  let saved: string | null = null;
  if (backup) {
    saved = saveData(home, def.name, store, "before-install");
    io.out(`The data's tables change with this build: the data as it is now is saved in ${saved}.`);
  }
  const configBefore = existsSync(p.config) ? readFileSync(p.config, "utf8") : null;
  const free = freePorts(def, home, sys);
  if (free.moved || first) {
    setConfig(home, "core", "port", free.core);
    setConfig(home, "page", "port", free.page);
    if (free.moved) io.out(`Ports ${configured.core} and ${configured.page} are taken on this computer: ${def.name} now uses ${free.core} and ${free.page}.`);
  }
  ensureInstaller(home);

  rmSync(p.previous + ".old", { recursive: true, force: true });
  try {
    await moveAll(sys, [...(existsSync(p.previous) && !first ? [[p.previous, p.previous + ".old"] as const] : []), ...(first ? [] : [[p.app, p.previous] as const]), [p.next, p.app]]);
  } catch (e) {
    // Nothing was put in place: the copy that ran is where it was, on the ports it had, and runs again when it did.
    rmSync(p.next, { recursive: true, force: true });
    if (free.moved && configBefore !== null) writeFileSync(p.config, configBefore, { mode: 0o600 });
    if (running) await startApp(def, home, sys).catch(() => {});
    io.err(`${buildWords(build)} was not installed${first ? "" : `, so ${def.name} is still on ${buildWords(before?.build ?? readBuild(p.app))}${running ? " and running" : ""}`}.`);
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }

  io.out(`Starting ${buildWords(build)}…`);
  try {
    const about = await startApp(def, home, sys);
    if (!sameBuild(about.build, build)) throw new CliError(`What answers is ${JSON.stringify(about.build)}, not the build just installed.`, "install");
  } catch (e) {
    // Back to how it was: the copy before, the data before, and running when it was.
    await stopApp(def, home, sys).catch(() => {});
    rmSync(p.next, { recursive: true, force: true });
    if (!first) {
      await move(sys, p.app, p.next);
      await move(sys, p.previous, p.app);
      if (existsSync(p.previous + ".old")) await move(sys, p.previous + ".old", p.previous);
      rmSync(p.next, { recursive: true, force: true });
      if (saved !== null) await putBack(home, def.name, sys, saved, store);
      if (running) await startApp(def, home, sys).catch(() => {});
    } else {
      // Nothing ran here before: the copy that does not start is not left to be taken for one that did.
      rmSync(p.app, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
    // Ports moved for this build go back with it.
    if (free.moved && configBefore !== null) writeFileSync(p.config, configBefore, { mode: 0o600 });
    io.err(`${buildWords(build)} did not start${first ? "" : `, so ${def.name} is back on ${buildWords(before?.build ?? readBuild(p.app))}${running ? " and running" : ""}`}.`);
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
  rmSync(p.previous + ".old", { recursive: true, force: true });
  const previous = first ? null : (before?.build ?? readBuild(p.previous));
  writeFileSync(p.installed, `${JSON.stringify({ source: at.main, origin: at.origin === null ? null : withoutLogin(at.origin), build, previous, backup: saved, store } satisfies Installed, null, 2)}\n`);

  io.out(`${def.name} runs ${buildWords(build)}.${previous === null ? "" : ` Before it: ${buildWords(previous)}; \`${def.name} rollback\` goes back.`}`);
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
    // The task is written again as this kit writes it: one from an earlier install may start the app another way.
    setStartup(def, home, sys, true);
  }
  // The tailnet or the tunnel still points at the port the page had: it is pointed at the new one.
  const mode = network(requireConfig(home)).mode;
  if (free.moved && mode !== "local") {
    try {
      return await networkCommand(def, home, [mode], io, sys);
    } catch (e) {
      if (!(e instanceof CliError)) throw e;
      io.err(`${def.name} is installed, but its page is not reached from outside at its new port yet: ${e.message}`);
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
  notStandingIn(def, home, sys, "rollback");
  const before = readInstalled(home, def.name);
  const from = before?.build ?? readBuild(p.app);
  const to = before?.previous ?? readBuild(p.previous);
  const restore = before?.backup != null && existsSync(before.backup) && !args.includes("--keep-data") ? before.backup : null;
  // Code that is older than the data cannot open it: going back then needs the data from before, too.
  const knows = factsOf(def, home, sys, p.previous);
  // The store is where the build that runs keeps it, as installing wrote down; the build gone back to may say otherwise.
  const store = before?.store ?? def.store ?? null;
  const had = applied(store ?? p.db);
  if (restore === null && knows !== null && had !== null && knows.migrations < had) {
    throw new CliError(`${buildWords(to)} cannot read the data as it is now (its tables were changed since), and no copy of the data from before was kept${before?.backup != null && args.includes("--keep-data") ? ": leave out --keep-data to go back to the copy saved at the install" : ""}.`, "rollback");
  }
  const running = await stopApp(def, home, sys);
  // Going forward again to a build that changes the tables: the data is saved first, as an install does.
  const saved = restore === null && knows !== null && had !== null && knows.migrations > had ? saveData(home, def.name, store, "before-install") : null;
  if (saved !== null) io.out(`The data's tables change with ${buildWords(to)}: the data as it is now is saved in ${saved}.`);
  // The two copies change places, so the same command goes forward again.
  rmSync(p.next, { recursive: true, force: true });
  try {
    await moveAll(sys, [[p.app, p.next], [p.previous, p.app], [p.next, p.previous]]);
  } catch (e) {
    // Neither copy changed places: the app runs again when it did, on the build it was on.
    if (running) await startApp(def, home, sys).catch(() => {});
    io.err(`${buildWords(to)} was not gone back to, so ${def.name} is still on ${buildWords(from)}${running ? " and running" : ""}.`);
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
  let replaced: string | null = null;
  if (restore !== null) {
    replaced = await putBack(home, def.name, sys, restore, store);
    io.out(`The data is as it was before ${buildWords(from)} was installed. What was there since is kept in ${replaced}.`);
  }
  // Going back is an install of the copy before: it is started and asked, whether or not the app was running.
  try {
    const about = await startApp(def, home, sys);
    if (!sameBuild(about.build, to)) throw new CliError(`What answers is ${JSON.stringify(about.build)}, not ${buildWords(to)}.`, "rollback");
  } catch (e) {
    // It does not start: the two copies and the data go back to how they were a moment ago.
    await stopApp(def, home, sys).catch(() => {});
    await move(sys, p.app, p.next);
    await move(sys, p.previous, p.app);
    await move(sys, p.next, p.previous);
    const undo = replaced ?? saved;
    if (undo !== null) await putBack(home, def.name, sys, undo, store);
    if (running) await startApp(def, home, sys).catch(() => {});
    io.err(`${buildWords(to)} did not start, so ${def.name} is still on ${buildWords(from)}${running ? " and running" : ""}.`);
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
  writeFileSync(p.installed, `${JSON.stringify({ source: before?.source ?? null, origin: before?.origin ?? null, build: to, previous: from, backup: saved, store: knows?.store ?? store } satisfies Installed, null, 2)}\n`);
  writeCommand(def, home, sys);
  sayCommandBefore(def.name, sys, io);
  if (startupState(def, home, sys)) setStartup(def, home, sys, true);
  io.out(`${def.name} is back on ${buildWords(to)}. \`${def.name} rollback\` again returns to ${buildWords(from)}${restore !== null ? ", without the data that was replaced" : ""}.`);
  return 0;
}
