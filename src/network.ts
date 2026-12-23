// How an app's page is reached from other computers: not at all (`local`), on the person's tailnet under a
// name of the app's own, or through a Dev Tunnel. `<app> network <mode>` sets one up as far as a program can,
// stops with one sentence at each step only the person can do (a sign-in in a browser, approving a device),
// and goes on from there when it is run again. The core and the page still listen on this computer alone.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { holder, renewStartup, startApp, stopApp } from "./background.ts";
import { CliError, usageError } from "./errors.ts";
import type { AppDef } from "./core.ts";
import { adminLogin, ensureInstaller, type Network, network, paths, ports, requireConfig, setConfig, titleOf } from "./home.ts";
import type { Io } from "./serve.ts";
import { complaint, samePath, type Sys } from "./system.ts";

/** The exit code of a command that stopped at a step only the person can do: do it, then run the command again. */
export const WAITING = 3;

/** A step only the person can do. */
class Waiting extends CliError {
  constructor(message: string) {
    super(message, "waiting", WAITING);
  }
}

// ---- A tailnet node of the app's own ----

/** What these commands start beside the core: the file its process id is written down in, and the program it is. */
const HELPERS = { tailnet: { file: "tailnet.pid", program: "tailscaled" }, tunnel: { file: "tunnel.pid", program: "devtunnel" } } as const;
type Helper = keyof typeof HELPERS;
const pidFile = (home: string, helper: Helper) => join(home, "state", HELPERS[helper].file);

type Node = { daemon: string; client: string; state: string; socket: string };

/** The app's own node: Tailscale's programs, where the node keeps what it is, and where it is talked to. */
function nodeOf(def: AppDef, home: string, sys: Sys): Node {
  const [daemon, client] = [sys.which("tailscaled"), sys.which("tailscale")];
  if (daemon === null || client === null) {
    // The Tailscale app for the Mac has no `tailscaled` to run a second node with: Homebrew's Tailscale does.
    const how = sys.platform === "darwin" ? "Tailscale's command line programs are not installed on this computer (the Tailscale app does not have them all). Install them with `brew install tailscale`" : "Tailscale is not installed on this computer. Install it from https://tailscale.com/download";
    throw new CliError(`${how} and run this again.`, "tailscale");
  }
  const state = join(home, "tailnet");
  return { daemon, client, state, socket: sys.platform === "win32" ? `\\\\.\\pipe\\spacemonkey-${def.name}` : join(state, "tailscaled.sock") };
}

type NodeStatus = { BackendState?: string; HaveNodeKey?: boolean; AuthURL?: string; Self?: { DNSName?: string; HostName?: string; UserID?: number }; User?: Record<string, { LoginName?: string }> };

/** Runs Tailscale's command line against the app's own node. */
const askNode = (sys: Sys, node: Node, args: string[], timeout = 30_000) => sys.run([node.client, `--socket=${node.socket}`, ...args], { timeout });

function nodeStatus(sys: Sys, node: Node): NodeStatus | null {
  const r = askNode(sys, node, ["status", "--json", "--peers=false"], 10_000);
  try {
    // A node that is not signed in answers with its state and a code that is not 0.
    return JSON.parse(r.stdout) as NodeStatus;
  } catch {
    return null;
  }
}

/**
 * Asks the node how it is, four times a second, until `done` says so of its answer or `tries` are used up. An
 * answer that could not be read leaves the one before.
 */
async function askUntil<T extends NodeStatus | null>(sys: Sys, node: Node, first: T, tries: number, done: (status: T) => boolean): Promise<T> {
  let status = first;
  for (let i = 0; i < tries && !done(status); i++) {
    await sys.sleep(250);
    status = (nodeStatus(sys, node) ?? status) as T;
  }
  return status;
}

/**
 * Starts the app's node when it does not answer: a second Tailscale on this computer, in the app's home, that
 * needs no network device and no administrator, and joins the tailnet under the app's name.
 */
async function ensureNode(home: string, def: AppDef, sys: Sys, node: Node): Promise<NodeStatus> {
  const answers = nodeStatus(sys, node);
  if (answers !== null) return answers;
  mkdirSync(node.state, { recursive: true, mode: 0o700 });
  const pid = sys.spawnDetached(
    [node.daemon, ...(sys.platform === "win32" ? ["--windows-mode=dev"] : []), "--tun=userspace-networking", "--port=0", `--statedir=${node.state}`, `--socket=${node.socket}`],
    node.state,
    paths(home, def.name).out,
  );
  writeFileSync(pidFile(home, "tailnet"), String(pid));
  const started = await askUntil<NodeStatus | null>(sys, node, null, 40, (status) => status !== null);
  if (started === null) throw new CliError(`${titleOf(def)}'s tailnet node did not start. See ${paths(home, def.name).out}.`, "tailscale");
  return started;
}

/** The file a node keeps what it is in, in its folder. */
const STATE_FILE = "tailscaled.state";

/** What that file is named in a folder a device was carried from, so that nothing started there is the device again. */
const CARRIED = `${STATE_FILE}.carried`;

/** Whether a node's folder holds a device that was signed in to a tailnet: Tailscale keeps each under a `profile-` key. */
function holdsDevice(state: string): boolean {
  try {
    return Object.keys(JSON.parse(readFileSync(join(state, STATE_FILE), "utf8")) as object).some((key) => key.startsWith("profile-"));
  } catch {
    return false;
  }
}

/** The first part of a name on the tailnet: the device's own name there. */
const label = (name: string | undefined | null) => (name ?? "").split(".")[0]!.toLowerCase();

/** A path as it is compared inside a command line: Windows tells neither capitals from small letters nor one slash from the other. */
const inCommand = (sys: Sys, text: string) => (sys.platform === "win32" ? text.toLowerCase().replaceAll("/", "\\") : text);

/** A Tailscale daemon that runs on this computer. Its command line is null when the system does not show it. */
type Daemon = { pid: number; command: string | null };

/**
 * Lists the Tailscale daemons on Windows, one to a line: the process id, then its command line. The
 * computer's own Tailscale, which Windows runs as a service, and the process that service starts are
 * marked: they are not run on a folder of anyone's.
 */
const WINDOWS_DAEMONS = `$service = (Get-CimInstance Win32_Service -Filter "Name='Tailscale'").ProcessId; Get-CimInstance Win32_Process -Filter "Name='tailscaled.exe'" | ForEach-Object { if ($_.ProcessId -eq $service -or $_.ParentProcessId -eq $service) { "$($_.ProcessId) service" } else { "$($_.ProcessId) $($_.CommandLine)" } }`;

/**
 * The Tailscale daemons running on this computer, but for its own Tailscale service: null when the system
 * could not be asked. One started as administrator, or by another account, is listed without its command
 * line, so where it runs cannot be told.
 */
function daemons(sys: Sys): Daemon[] | null {
  const windows = sys.platform === "win32";
  const listed = windows ? sys.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_DAEMONS], { timeout: 30_000 }) : sys.run(["/bin/ps", "-axo", "pid=,command="], { timeout: 10_000 });
  if (listed.code !== 0) return null;
  const found: Daemon[] = [];
  for (const line of listed.stdout.split(/\r?\n/)) {
    const said = /^\s*(\d+)(?:\s+(.*))?$/.exec(line);
    if (said === null) continue;
    const command = (said[2] ?? "").trim();
    if (windows ? command !== "service" : /tailscaled/i.test(command)) found.push({ pid: Number(said[1]), command: command === "" ? null : command });
  }
  return found;
}

/** Which of `all` run on the node folder `state`: the folder itself, wherever the command names it, not one whose name only begins the same. */
function runningOn(sys: Sys, all: Daemon[], state: string): number[] {
  const folder = inCommand(sys, resolve(state)).replace(/[\\/]+$/, "");
  const names = (command: string): boolean => {
    for (let at = command.indexOf(folder); at !== -1; at = command.indexOf(folder, at + 1)) if (!/[^\s"'\\/]/.test(command.charAt(at + folder.length))) return true;
    return false;
  };
  return all.filter((daemon) => names(inCommand(sys, daemon.command ?? ""))).map((daemon) => daemon.pid);
}

/**
 * Makes a device the app had on the tailnet before, under an installer of its own, the app's own node: what
 * that node is, is copied from `from` into the app's home. The app keeps its name and its address, and nobody
 * signs in again. Two daemons must never run as one device, so nothing is copied while one runs on either
 * folder, or while it cannot be told where one runs; afterwards the folder it came from no longer holds the
 * device under the name a daemon looks for.
 */
function carry(def: AppDef, io: Io, sys: Sys, node: Node, from: string): void {
  const source = resolve(from);
  if (!existsSync(join(source, STATE_FILE))) {
    const carried = existsSync(join(source, CARRIED)) ? ` The device that was there was carried into an app before (${CARRIED}).` : "";
    throw new CliError(`${source} holds no Tailscale device: there is no ${STATE_FILE} in it.${carried}`, "tailscale");
  }
  if (samePath(source, node.state)) return;
  if (existsSync(join(node.state, STATE_FILE))) {
    throw new CliError(`${titleOf(def)} already has a device of its own, in ${node.state}. Nothing was copied. To go on as the one in ${source} in its place: \`${def.name} network local\`, delete ${node.state}, and run this again.`, "tailscale");
  }
  const all = daemons(sys);
  if (all === null) throw new CliError(`It could not be told whether a Tailscale daemon still runs on ${source}. Nothing was copied.`, "tailscale");
  const there = runningOn(sys, all, source);
  if (there.length > 0) {
    throw new CliError(`A Tailscale daemon still runs on ${source} (process ${there.join(", ")}). Stop it, and take away whatever starts it when you sign in, then run this again: two must never run as one device.`, "tailscale");
  }
  const here = runningOn(sys, all, node.state);
  if (here.length > 0) throw new CliError(`${titleOf(def)}'s own tailnet node is running (process ${here.join(", ")}). Run \`${def.name} network local\`, which ends it, then this again. Nothing was copied.`, "tailscale");
  const unseen = all.filter((daemon) => daemon.command === null).map((daemon) => daemon.pid);
  if (unseen.length > 0) {
    throw new CliError(`A Tailscale daemon runs on this computer whose folder is not shown (process ${unseen.join(", ")}: started as administrator, or by another account), so it could not be told whether it runs on ${source}. Stop it, then run this again. Nothing was copied.`, "tailscale");
  }
  try {
    // Everything but what the device is, then that file under another name, then its name: a copy that
    // stops half way leaves no device in the home, and is simply run again.
    cpSync(source, node.state, { recursive: true, filter: (file) => !samePath(file, join(source, STATE_FILE)) && !file.endsWith(".sock") });
    copyFileSync(join(source, STATE_FILE), join(node.state, `${STATE_FILE}.part`));
    renameSync(join(node.state, `${STATE_FILE}.part`), join(node.state, STATE_FILE));
  } catch (e) {
    throw new CliError(`The device could not be copied from ${source} into ${node.state}: ${e instanceof Error ? e.message : String(e)}. ${titleOf(def)} has no device yet: put that right and run this again.`, "tailscale");
  }
  try {
    renameSync(join(source, STATE_FILE), join(source, CARRIED));
    io.out(`The device kept in ${source} is now ${titleOf(def)}'s own, in ${node.state}. In ${source} its file is now named ${CARRIED}, so that nothing started on that folder is this device again: delete the folder once ${titleOf(def)} answers on the tailnet.`);
  } catch {
    io.out(`The device kept in ${source} is now ${titleOf(def)}'s own, in ${node.state}. Never start a Tailscale daemon on ${source} again: delete that folder once ${titleOf(def)} answers on the tailnet.`);
  }
}

/** The states a node stays in until something is done: the others are a node still starting. */
const SETTLED = ["Running", "NeedsLogin", "NeedsMachineAuth", "Stopped"];

/** The name the node asks the tailnet for, from its own settings (empty when it never asked for one): null when it does not say. */
function ownName(sys: Sys, node: Node): string | null {
  try {
    const said = (JSON.parse(askNode(sys, node, ["debug", "prefs"], 10_000).stdout) as { Hostname?: unknown }).Hostname;
    return typeof said === "string" ? said : null;
  } catch {
    return null;
  }
}

async function tailscale(def: AppDef, home: string, io: Io, sys: Sys, from: string | null): Promise<void> {
  const node = nodeOf(def, home, sys);
  if (from !== null) carry(def, io, sys, node, from);
  // Asked before the node is started: a device signed in before, here or where it was carried from.
  const held = holdsDevice(node.state);
  let status = await ensureNode(home, def, sys, node);
  const signedInBefore = held || status.HaveNodeKey === true;
  if (signedInBefore) {
    // Such a device comes up by itself, and is given the time to: asked too soon it would be signed in again,
    // and named again, for nothing.
    status = await askUntil(sys, node, status, 240, (s) => SETTLED.includes(s.BackendState ?? ""));
    if (!SETTLED.includes(status.BackendState ?? "")) {
      throw new CliError(`${titleOf(def)}'s device on the tailnet is still starting${status.BackendState ? ` (${status.BackendState})` : ""}. Nothing was changed: run this again in a minute.`, "tailscale");
    }
  }
  // A device keeps the name it has: only a new one is given the app's.
  let deviceName = signedInBefore ? label(status.Self?.DNSName) || def.name : def.name;
  if (status.BackendState !== "Running" && status.BackendState !== "NeedsMachineAuth") {
    let told = "";
    if (!status.AuthURL) {
      let asName = [`--hostname=${def.name}`];
      if (signedInBefore) {
        // A device that is stopped, or whose sign-in ran out, is brought back as it was: under the name it
        // asked for then, which its node says. The other settings are the ones every app's node has.
        const own = ownName(sys, node);
        const onTailnet = label(status.Self?.DNSName);
        if (own === null && onTailnet === "") {
          throw new CliError(`${titleOf(def)}'s device has to be brought up again, and its node did not say what name it has. Nothing was changed, since another name would move its page. Run this again; if it says the same, see ${paths(home, def.name).out}.`, "tailscale");
        }
        asName = own === null ? [`--hostname=${onTailnet}`] : own === "" ? [] : [`--hostname=${own}`];
        deviceName = onTailnet || own || def.name;
      }
      // `up` waits for the sign-in; it is left to do so, and what it is waiting for is read from the node.
      // What it says is kept in a file of its own, to be said here when it ends without an address.
      // Only Windows has `--unattended`, and Tailscale refuses it anywhere else.
      const said = join(dirname(paths(home, def.name).out), "tailnet-up.log");
      rmSync(said, { force: true });
      sys.spawnDetached([node.client, `--socket=${node.socket}`, "up", ...asName, ...(sys.platform === "win32" ? ["--unattended=true"] : []), "--accept-dns=false", "--accept-routes=false", "--timeout=15m"], node.state, said);
      status = await askUntil(sys, node, status, 60, (s) => Boolean(s.AuthURL) || s.BackendState === "Running");
      try {
        told = readFileSync(said, "utf8").trim().replace(/\s+/g, " ").slice(0, 300);
      } catch {
        // It said nothing.
      }
    }
    if (status.BackendState !== "Running" && status.BackendState !== "NeedsMachineAuth") {
      if (!status.AuthURL) {
        throw new CliError(`Tailscale did not bring ${titleOf(def)}'s device up, and gave no address to sign in at.${told === "" ? "" : ` It said: ${told}`} See ${paths(home, def.name).out}, and run this again.`, "tailscale");
      }
      throw new Waiting(`Sign ${titleOf(def)} in to your tailnet ${signedInBefore ? `again, as the device "${deviceName}"` : "as a new device"}: open ${status.AuthURL} in a browser, with your usual Tailscale account. Then run \`${def.name} network tailscale\` again.`);
    }
  }
  if (status.BackendState === "NeedsMachineAuth") {
    throw new Waiting(`Approve the ${signedInBefore ? "" : "new "}device "${deviceName}" at https://login.tailscale.com/admin/machines, then run \`${def.name} network tailscale\` again.`);
  }
  const host = (status.Self?.DNSName ?? "").replace(/\.$/, "").toLowerCase();
  if (host === "") throw new CliError(`${titleOf(def)}'s node is signed in but has no name on the tailnet: turn on MagicDNS for the tailnet, and run this again.`, "tailscale");
  const page = ports(def.name, requireConfig(home), def).page;
  const target = `http://127.0.0.1:${page}`;
  const serving = askNode(sys, node, ["serve", "status", "--json"]);
  if (!serving.stdout.includes(`"${target}"`) || !serving.stdout.includes(`"${host}:443"`)) {
    askNode(sys, node, ["serve", "reset"]);
    const served = askNode(sys, node, ["serve", "--bg", "--https=443", target], 60_000);
    if (served.code !== 0) {
      const said = (served.stderr.trim() || served.stdout.trim()).replace(/\s+/g, " ");
      // HTTPS is turned on for a tailnet once, by its owner, in the admin console: Tailscale says where.
      if (/https:\/\/login\.tailscale\.com\/\S+/.test(said)) throw new Waiting(`Tailscale has to be told this tailnet may serve HTTPS: ${said} Then run \`${def.name} network tailscale\` again.`);
      throw new CliError(`Tailscale would not serve the page: ${said}`, "tailscale");
    }
  }
  const login = (status.User?.[String(status.Self?.UserID)]?.LoginName ?? "").toLowerCase();
  // The login the device was signed in with is the installer's: one more name for the person they already
  // are to the app. Their id is settled first, so that it is never this login in a home that had another.
  ensureInstaller(home, login);
  setConfig(home, "network", "mode", "tailscale");
  setConfig(home, "network", "host", host);
  // Whoever installs the app is its administrator: on a tailnet, by the login Tailscale gives for them.
  const admin = adminLogin(requireConfig(home));
  if (admin === null && login !== "") setConfig(home, "admin", "login", login);
  const called = label(host);
  if (called !== def.name) io.out(signedInBefore ? `This device keeps the name it has on the tailnet: ${called}.` : `The name ${def.name} was taken on the tailnet: this device is ${called}.`);
  const installed = await restart(def, home, io, sys);
  io.out(`${titleOf(def)} is at https://${host} on your tailnet${admin ?? login ? `, and ${admin ?? login} is its administrator` : ""}.`);
  if (!installed) return;
  let answers = false;
  try {
    answers = (await fetch(`https://${host}/`, { signal: AbortSignal.timeout(8000), redirect: "manual" })).status < 500;
  } catch {
    // This computer may not be on the tailnet itself, or the certificate is still being made.
  }
  io.out(answers ? "It answers there." : "It could not be reached from this computer just now (the first visit waits for a certificate): open it from a device on the tailnet.");
}

// ---- A Dev Tunnel ----
// The commands are as Microsoft's reference gives them where it does (`create -d`, `port create -p --protocol`,
// `host`, `show`, `token --scopes`, `user show`). `--json`, and `--host-header` and `--origin-header` with
// `unchanged` on `port create`, are in the tool's own help (1.0.2214) and not in the reference.

type Tunnel = { tool: string; id: string | null };

function tunnelOf(def: AppDef, home: string, sys: Sys): Tunnel {
  const tool = sys.which("devtunnel");
  if (tool === null) throw new CliError(`The Dev Tunnel tool is not installed on this computer. Install it (${sys.platform === "win32" ? "`winget install Microsoft.devtunnel`" : "`brew install --cask devtunnel`"}) and run this again.`, "dev-tunnel");
  const said = (requireConfig(home).network as { tunnel?: unknown } | undefined)?.tunnel;
  return { tool, id: typeof said === "string" && /^[a-z0-9-]+(\.[a-z0-9]+)?$/.test(said) ? said : null };
}

/** The page's name in a tunnel: `<tunnel>-<port>.<cluster>.devtunnels.ms`, from an id like `x7k2m9q.usw2`. */
export function tunnelHost(id: string, port: number): string | null {
  const [name, cluster] = id.split(".");
  return name && cluster ? `${name}-${port}.${cluster}.devtunnels.ms` : null;
}

async function devTunnel(def: AppDef, home: string, io: Io, sys: Sys): Promise<void> {
  const tunnel = tunnelOf(def, home, sys);
  const dt = (args: string[], timeout = 60_000) => sys.run([tunnel.tool, ...args], { timeout });
  const who = dt(["user", "show"]);
  if (who.code !== 0 || /not logged in/i.test(who.stdout + who.stderr)) {
    throw new Waiting(`Sign in to Dev Tunnels: run \`devtunnel user login\` (a browser opens; \`-d\` gives a code to type in instead), then run \`${def.name} network dev-tunnel\` again.`);
  }
  const page = ports(def.name, requireConfig(home), def).page;
  let id = tunnel.id;
  let shown = id === null ? null : dt(["show", id, "--json"]);
  if (shown === null || shown.code !== 0) {
    // A tunnel of the app's own, that only the account that made it may open. It lasts while it is used.
    const made = dt(["create", "--json", "-d", `${def.name} (Space Monkey)`]);
    id = /"tunnelId"\s*:\s*"([^"]+)"/.exec(made.stdout)?.[1] ?? null;
    if (made.code !== 0 || id === null) throw new CliError(`The tunnel could not be made: ${complaint(made)}`, "dev-tunnel");
    shown = dt(["show", id, "--json"]);
  }
  if (!new RegExp(`"portNumber"\\s*:\\s*${page}\\b`).test(shown.stdout)) {
    // The page is told the name it was asked for under, and the browser's own origin, as its sign-in checks both.
    const port = dt(["port", "create", id!, "-p", String(page), "--protocol", "http", "--host-header", "unchanged", "--origin-header", "unchanged"]);
    if (port.code !== 0 && !/already exists|conflict/i.test(port.stderr + port.stdout)) throw new CliError(`The tunnel's port could not be made: ${complaint(port)}`, "dev-tunnel");
  }
  const host = tunnelHost(id!, page);
  if (host === null) throw new CliError(`The tunnel's id (${id}) does not say where it is.`, "dev-tunnel");
  setConfig(home, "network", "mode", "dev-tunnel");
  setConfig(home, "network", "host", host);
  setConfig(home, "network", "tunnel", id!);
  const installed = await restart(def, home, io, sys);
  io.out(`${titleOf(def)} is at https://${host}. Only the account that made the tunnel can open it: sign in there when asked, then \`${def.name} web link\` prints the link that signs the browser in to ${titleOf(def)}.`);
  if (!installed) return;
  // Asked through the tunnel as the account itself: the page's sign-in answers only when the request arrives as it expects.
  let answer: number | null = null;
  for (let i = 0; i < 20 && answer !== 200; i++) {
    await sys.sleep(1000);
    const token = /"token"\s*:\s*"([^"]+)"/.exec(dt(["token", id!, "--scopes", "connect", "--json"]).stdout)?.[1];
    if (token === undefined) break;
    try {
      answer = (await fetch(`https://${host}/_signin`, { headers: { "x-tunnel-authorization": `tunnel ${token}` }, signal: AbortSignal.timeout(8000), redirect: "manual" })).status;
    } catch {
      answer = null;
    }
  }
  if (answer === 200) io.out("It answers there.");
  else throw new CliError(`The page did not answer through the tunnel (${answer === null ? "no answer" : `HTTP ${answer}`}). See ${paths(home, def.name).out}.`, "dev-tunnel");
}

// ---- What runs beside the core ----

/**
 * Ends a program these commands started, by the process id they wrote down, when that process still is the
 * program: a number written down long ago may have been given to something else since, which is left alone.
 * A process that runs and could not be read is left too, with its number, to be ended another time.
 */
function endHelper(sys: Sys, home: string, helper: Helper): void {
  const file = pidFile(home, helper);
  let pid: number;
  try {
    pid = Number(readFileSync(file, "utf8").trim());
  } catch {
    // None was started.
    return;
  }
  if (Number.isInteger(pid) && pid > 0 && sys.alive(pid)) {
    const proc = sys.proc(pid);
    if (proc === null) return;
    if (proc.command.toLowerCase().includes(HELPERS[helper].program)) sys.kill(pid);
  }
  rmSync(file, { force: true });
}

/**
 * Starts what the app's network needs running beside its core (its tailnet node, or the tunnel's host), as
 * `serve` does when it starts. What is returned stops them. A problem is said and the core runs without.
 * `mode` is the network the core it runs beside was started on: the two never read it apart.
 */
export async function beside(def: AppDef, home: string, mode: Network["mode"], sys: Sys, say: (line: string) => void): Promise<() => void> {
  try {
    if (mode === "tailscale") {
      const node = nodeOf(def, home, sys);
      await ensureNode(home, def, sys, node);
      return () => endHelper(sys, home, "tailnet");
    }
    if (mode === "dev-tunnel") {
      const tunnel = tunnelOf(def, home, sys);
      if (tunnel.id === null) throw new CliError(`No tunnel is set up. Run \`${def.name} network dev-tunnel\`.`);
      endHelper(sys, home, "tunnel");
      writeFileSync(pidFile(home, "tunnel"), String(sys.spawnDetached([tunnel.tool, "host", tunnel.id], home, paths(home, def.name).out)));
      return () => endHelper(sys, home, "tunnel");
    }
  } catch (e) {
    say(`The page is not reachable from outside this computer: ${e instanceof Error ? e.message : String(e)}`);
  }
  return () => {};
}

/** Restarts the installed app so it reads its network anew. False when none is installed. */
async function restart(def: AppDef, home: string, io: Io, sys: Sys): Promise<boolean> {
  if (!existsSync(paths(home, def.name).app)) {
    io.out(`${titleOf(def)} is not installed here yet: the setting is kept for when it is.`);
    return false;
  }
  try {
    renewStartup(def, home, sys);
  } catch (e) {
    io.out(`What starts ${titleOf(def)} when you sign in could not be written again, so it may not be reachable after that: ${e instanceof Error ? e.message : String(e)}. Run \`${def.name} startup on\`.`);
  }
  await stopApp(def, home, sys);
  await startApp(def, home, sys);
  return true;
}

function current(def: AppDef, home: string, sys: Sys): string {
  const config = requireConfig(home);
  const net = network(config);
  // Whether it runs is said when it can be told; how the page is reached is said either way.
  let running: boolean | null = null;
  try {
    running = holder(home, def.name, titleOf(def)) !== null;
  } catch {
    // The lock names a process that could not be read.
  }
  const page = `http://127.0.0.1:${ports(def.name, config, def).page}`;
  const where = net.mode === "local" ? `on this computer only, at ${page}` : net.host === null ? `set to ${net.mode}, but not set up: run \`${def.name} network ${net.mode}\`` : net.mode === "tailscale" ? `on your tailnet at https://${net.host}` : `through a Dev Tunnel at https://${net.host}`;
  return `${titleOf(def)} is ${where}${running === null ? " (whether it is running could not be told)" : running ? "" : " (it is not running)"}.`;
}

/** `<app> network [local | tailscale [--from <folder>] | dev-tunnel]`. */
export async function networkCommand(def: AppDef, home: string, args: readonly string[], io: Io, sys: Sys): Promise<number> {
  const [mode, ...more] = args;
  // `--from` names the folder of a device the app already has on the tailnet, to go on as that device.
  const from = mode === "tailscale" && more.length === 2 && more[0] === "--from" ? more[1]! : null;
  if ((more.length > 0 && from === null) || (mode !== undefined && mode !== "local" && mode !== "tailscale" && mode !== "dev-tunnel")) {
    throw usageError(`Use it as: ${def.name} network [local | tailscale [--from <folder>] | dev-tunnel]`);
  }
  if (mode === undefined) {
    io.out(current(def, home, sys));
    return 0;
  }
  if (def.identify !== undefined && mode !== "local") io.out(`${titleOf(def)} says itself who is looking at its page, so the kit's sign-in for ${mode} is not used.`);
  if (mode === "tailscale") await tailscale(def, home, io, sys, from);
  else if (mode === "dev-tunnel") await devTunnel(def, home, io, sys);
  else {
    const before = network(requireConfig(home));
    setConfig(home, "network", "mode", "local");
    setConfig(home, "network", "host", null);
    await restart(def, home, io, sys);
    // A node or a tunnel's host started while setting one up, which no running core is beside.
    endHelper(sys, home, "tailnet");
    endHelper(sys, home, "tunnel");
    io.out(current(def, home, sys));
    const tunnel = (requireConfig(home).network as { tunnel?: unknown } | undefined)?.tunnel;
    // The device's own name, when the app was on the tailnet just now: it need not be the app's.
    const device = before.mode === "tailscale" && before.host !== null ? `the device "${label(before.host)}"` : "it";
    if (existsSync(join(home, "tailnet"))) io.out(`Its device on the tailnet is kept, for going back to: remove ${device} in Tailscale's admin console when it is not wanted.`);
    if (typeof tunnel === "string") io.out(`Its tunnel is kept, for going back to: \`devtunnel delete ${tunnel}\` when it is not wanted.`);
  }
  return 0;
}
