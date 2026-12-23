import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import type { AppDef } from "./core.ts";
import { CliError } from "./errors.ts";

/** What an app can be named: it is a command, a folder and a section of config.toml. */
export const APP_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** What an app is called: `name` where it is run by, `title` where people read it. */
export type Named = { name: string; title?: string };

/** The app's name as people read it: `title`, or the name it is run by when it gives none. For a sentence, never for a command, a path or an identifier. */
export const titleOf = (app: Named): string => app.title ?? app.name;

/** An app's name as the start of its environment variables: `photo-box` is `PHOTO_BOX`. */
export const envName = (name: string): string => name.toUpperCase().replaceAll("-", "_");

/** Where an app keeps everything: `<NAME>_HOME`, else `~/.<name>`. */
export function homeDir(name: string): string {
  return process.env[`${envName(name)}_HOME`] || join(homedir(), `.${name}`);
}

export function paths(home: string, name: string) {
  return {
    home,
    config: join(home, "config.toml"),
    env: join(home, ".env"),
    db: join(home, "state", `${name}.db`),
    lock: join(home, "state", "core.lock"),
    log: join(home, "logs", "core.log"),
    /** The installed code, a copy; the copy before it, kept for rolling back; and the one being made. */
    app: join(home, "app"),
    previous: join(home, "app.previous"),
    next: join(home, "app.next"),
    backups: join(home, "backups"),
    /** What installing last did here: the build, the one before it, where the code comes from. */
    installed: join(home, "install.json"),
    /** What the running core is asked to stop through, where no signal can be sent and caught. */
    stop: join(home, "state", "core.stop"),
    /** What `serve` and the programs it keeps running beside the core (a tailnet node, a tunnel) say. */
    out: join(home, "logs", "serve.log"),
  };
}

// chmod on Windows only changes the read-only flag. Give a new home an
// inheritable, owner-only ACL before creating the token or any other files.
// Never replace permissions on a populated directory supplied by the caller.
function privateWindowsHome(home: string): void {
  if (lstatSync(home).isSymbolicLink()) throw new Error("Choose a dedicated Windows home directory.");
  if (readdirSync(home).length !== 0) return;
  const system = join(process.env.SystemRoot!, "System32");
  const who = Bun.spawnSync([join(system, "whoami.exe"), "/user", "/fo", "csv", "/nh"], { timeout: 5000 });
  const sid = /,"(S-1-\d+(?:-\d+)+)"$/.exec(who.stdout.toString().trim())?.[1];
  if (!who.success || !sid) throw new Error("Could not identify the Windows account for setup.");
  const acl = Bun.spawnSync([
    join(system, "icacls.exe"), resolve(home), "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`,
  ], { timeout: 5000 });
  if (!acl.success) throw new Error("Could not make the Windows home private. Check the folder permissions.");
}

/** Creates the home, state, logs and owner settings. On Unix, also tighten existing permissions. */
export function ensureHome(home: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") privateWindowsHome(home);
  else chmodSync(home, 0o700);
  for (const dir of [join(home, "state"), join(home, "logs")]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  const env = join(home, ".env");
  if (!existsSync(env)) writeFileSync(env, "", { mode: 0o600 });
  chmodSync(env, 0o600);
}

function unquote(v: string): string {
  if (v.length >= 2 && ((v[0] === '"' && v.at(-1) === '"') || (v[0] === "'" && v.at(-1) === "'"))) {
    return v.slice(1, -1);
  }
  return v;
}

export function readEnv(home: string): Record<string, string> {
  const file = join(home, ".env");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (t === "" || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    out[t.slice(0, eq).trim()] = unquote(t.slice(eq + 1).trim());
  }
  return out;
}

export function setEnv(home: string, name: string, value: string): void {
  const file = join(home, ".env");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  const entry = `${name}=${value}`;
  let found = false;
  const next = lines.map((line) => {
    const t = line.trim();
    if (!t.startsWith("#") && t.slice(0, Math.max(t.indexOf("="), 0)).trim() === name) {
      found = true;
      return entry;
    }
    return line;
  });
  if (!found) {
    while (next.length && next.at(-1) === "") next.pop();
    next.push(entry);
  }
  writeFileSync(file, next.join("\n").replace(/\n*$/, "\n"), { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** The owner's token (`<NAME>_TOKEN` in `.env`), or null when the home is not set up. */
export const ownerToken = (home: string, name: string): string | null => readEnv(home)[`${envName(name)}_TOKEN`] || null;

/** The owner's token, made on first use: 32 random bytes, base64url. */
export function ensureToken(home: string, name: string): string {
  const existing = ownerToken(home, name);
  if (existing) return existing;
  const token = randomBytes(32).toString("base64url");
  setEnv(home, `${envName(name)}_TOKEN`, token);
  return token;
}

export type Config = {
  /** The whole file as written; an app reads its own sections from it. Empty when it could not be read. */
  values: Record<string, unknown>;
  /** Why the file could not be read, when it could not. No command that needs a setting runs in that home. */
  problem: string | null;
};

/**
 * `config.toml` of a home: `{}` when there is none. A file that cannot be read gives no values and a
 * `problem`, and never stops whoever asks: what is done in that home goes through `requireConfig`.
 */
export function loadConfig(home: string): Config {
  const { values, wrong } = parsed(home);
  return { values, problem: wrong === null ? null : `config.toml could not be read: ${wrong}` };
}

/** What the file says, or what is wrong in it, in the words of whatever could not read it. */
function parsed(home: string): { values: Record<string, unknown>; wrong: string | null } {
  const file = join(home, "config.toml");
  // Asked of the name itself: a link to a file that is gone is a file that cannot be read, not no file.
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return { values: {}, wrong: null };
  try {
    return { values: Bun.TOML.parse(readFileSync(file, "utf8")) as Record<string, unknown>, wrong: null };
  } catch (e) {
    return { values: {}, wrong: e instanceof Error ? e.message : String(e) };
  }
}

/** What an app says is wrong, as one line, however its own words are laid out. */
const oneLine = (problem: string): string => problem.trim().replace(/\s+/g, " ");

/**
 * `config.toml` of a home, for doing something there: what the file says, or a refusal that names the file
 * and what is wrong in it. A file that cannot be read is never taken for an empty one: the ports, the network
 * and the person who installed the app would all be guessed, and the guess is another installation's. The
 * command line asks this once, before any command that needs a setting; starting a core and calling one ask
 * it themselves, for code that does either without the command line. Those three give the `app`, whose own
 * sections are then refused in the same way when it says they are wrong (`configProblem`).
 */
export function requireConfig(home: string, app: Pick<AppDef, "configProblem"> = {}): Record<string, unknown> {
  const { values, wrong } = parsed(home);
  const refusal = (state: string, why: string) =>
    new CliError(`${join(home, "config.toml")} ${state}, so nothing was done (${why}). Put the file right, then run this again.`, "config");
  if (wrong !== null) throw refusal("cannot be read", wrong);
  const problem = app.configProblem?.(values) ?? null;
  if (problem !== null) throw refusal("is wrong", oneLine(problem));
  return values;
}

/** The sections of config.toml that are the kit's: it writes them, and an app neither reads nor writes them. */
const KIT_SECTIONS = ["core", "page", "network", "admin", "installer", "install"] as const;
type KitSection = (typeof KIT_SECTIONS)[number];

/** What a setting in config.toml can be set to; `null` takes it out. */
type Setting = string | number | boolean | readonly string[] | null;

const tomlValue = (v: Exclude<Setting, null>): string => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v));

/** How many lines the setting that begins at `at` takes: a list or a text may go on over several. */
function linesOf(lines: readonly string[], at: number): number {
  for (let n = 1; at + n <= lines.length; n++) {
    try {
      Bun.TOML.parse(`${lines.slice(at, at + n).join("\n")}\n`);
      return n;
    } catch {
      // Not the whole of it yet.
    }
  }
  return 1;
}

/** `before`, the text of a config.toml, with one setting written in it and every other line as it was. */
function withSetting(before: string, section: string, key: string, value: Setting): string {
  // A line keeps the ending it has, and a new one gets the file's: Windows' is a carriage return, then a newline.
  const cr = before.includes("\r\n") ? "\r" : "";
  const lines = (before === "" || before.endsWith("\n") ? before : `${before}${cr}\n`).split("\n");
  const header = lines.findIndex((l) => new RegExp(`^\\s*\\[\\s*${section}\\s*\\]\\s*(#.*)?\\s*$`).test(l));
  const entry = value === null ? null : `${key} = ${tomlValue(value)}${cr}`;
  if (header === -1) {
    if (entry === null) return before;
    while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
    lines.push(...(lines.length > 0 ? [cr] : []), `[${section}]${cr}`, entry, "");
  } else {
    let end = lines.findIndex((l, i) => i > header && /^\s*\[/.test(l));
    if (end === -1) end = lines.length;
    const at = lines.findIndex((l, i) => i > header && i < end && new RegExp(`^\\s*${key}\\s*=`).test(l));
    if (at !== -1) lines.splice(at, linesOf(lines, at), ...(entry === null ? [] : [entry]));
    else if (entry !== null) {
      let last = end;
      while (last > header + 1 && lines[last - 1]!.trim() === "") last--;
      lines.splice(last, 0, entry);
    }
  }
  return lines.join("\n");
}

/** The text of a config.toml; empty when there is none. */
const configText = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8") : "");

/** Writes a config.toml, when what it is to say is not what it says. */
function saveConfig(file: string, before: string, text: string): void {
  if (text !== before) writeFileSync(file, text, { mode: 0o600 });
}

/**
 * Writes one of the kit's settings in config.toml (`[section] key = value`), leaving every other line as the
 * person wrote it; `null` takes the setting out. The file is written only when what would be written can be
 * read back. An app is not given this: it writes its own section, with `setOwnConfig`.
 */
export function setConfig(home: string, section: KitSection, key: string, value: Setting): void {
  const file = join(home, "config.toml");
  const before = configText(file);
  const text = withSetting(before, section, key, value);
  try {
    Bun.TOML.parse(text);
  } catch {
    throw new Error(`config.toml could not be changed: check ${file} by hand first.`);
  }
  saveConfig(file, before, text);
}

/**
 * Writes settings in the app's own section of config.toml, the one under its name (`[photos] key = value`),
 * leaving every other line as the person wrote it; `null` takes a setting out. All of them are written, or
 * none: it refuses in a home whose file cannot be read, when the app would call the outcome wrong
 * (`configProblem`), and when the file is laid out so that they cannot be put in. A secret goes in `.env`,
 * with `setEnv`.
 *
 * A running core goes on with the file as it was when it started (`ctx.config`, `core.config`); what is
 * written here is read at once with `loadConfig`.
 */
export function setOwnConfig(app: Pick<AppDef, "name" | "configProblem">, home: string, settings: Record<string, Setting>): void {
  const section = app.name;
  if (!APP_NAME.test(section)) throw new Error(`"${section}" is not an app's name.`);
  if ((KIT_SECTIONS as readonly string[]).includes(section)) throw new Error(`\`[${section}]\` in config.toml is the kit's own section.`);
  for (const key of Object.keys(settings)) {
    if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`The setting "${key}" must be named with letters, digits, _ and -.`);
  }
  const file = join(home, "config.toml");
  const refusal = (why: string) => new CliError(`\`[${section}]\` in ${file} was not changed: ${why}`, "config");
  const values = requireConfig(home);
  const before = configText(file);
  const text = Object.entries(settings).reduce((t, [key, value]) => withSetting(t, section, key, value), before);

  // What would be written must say what was asked, and the same as before everywhere else.
  const own = { ...(values[section] as Record<string, unknown> | undefined), ...settings };
  for (const [key, value] of Object.entries(own)) if (value === null) delete own[key];
  let after: Record<string, unknown> | null = null;
  try {
    after = Bun.TOML.parse(text) as Record<string, unknown>;
  } catch {
    // Said below.
  }
  if (after === null || !Bun.deepEquals({ ...after, [section]: after[section] ?? {} }, { ...values, [section]: own })) {
    throw refusal("the setting cannot be put in the file as it is laid out. Change it there by hand.");
  }
  const problem = app.configProblem?.(after) ?? null;
  if (problem !== null) throw refusal(oneLine(problem));
  saveConfig(file, before, text);
}

const isPort = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 65535;

/**
 * The two ports, each from the first that names one: the environment (`<NAME>_PORT`, `<NAME>_PAGE_PORT`, or
 * the variables the app names in `env`),
 * config.toml (`[core] port`, `[page] port`), the app's own. The page port is the one after the core's
 * unless something names it.
 */
export function ports(
  name: string,
  config: Record<string, unknown>,
  def: { port: number; pagePort?: number; env?: { port?: string; pagePort?: string } },
): { core: number; page: number } {
  const section = (key: string) => (typeof config[key] === "object" && config[key] !== null ? (config[key] as Record<string, unknown>).port : undefined);
  const pick = (...from: unknown[]) => from.map((v) => (typeof v === "string" && v !== "" ? Number(v) : v)).find(isPort);
  const core = pick(process.env[def.env?.port ?? `${envName(name)}_PORT`], section("core"), def.port) ?? def.port;
  const page = pick(process.env[def.env?.pagePort ?? `${envName(name)}_PAGE_PORT`], section("page"), def.pagePort) ?? (core === 0 ? 0 : core + 1);
  return { core, page };
}

/** The addresses a browser may reach the page under (`[page] origins`), besides the one the request itself names. */
export function origins(config: Record<string, unknown>): string[] {
  const page = config.page;
  const list = typeof page === "object" && page !== null ? (page as Record<string, unknown>).origins : undefined;
  return Array.isArray(list) ? list.filter((o): o is string => typeof o === "string") : [];
}

/**
 * How the page is reached, as `[network]` in config.toml says: on this computer only (`local`, when nothing
 * is said), on a tailnet under a name of the app's own, or through a Dev Tunnel. `host` is the name it has
 * there (`notes.example.ts.net`), without a scheme or a port.
 */
export type Network = { mode: "local" | "tailscale" | "dev-tunnel"; host: string | null };

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function network(config: Record<string, unknown>): Network {
  const said = typeof config.network === "object" && config.network !== null ? (config.network as Record<string, unknown>) : {};
  const mode = said.mode === "tailscale" || said.mode === "dev-tunnel" ? said.mode : "local";
  const host = typeof said.host === "string" && HOST.test(said.host) ? said.host : null;
  return { mode, host: mode === "local" ? null : host };
}

/** The login of the app's administrator (`[admin] login`), when the person who installed it has one there. */
export function adminLogin(config: Record<string, unknown>): string | null {
  const said = typeof config.admin === "object" && config.admin !== null ? (config.admin as Record<string, unknown>).login : undefined;
  return typeof said === "string" && said.trim() !== "" ? said.trim().toLowerCase() : null;
}

/** The account this runs under: the person who installed the app, as this computer names them. */
export const installer = (): string => userInfo().username.toLowerCase();

/**
 * The person who installed the app, to the app: one `id`, fixed once and the same however they come in, and
 * every name that means them (the account on this computer, their login on the tailnet).
 */
export type Installer = { id: string; names: string[] };

const lower = (v: unknown): string => (typeof v === "string" ? v.trim().toLowerCase() : "");

/** What config.toml says under `[installer]`; empty when it says nothing there. */
const installerSection = (config: Record<string, unknown>): Record<string, unknown> =>
  typeof config.installer === "object" && config.installer !== null ? (config.installer as Record<string, unknown>) : {};

/**
 * Who the installer is, as `[installer]` in config.toml says. In a home where that is not written yet, what
 * `ensureInstaller` would write: the administrator's login when one is recorded (the kit records the
 * installer's own there, when the app goes on a tailnet), else the account this runs under.
 */
export function installerOf(config: Record<string, unknown>): Installer {
  const said = installerSection(config);
  const admin = adminLogin(config);
  const id = lower(said.id) || admin || installer();
  const names = Array.isArray(said.names) ? said.names.map(lower) : [installer(), admin ?? ""];
  return { id, names: [...new Set([id, ...names])].filter((n) => n !== "") };
}

/** Whether config.toml says who the installer is already: the id there is never written a second time. */
export const installerWritten = (config: Record<string, unknown>): boolean => lower(installerSection(config).id) !== "";

/** `login` as the app knows that person: the installer's id for any of the installer's names, else as it is. */
export const asInstaller = (who: Installer, login: string): string => (who.names.includes(login.trim().toLowerCase()) ? who.id : login);

/**
 * Writes who the installer is into config.toml, in a home that does not say yet, and answers it. The id is
 * never written a second time: what a person made stays filed under it, whatever is changed afterwards.
 * `also` is one more name that means the installer, learnt just now.
 */
export function ensureInstaller(home: string, also = ""): Installer {
  const config = requireConfig(home);
  const who = installerOf(config);
  const said = installerSection(config);
  const names = [...new Set([...who.names, also.trim().toLowerCase()])].filter((n) => n !== "");
  if (!installerWritten(config)) setConfig(home, "installer", "id", who.id);
  if (!Array.isArray(said.names) || names.length !== who.names.length) setConfig(home, "installer", "names", names);
  return { id: who.id, names };
}

/**
 * The part of an app's definition that says where it is and who administers it. The whole definition is one;
 * an app that asks before it has built its own gives the same of these as its definition will have.
 */
type Installed = Pick<AppDef, "name" | "port" | "pagePort" | "env" | "identify"> & { permissions?: { admin?: string } };

/** Where an installed app is and who administers it, as the kit works them out from the app's home. */
export type Installation = {
  /**
   * The page's address as people open it, with no slash at its end: the app's name on the tailnet or through
   * the tunnel, else this computer's own with the page's port. Null when there is none to give out: the
   * port is left to the system, or (in an app's tests) nothing listens.
   */
  address: string | null;
  /**
   * The administrator's login: the one the app names, else the one `config.toml` gives, else, where the
   * kit's link signs people in, the person who installed the app. A name that means the installer is given
   * as the installer's id, which is what they are signed in as. Null when there is none yet.
   */
  administrator: string | null;
  /** The id of the person who installed the app: the same on every network setting. */
  installer: string;
  /** How people are signed in, as Administration says it; null when the app does that itself. */
  provider: "Tailscale" | "Sign-in link" | null;
  network: Network;
  ports: { core: number; page: number };
};

/**
 * The same, from a config already read. `page` is the page's port when whoever asks knows it better than
 * `config.toml` does: the one it is about to be served on, or null when it is served on none.
 */
export function installationFrom(def: Installed, config: Record<string, unknown>, page?: number | null): Installation {
  const net = network(config);
  const at = ports(def.name, config, def);
  const port = page === undefined ? at.page : page;
  // Only the person who installed the app can ask for the kit's sign-in link, so there they administer it.
  const linked = def.identify === undefined && net.mode !== "tailscale";
  const who = installerOf(config);
  const named = def.permissions?.admin || adminLogin(config);
  return {
    address: net.host !== null ? `https://${net.host}` : port ? `http://127.0.0.1:${port}` : null,
    // An app that says who is looking itself has its own names for people: the installer's are not read into them.
    administrator: named ? (def.identify === undefined ? asInstaller(who, named) : named) : linked ? who.id : null,
    installer: who.id,
    provider: def.identify !== undefined ? null : net.mode === "tailscale" ? "Tailscale" : "Sign-in link",
    network: net,
    ports: at,
  };
}

/**
 * Where the app installed in `home` is and who administers it: `installation(def)`. An app asks this
 * wherever it needs its own address or its administrator, in a command or while it builds its definition,
 * and never reads the kit's sections of `config.toml` itself. It answers for the definition it is given: one
 * that leaves out `pagePort`, `env`, `identify` or `permissions.admin` is answered as an app without them.
 *
 * It never refuses, so that an app that asks while it builds its definition can still be stopped and asked how
 * it is used. In a home whose `config.toml` cannot be read it gives out no address and names no administrator
 * (both null), and the rest is as a file that says nothing would have it: no command that needs a setting runs
 * there, so nothing is done on it. `loadConfig(home).problem` says what is wrong in the file.
 */
export function installation(def: Installed, home: string = homeDir(def.name)): Installation {
  const { values, wrong } = parsed(home);
  const at = installationFrom(def, values);
  return wrong === null ? at : { ...at, address: null, administrator: null };
}
