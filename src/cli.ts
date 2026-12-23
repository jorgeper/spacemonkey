import { existsSync } from "node:fs";
import { call, events, mcpMessage, mcpToken, mcpTokenName, type Target, where } from "./client.ts";
import { type AppDef, checkDef, describe } from "./core.ts";
import { CliError, usageError } from "./errors.ts";
import { browserCommands } from "./browser-sessions.ts";
import { ensureHome, ensureToken, homeDir, loadConfig, network, paths, ports, requireConfig } from "./home.ts";
import { makeLink } from "./signin.ts";
import { inert, safeJson } from "./inert.ts";
import { serveStdio, toolsOf } from "./mcp.ts";
import { inputSchema, type Method, type Table } from "./methods.ts";
import { type Io, runServe } from "./serve.ts";
import { kitTables } from "./access.ts";
import { setStartup, startApp, startupState, stopApp } from "./background.ts";
import { buildWords } from "./build.ts";
import { install, rollback } from "./install.ts";
import { networkCommand } from "./network.ts";
import { realSys, type Sys } from "./system.ts";

const flagKey = (s: string) => s.toLowerCase().replace(/[-_]/g, "");
const asFlag = (key: string) => `--${key.replace(/_/g, "-").replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

type Schema = ReturnType<typeof inputSchema>;

/** One value typed on the command line as what the field takes: a number for a number, true or false for a yes or no, else the text. */
function valueFor(key: string, prop: Record<string, unknown>, text: string): unknown {
  const type = prop.type === "array" ? (prop.items as { type?: unknown } | undefined)?.type : prop.type;
  if (type === "boolean") {
    if (text !== "true" && text !== "false") throw usageError(`<${key}> is true or false.`);
    return text === "true";
  }
  if (type !== "number" && type !== "integer") return text;
  const n = Number(text);
  if (text.trim() === "" || !Number.isFinite(n)) throw usageError(`${asFlag(key)} takes a number.`);
  return n;
}

/**
 * A command's arguments as the method's input. Each field is a flag (`--title Trips`, `--title=Trips`); a
 * field that is true or false takes no value (`--all`, `--no-all`), and as a word is `true` or `false`; a list
 * is its flag given more than once.
 * Words without a flag fill the required fields in the order the method declares them, a list that is the last
 * of them taking every word left. `--params` gives the whole input at once, as a JSON object. After `--`
 * every word is a word, dashes and all. What a value must be is checked by the core, not here. A text field
 * given as `-` is read from standard input by `run`.
 */
export function parseArgs(schema: Schema, args: readonly string[]): Record<string, unknown> {
  const props = schema.properties;
  const keys = Object.keys(props);
  const out: Record<string, unknown> = {};
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      words.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      words.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const next = (): string => {
      if (eq !== -1) return arg.slice(eq + 1);
      const v = args[++i];
      if (v === undefined) throw usageError(`--${flag} needs a value.`);
      return v;
    };
    if (flag === "params") {
      let given: unknown;
      try {
        given = JSON.parse(next());
      } catch {
        throw usageError("--params takes a JSON object.");
      }
      if (typeof given !== "object" || given === null || Array.isArray(given)) throw usageError("--params takes a JSON object.");
      Object.assign(out, given);
      continue;
    }
    const no = flag.startsWith("no-") ? keys.find((k) => flagKey(k) === flagKey(flag.slice(3)) && props[k]!.type === "boolean") : undefined;
    if (no !== undefined) {
      out[no] = false;
      continue;
    }
    const key = keys.find((k) => flagKey(k) === flagKey(flag));
    if (key === undefined) throw usageError(`There is no --${flag} here.`);
    const prop = props[key]!;
    if (prop.type === "boolean") out[key] = eq === -1 ? true : arg.slice(eq + 1) !== "false";
    else if (prop.type === "array") out[key] = [...((out[key] as unknown[] | undefined) ?? []), valueFor(key, prop, next())];
    else out[key] = valueFor(key, prop, next());
  }
  const open = (schema.required ?? []).filter((k) => out[k] === undefined);
  const last = open.at(-1);
  const rest = last !== undefined && props[last]!.type === "array";
  if (words.length > open.length && !rest) throw usageError(`"${words[open.length]}" is one word too many.`);
  words.forEach((word, i) => {
    const key = open[Math.min(i, open.length - 1)]!;
    const value = valueFor(key, props[key]!, word);
    out[key] = props[key]!.type === "array" ? [...((out[key] as unknown[] | undefined) ?? []), value] : value;
  });
  // A list that is the last required field and got no word is an empty one.
  if (rest && out[last] === undefined) out[last] = [];
  return out;
}

/** A method as it is typed: its name with spaces, then its required fields and its flags. */
function usage(name: string, m: Method): string {
  const schema = inputSchema(m);
  const required = schema.required ?? [];
  const optional = Object.keys(schema.properties).filter((k) => !required.includes(k));
  return [name.replaceAll(".", " "), ...required.map((k) => `<${k}>`), ...optional.map((k) => `[${asFlag(k)}]`)].join(" ");
}

/** The kit's own commands. An app's command of the same name takes the place of any of them. */
const OWN: [string, string][] = [
  ["setup", "Make this app's folder and the owner's token."],
  ["install", "Install it on this computer and start it: this worktree or `main` from the folder its code is in, or `release [<version>]`. `--plan` only says what would happen."],
  ["rollback", "Go back to the build before the last install, with the data saved then. `--keep-data` leaves the data as it is."],
  ["start", "Start the installed app in the background. Also `stop` and `restart`."],
  ["startup", "Whether it starts when you sign in to this computer; `startup on` and `startup off` change it."],
  ["network", "How the page is reached: `network local`, `network tailscale` or `network dev-tunnel` sets it up; alone, it says how it is. `network tailscale --from <folder>` goes on as a device the app already has, kept in that folder."],
  ["serve", "Run the core here, until stopped. `--as <login>` takes every visitor of the page to be that person, to try it on one computer."],
  ["mcp", "Serve the tools as an MCP server over stdio, for an agent. Its access token is in the variable it names, or under that name in the `.env` in the app's folder."],
  ["help", "This list, or `help <command>` for one command. `--json` after any command prints its result as JSON."],
  ["version", "The version."],
];

function help(def: AppDef, table: Table): string {
  const rows: [string, string][] = [
    ...OWN.filter(([name]) => !Object.hasOwn(def.commands ?? {}, name)),
    ...Object.entries(def.commands ?? {}).map(([name, c]): [string, string] => [name, c.about]),
    ...Object.entries(table).map(([name, m]): [string, string] => [usage(name, m), m.about]),
  ];
  const width = Math.min(40, Math.max(...rows.map(([left]) => left.length)));
  return [...(def.about === undefined ? [] : [def.about, ""]), ...rows.map(([left, about]) => `  ${def.name} ${left.padEnd(width)}  ${about}`)].join("\n");
}

function helpFor(def: AppDef, name: string, m: Method): string {
  const schema = inputSchema(m);
  const fields = Object.entries(schema.properties).map(([key, prop]) => {
    const about = typeof prop.description === "string" ? prop.description : "";
    return `  ${asFlag(key).padEnd(20)}  ${about}${(schema.required ?? []).includes(key) ? "" : " (optional)"}`;
  });
  return [`${def.name} ${usage(name, m)}`, "", m.about, ...(fields.length > 0 ? ["", ...fields] : [])].join("\n");
}

/** The method the first words of `args` name, the longest name first, and the words after it. */
function methodOf(table: Table, args: readonly string[]): { name: string; rest: string[] } | null {
  for (let n = Math.min(args.length, 4); n > 0; n--) {
    if (args.slice(0, n).some((a) => a.startsWith("-"))) continue;
    const name = args.slice(0, n).join(".");
    if (Object.hasOwn(table, name)) return { name, rest: args.slice(n) };
  }
  return null;
}

const show = (m: Method, result: unknown, input: unknown): string => {
  if (m.show !== undefined) return m.show(result, input);
  return typeof result === "string" ? result : JSON.stringify(result, null, 2);
};

type Commands = NonNullable<AppDef["commands"]>;

/**
 * The commands of the kit's own sign-in, for an app that leaves `identify` to it: a link that signs a browser
 * in, the browsers signed in, and signing one out. On a tailnet Tailscale says who is looking, and there is
 * only the sentence that says so. In a home whose `config.toml` cannot be read this only names them for
 * `help`: `run` has refused before any of them is run.
 */
function signInCommands(def: AppDef, home: string): Commands {
  if (def.identify !== undefined) return {};
  const config = loadConfig(home).values;
  const net = network(config);
  const page = ports(def.name, config, def).page;
  if (net.mode === "tailscale") {
    return {
      "web link": {
        about: "How to sign in.",
        run(_, io) {
          io.out(`${def.name} is on your tailnet${net.host === null ? "" : ` at https://${net.host}`}: Tailscale says who is looking, and no link is needed.`);
          return 0;
        },
      },
    };
  }
  return {
    ...browserCommands(home, def.name, page),
    "web link": {
      about: "Print a link that signs one browser in. It works once, for five minutes. `--local` is for this computer when the app is also behind a tunnel.",
      run(args, io) {
        if (args.length > 1 || (args.length === 1 && args[0] !== "--local")) throw new CliError(`Use ${def.name} web link [--local].`);
        if (!existsSync(paths(home, def.name).env)) throw new CliError(`${def.name} is not set up here. Run \`${def.name} setup\`.`);
        const remote = net.mode === "dev-tunnel" && net.host !== null && args.length === 0;
        io.out(`Open this link within five minutes, in the browser to sign in:\n${makeLink(home, remote ? `https://${net.host}` : `http://127.0.0.1:${page}`)}`);
        return 0;
      },
    },
  };
}

/**
 * The commands that need no setting, by their first word, the app's own of that name included: asking how the
 * app is used, setting its home up, stopping it and whether it starts at sign-in. They are the way out of a
 * home whose `config.toml` cannot be read, where every other command refuses. `_facts` is asked of code
 * before it is installed.
 */
const NO_SETTINGS = new Set(["help", "--help", "-h", "version", "--version", "setup", "stop", "startup", "_facts"]);

/** The command the first words of `args` name, the one of most words first, and the words after it. */
function commandOf(commands: Commands, args: readonly string[]): { name: string; rest: string[] } | null {
  for (let n = Math.min(args.length, 4); n > 0; n--) {
    const name = args.slice(0, n).join(" ");
    if (Object.hasOwn(commands, name)) return { name, rest: args.slice(n) };
  }
  return null;
}

/**
 * The app's command line: what `args` asks for, done, with the exit code. Every method is a command (its
 * name with spaces for dots), run by the core that is running; `serve`, `setup`, `mcp`, `help` and `version`
 * are the kit's own, and the app's `commands` (each named by one word or a few) come before its methods and
 * before the kit's own: an app may have its own `help`, and `spacemonkey check` says when one takes the place of a
 * command that sets up, installs or runs the app. `--json` among a method's words prints its result as JSON.
 * Everything printed is made inert first (see `inert`): what is stored is never a terminal's instruction.
 * In a home whose `config.toml` cannot be read, only the commands that need no setting run (`NO_SETTINGS`).
 */
export async function run(def: AppDef, args: readonly string[], given: Io, target: Target = {}, system?: Sys): Promise<number> {
  checkDef(def);
  const table = describe(def);
  const home = target.home ?? homeDir(def.name);
  const io: Io = { ...given, out: (s) => given.out(inert(s)), err: (s) => given.err(inert(s)) };
  try {
    // The one place a file that cannot be read is refused for the command line: before the app's own commands
    // and the kit's, so that none stops, moves or asks anything on settings that would be a guess.
    if (args[0] !== undefined && !NO_SETTINGS.has(args[0])) requireConfig(home);
    const commands: Commands = { ...signInCommands(def, home), ...def.commands };
    const own = commandOf(commands, args);
    if (own !== null) {
      const at = { ...target, home };
      return await commands[own.name]!.run(own.rest, { ...io, call: (method, params) => call(def, method, params, at), events: () => events(def, at), target: at });
    }
    const [first, ...rest] = args;
    if (first === undefined || first === "help" || first === "--help" || first === "-h") {
      const named = methodOf(table, rest);
      io.out(named === null ? help({ ...def, commands }, table) : helpFor(def, named.name, table[named.name]!));
      return 0;
    }
    if (first === "version" || first === "--version") {
      io.out(def.version ?? "0");
      return 0;
    }
    if (first === "setup") {
      ensureHome(home);
      ensureToken(home, def.name);
      io.out(`${def.name} is set up in ${home}. Settings go in ${paths(home, def.name).config}. Start it with \`${def.name} serve\`.`);
      return 0;
    }
    if (first === "_facts") {
      // What installing asks of code it is about to install, before any of it runs.
      io.out(JSON.stringify({ name: def.name, version: def.version ?? null, migrations: def.migrations?.length ?? 0, tables: kitTables(), store: def.store ?? null }));
      return 0;
    }
    if (first === "install" || first === "rollback" || first === "start" || first === "stop" || first === "restart" || first === "startup" || first === "network") {
      const sys = system ?? realSys(home, def.name);
      if (first === "network") return await networkCommand(def, home, rest, io, sys);
      if (first === "install") return await install(def, home, rest, io, sys);
      if (first === "rollback") return await rollback(def, home, rest, io, sys);
      if (first === "startup") {
        if (rest.length > 1 || (rest.length === 1 && rest[0] !== "on" && rest[0] !== "off")) throw usageError(`Use it as: ${def.name} startup [on | off]`);
        if (rest.length === 1) setStartup(def, home, sys, rest[0] === "on");
        io.out(startupState(def, home, sys) ? `${def.name} starts when you sign in to this computer.` : `${def.name} does not start when you sign in.`);
        return 0;
      }
      if (rest.length > 0) throw usageError(`Use it as: ${def.name} ${first}`);
      const stopped = first === "start" ? false : await stopApp(def, home, sys);
      if (first === "stop") {
        io.out(stopped ? `${def.name} is stopped.` : `${def.name} is not running.`);
        return 0;
      }
      const about = await startApp(def, home, sys);
      io.out(`${def.name} is running: ${buildWords(about.build)}.`);
      return 0;
    }
    if (first === "serve") {
      const as = rest[0] === "--as" ? rest[1] : rest[0]?.startsWith("--as=") ? rest[0].slice(5) : undefined;
      if (rest.length > 0 && !as) throw usageError(`Use it as: ${def.name} serve [--as <login>]`);
      return await runServe(def, home, io, { as, sys: system ?? realSys(home, def.name) });
    }
    if (first === "mcp") {
      const token = mcpToken(home, def.name);
      if (token === null) {
        throw new CliError(`Give the access token in ${mcpTokenName(def.name)}: in the environment, or in ${paths(home, def.name).env}. Make one with \`${def.name} token create <name>\`.`, "token");
      }
      const at = { ...target, home, token };
      where(def, at);
      const tools = toolsOf(table);
      const write = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);
      if (tools.some((t) => t.ui)) {
        await serveStdio(process.stdin, write, { forward: (line) => mcpMessage(def, line, at) });
        return 0;
      }
      await serveStdio(process.stdin, write, {
        name: def.name,
        version: def.version,
        instructions: def.instructions ?? def.about,
        tools,
        call: (method, params) =>
          call(def, method, params, at).then(
            (result) => ({ ok: true as const, result }),
            (e) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }),
          ),
      });
      return 0;
    }
    const named = methodOf(table, args);
    if (named === null) throw usageError(`There is no command "${first}". See \`${def.name} help\`.`);
    const m = table[named.name]!;
    if (named.rest.includes("--help")) {
      io.out(helpFor(def, named.name, m));
      return 0;
    }
    const schema = inputSchema(m);
    const cut = named.rest.indexOf("--");
    const flags = cut === -1 ? named.rest : named.rest.slice(0, cut);
    const asJson = flags.includes("--json");
    const input = parseArgs(schema, asJson ? named.rest.filter((w, i) => w !== "--json" || (cut !== -1 && i > cut)) : named.rest);
    // `-` for a text field is what is piped in: `photos note add - < list.txt`.
    const piped = Object.keys(input).filter((k) => input[k] === "-" && schema.properties[k]?.type === "string");
    if (piped.length > 1) throw usageError("Only one field can be read from standard input.");
    if (piped.length === 1) {
      if (io.input === undefined) throw usageError("There is no standard input to read here.");
      input[piped[0]!] = await io.input();
    }
    const result = await call(def, named.name, input, { ...target, home });
    io.out(asJson ? safeJson(result) : show(m, result, input));
    return 0;
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    io.err(e.message);
    return e.exit;
  }
}

/** The whole program: an app's `main.ts` ends with `await app({ … })`. */
export async function app(def: AppDef): Promise<never> {
  const code = await run(def, process.argv.slice(2), { out: (s) => console.log(s), err: (s) => console.error(s), input: () => Bun.stdin.text() });
  process.exit(code);
}
