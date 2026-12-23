// An installed app in the background: started and stopped from its command line, and started when the person
// signs in to the computer. What runs is always the installed copy (`app` in the app's home), never the folder
// the code is worked on in.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, win32 } from "node:path";
import type { Build } from "./build.ts";
import { call } from "./client.ts";
import type { AppDef } from "./core.ts";
import { CliError } from "./errors.ts";
import { envName, paths, titleOf } from "./home.ts";
import { CORE_LOCK, lockHolder } from "./lock.ts";
import { complaint, isDefaultHome, type Sys } from "./system.ts";

const START_WAIT_MS = 30_000;
/** How long a core is given to stop: an app may have a store of its own to close, which takes a while. */
const STOP_WAIT_MS = 30_000;
const POLL_MS = 250;

/**
 * What bun is told whenever it runs an installed app: to read no `.env` from the folder the command is typed
 * in. An app's secrets are in its home, and another project's are not its to take.
 */
export const BUN_FLAGS = ["--no-env-file"];

/** What `about` answers, as far as these commands read it. */
export type About = { name: string; version: string | null; build: Build };

/** The program an app's folder starts with: what its `package.json` names as its command. */
export function entryOf(root: string, name: string): string {
  try {
    const bin = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { bin?: string | Record<string, string> }).bin;
    const said = typeof bin === "string" ? bin : bin?.[name];
    if (typeof said === "string" && said !== "") return said;
  } catch {
    // No package.json to read: the usual place.
  }
  return "src/main.ts";
}

/**
 * The process of the core running in `home`, when there is one: the live process the home's lock names, shown
 * to be a core by when it started and what it runs. A lock left by a core that ended without releasing it may
 * name a number the system has since given to another program, and that one is never taken for the core.
 * `title` is what the app is called when that cannot be told.
 */
export function holder(home: string, name: string, title = name): number | null {
  const lock = paths(home, name).lock;
  const held = lockHolder(lock, CORE_LOCK);
  // Neither shown to be the core nor shown not to be: nothing is done on a guess either way. Taking it for
  // the core could end another program; taking it for nothing would change the app's files under a core that runs.
  if (held !== null && !held.verified) {
    throw new CliError(`${lock} names process ${held.pid}, and it could not be told whether that is ${title} running. Nothing was changed. Run this again; when ${title} is not running, delete that file first.`, "not_shown");
  }
  return held?.pid ?? null;
}

/** The core, for asking again and again while one starts: a process not yet shown to be it is not one yet. */
function shownCore(home: string, name: string): number | null {
  const held = lockHolder(paths(home, name).lock, CORE_LOCK);
  return held !== null && held.verified ? held.pid : null;
}

/** The last lines of a file, for saying why something did not start. */
function tail(file: string, from: number, n = 8): string {
  try {
    return readFileSync(file).subarray(from).toString("utf8").trimEnd().split(/\r?\n/).slice(-n).join("\n");
  } catch {
    return "";
  }
}

const notInstalled = (def: AppDef) => new CliError(`${titleOf(def)} is not installed here. In the folder its code is in, run \`bun src/main.ts install\`.`, "not_installed");

/** Starts the installed app and waits until its core answers. What it says about itself. */
export async function startApp(def: AppDef, home: string, sys: Sys): Promise<About> {
  const p = paths(home, def.name);
  const entry = join(p.app, entryOf(p.app, def.name));
  if (!existsSync(entry)) throw notInstalled(def);
  const running = holder(home, def.name, titleOf(def));
  if (running !== null) return await call<About>(def, "about", {}, { home });
  rmSync(p.stop, { force: true });
  // Only what this start says is its reason when it fails, not what the log held before.
  const logged = existsSync(p.out) ? statSync(p.out).size : 0;
  const child = sys.spawnDetached([sys.bun, ...BUN_FLAGS, entry, "serve"], p.app, p.out, { [`${envName(def.name)}_HOME`]: home });
  const end = Date.now() + START_WAIT_MS;
  for (;;) {
    await sys.sleep(POLL_MS);
    if (shownCore(home, def.name) !== null) {
      try {
        return await call<About>(def, "about", {}, { home });
      } catch (e) {
        if (!(e instanceof CliError) || e.code !== "not_running") throw e;
      }
    }
    const gone = !sys.alive(child) && shownCore(home, def.name) === null;
    if (gone || Date.now() >= end) {
      const last = tail(p.out, logged);
      throw new CliError(`${titleOf(def)} ${gone ? "stopped as it started" : `did not answer within ${START_WAIT_MS / 1000} seconds`}. See ${p.out}.${last === "" ? "" : `\nIts last lines:\n${last}`}`, "not_started");
    }
  }
}

/** Asks the running core to stop and waits until it is gone. False when none was running. */
export async function stopApp(def: AppDef, home: string, sys: Sys): Promise<boolean> {
  const p = paths(home, def.name);
  // Only a process shown to be the core is asked to stop, and later ended. Any other is left alone.
  const pid = holder(home, def.name, titleOf(def));
  if (pid === null) return false;
  // Windows has no signal one program can send and another catch: the core watches for this file instead.
  if (sys.platform === "win32") writeFileSync(p.stop, String(pid));
  else process.kill(pid, "SIGTERM");
  const end = Date.now() + STOP_WAIT_MS;
  while (sys.alive(pid)) {
    if (Date.now() >= end) {
      // A core from before the kit watched for the file, or one that hangs: ended the hard way, when it is
      // still the core that has that number.
      if (shownCore(home, def.name) === pid) sys.kill(pid);
      await sys.sleep(POLL_MS * 2);
      break;
    }
    await sys.sleep(POLL_MS);
  }
  rmSync(p.stop, { force: true });
  if (sys.alive(pid)) throw new CliError(`${titleOf(def)} (process ${pid}) could not be stopped.`, "not_stopped");
  return true;
}

/** Whether this process is the one the stop file asks to stop. */
export function stopAsked(home: string, name: string): boolean {
  try {
    return readFileSync(paths(home, name).stop, "utf8").trim() === String(process.pid);
  } catch {
    return false;
  }
}

/** A text in single quotes for PowerShell, which takes the curly ones for a quote as well: each is doubled. */
export const ps = (s: string) => `'${s.replace(/['\u2018-\u201b]/g, "$&$&")}'`;

/** The folder in Task Scheduler every app's task is in, and the task's name there: the app's. */
const TASK_PATH = "\\Space Monkey\\";

function powershell(sys: Sys, script: string): string {
  // -Command exits 1 when its last command failed, even with the error silenced: only a thrown one fails here.
  const wrapped = `$ErrorActionPreference = 'Stop'; try { ${script}; exit 0 } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`;
  const r = sys.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", wrapped], { timeout: 60_000 });
  if (r.code !== 0) throw new CliError(complaint(r) || `PowerShell ended with ${r.code}`, "task");
  return r.stdout.trim();
}

/** Why the app in this home cannot start at sign-in, in a sentence; null when it can. */
export function whyNoStartup(def: AppDef, home: string, sys: Sys): string | null {
  if (sys.platform !== "win32" && sys.platform !== "darwin") return "Starting at sign-in is built for Windows and macOS only.";
  if (!isDefaultHome(home, def.name)) return `Only the ${titleOf(def)} in its usual folder starts at sign-in, not one in ${home}.`;
  return null;
}

/**
 * The script that makes the task: when the person signs in to Windows, the installed app's `serve` under a
 * console of its own that has no window (`conhost --headless`), as that person, with no time limit.
 */
export function taskScript(def: AppDef, home: string, sys: Sys): string {
  const app = paths(home, def.name).app;
  const conhost = win32.join(process.env.WINDIR ?? "C:\\Windows", "System32", "conhost.exe");
  const args = `--headless "${sys.bun}" ${BUN_FLAGS.join(" ")} "${win32.join(app, win32.normalize(entryOf(app, def.name)))}" serve`;
  return [
    `$a = New-ScheduledTaskAction -Execute ${ps(conhost)} -Argument ${ps(args)} -WorkingDirectory ${ps(app)}`,
    `$t = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME`,
    `$s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)`,
    `Register-ScheduledTask -TaskPath ${ps(TASK_PATH)} -TaskName ${ps(def.name)} -Description ${ps(`Starts ${titleOf(def)} when you sign in.`)} -Action $a -Trigger $t -Settings $s -Force | Out-Null`,
  ].join("; ");
}

/** The name macOS knows an app's start at sign-in by. */
const launchAgentLabel = (name: string) => `spacemonkey.${name}`;

/** The file that makes macOS start the app: every one in this folder is read when the person signs in. */
const launchAgentFile = (name: string) => join(homedir(), "Library", "LaunchAgents", `${launchAgentLabel(name)}.plist`);

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * What that file says: when the person signs in, run the installed app's `serve`, once. It is not started
 * again when it ends, so `stop` stops it. macOS gives such a program a PATH with the system's own folders
 * only: it is given `path`, where Tailscale and the Dev Tunnel tool are found too.
 */
export function launchAgentPlist(def: AppDef, home: string, sys: Sys, path: string): string {
  const p = paths(home, def.name);
  const text = (s: string) => `<string>${xml(s)}</string>`;
  const argv = [sys.bun, ...BUN_FLAGS, join(p.app, entryOf(p.app, def.name)), "serve"];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${text(launchAgentLabel(def.name))}
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    ${text(a)}`).join("\n")}
  </array>
  <key>WorkingDirectory</key>${text(p.app)}
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key>${text(path)}</dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key>${text(p.out)}
  <key>StandardErrorPath</key>${text(p.out)}
</dict>
</plist>
`;
}

/** Runs macOS's `launchctl` on the signed-in person's own programs. */
const launchctl = (sys: Sys, verb: string, about = "") => sys.run(["/bin/launchctl", verb, `gui/${process.getuid?.() ?? 0}${about}`], { timeout: 10_000 });

/** Whether the file is there and macOS was not told to pass it over (`launchctl disable`). */
function launchAgentOn(name: string, sys: Sys): boolean {
  if (!existsSync(launchAgentFile(name))) return false;
  // One to a line: `"spacemonkey.photos" => disabled`, or `=> true` on an older macOS.
  const off = launchctl(sys, "print-disabled").stdout.split("\n");
  return !off.some((line) => line.includes(`"${launchAgentLabel(name)}"`) && /=>\s*(disabled|true)\b/.test(line));
}

/**
 * Writes the file, or takes it away. It is not loaded now: that would start the app at once, and unloading
 * it would end the app when it was started that way. Either is what the next sign-in finds.
 */
function setLaunchAgent(def: AppDef, home: string, sys: Sys, on: boolean): void {
  const file = launchAgentFile(def.name);
  if (!on) return rmSync(file, { force: true });
  // First, so that when macOS refuses no file is left that would start the app all the same.
  const enabled = launchctl(sys, "enable", `/${launchAgentLabel(def.name)}`);
  if (enabled.code !== 0) throw new CliError(complaint(enabled) || `launchctl ended with ${enabled.code}`, "task");
  mkdirSync(dirname(file), { recursive: true });
  // The folder its output goes to: macOS makes the file and not the folder.
  mkdirSync(dirname(paths(home, def.name).out), { recursive: true });
  const path = [dirname(sys.bun), ...(process.env.PATH ?? "").split(delimiter), "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  writeFileSync(file, launchAgentPlist(def, home, sys, [...new Set(path.filter((dir) => dir !== ""))].join(delimiter)), { mode: 0o644 });
}

/** Whether the app starts when the person signs in. */
export function startupState(def: AppDef, home: string, sys: Sys): boolean {
  if (whyNoStartup(def, home, sys) !== null) return false;
  if (sys.platform === "darwin") return launchAgentOn(def.name, sys);
  return powershell(sys, `$t = Get-ScheduledTask -TaskPath ${ps(TASK_PATH)} -TaskName ${ps(def.name)} -ErrorAction SilentlyContinue; if ($t) { 'on' }`) === "on";
}

/**
 * Writes what starts the app at sign-in again where it keeps a PATH, which is on macOS: a program its network
 * needs may have been installed since, in a folder that was not on it then. Nothing where it does not start so.
 */
export function renewStartup(def: AppDef, home: string, sys: Sys): void {
  if (sys.platform === "darwin" && startupState(def, home, sys)) setStartup(def, home, sys, true);
}

/** Makes the app start when the person signs in, or no longer. The running app is left as it is. */
export function setStartup(def: AppDef, home: string, sys: Sys, on: boolean): void {
  // Off is already so wherever it cannot be on.
  if (!on && !startupState(def, home, sys)) return;
  const why = whyNoStartup(def, home, sys);
  if (why !== null) throw new CliError(why, "unsupported");
  if (on && !existsSync(paths(home, def.name).app)) throw notInstalled(def);
  if (sys.platform === "darwin") return setLaunchAgent(def, home, sys, on);
  if (on) {
    powershell(sys, taskScript(def, home, sys));
  } else {
    powershell(sys, `Unregister-ScheduledTask -TaskPath ${ps(TASK_PATH)} -TaskName ${ps(def.name)} -Confirm:$false`);
  }
}
