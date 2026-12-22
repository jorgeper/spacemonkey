import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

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
  /** The whole file as written; an app reads its own sections from it. */
  values: Record<string, unknown>;
  /** Why the file could not be read, when it could not: the defaults are used. */
  problem: string | null;
};

/** `config.toml` of a home: `{}` when there is none. */
export function loadConfig(home: string): Config {
  const file = join(home, "config.toml");
  if (!existsSync(file)) return { values: {}, problem: null };
  try {
    return { values: Bun.TOML.parse(readFileSync(file, "utf8")) as Record<string, unknown>, problem: null };
  } catch (e) {
    return { values: {}, problem: `config.toml could not be read: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const tomlValue = (v: string | number | boolean | readonly string[]): string => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v));

/**
 * Writes one setting in config.toml (`[section] key = value`), leaving every other line as the person wrote
 * it; `null` takes the setting out. The file is written only when what would be written can be read back.
 */
export function setConfig(home: string, section: string, key: string, value: string | number | boolean | readonly string[] | null): void {
  const file = join(home, "config.toml");
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = before.split(/\r?\n/);
  const header = lines.findIndex((l) => new RegExp(`^\\s*\\[${section}\\]\\s*(#.*)?$`).test(l));
  const entry = value === null ? null : `${key} = ${tomlValue(value)}`;
  if (header === -1) {
    if (entry === null) return;
    while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
    lines.push(...(lines.length > 0 ? [""] : []), `[${section}]`, entry);
  } else {
    let end = lines.findIndex((l, i) => i > header && /^\s*\[/.test(l));
    if (end === -1) end = lines.length;
    const at = lines.findIndex((l, i) => i > header && i < end && new RegExp(`^\\s*${key}\\s*=`).test(l));
    if (at !== -1) lines.splice(at, 1, ...(entry === null ? [] : [entry]));
    else if (entry !== null) {
      let last = end;
      while (last > header + 1 && lines[last - 1]!.trim() === "") last--;
      lines.splice(last, 0, entry);
    }
  }
  const text = lines.join("\n").replace(/\n*$/, "\n");
  try {
    Bun.TOML.parse(text);
  } catch {
    throw new Error(`config.toml could not be changed: check ${file} by hand first.`);
  }
  if (text !== before) writeFileSync(file, text, { mode: 0o600 });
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
