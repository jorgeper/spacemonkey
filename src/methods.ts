import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Clock } from "./clock.ts";
import { RpcError } from "./errors.ts";
import type { Log } from "./log.ts";

/** A person the page port knows: who an app's `identify` says is asking. `role` is the app's own word for what they are. */
export type Person = {
  id: string;
  role: string;
  name?: string;
  picture?: string;
  /**
   * What the app keeps about how this person came in (the sign-in a session cookie names, say), for its own
   * methods and for `end`. The kit never sends it anywhere: `me` leaves it out.
   */
  data?: unknown;
};

/**
 * Who is calling. The fronts work it out from the token or from `identify`; a request never says who it is.
 * The `owner` holds the owner's token, on the core's port. An `agent` holds an access token, known by its
 * name. A `person` came in through the page port.
 */
export type Caller = { kind: "owner" } | { kind: "agent"; name: string } | { kind: "person"; person: Person; grant?: string };

/**
 * The word in a method's `who` for the app's administrator: the one person who administers the installation.
 * The core says who that is (`core.access.admin`): a "member" whose login is the administrator's. No role is
 * ever this word.
 */
export const ADMINISTRATOR = "administrator";

/** Whether a word can be a person's role: not one of those `who` keeps for callers the core itself makes out. */
export const isRole = (word: string): boolean => !["owner", "agent", "*", ADMINISTRATOR].includes(word);

/** The word a method's `who` is checked against: "owner", "agent", or the person's own role. */
export const roleOf = (caller: Caller): string => (caller.kind === "person" ? caller.person.role : caller.kind);

/** Who an event goes to: everyone listening when left out, else one person's connections (see `personOf` in `AppDef`). */
export type To = { person: string };

/** Picks connections by who opened them: for `end`. */
export type Match = (caller: Caller) => boolean;

/** What a method is given besides its input. */
export type Ctx = {
  caller: Caller;
  access?: import("./access.ts").Access;
  allowed(action:string, resource:string):boolean;
  /** The app's store, with its migrations run. */
  db: Database;
  /** The app's own sections of config.toml, as written. */
  config: Record<string, unknown>;
  /** Tells open connections what changed. Sent only once the method has returned; a method that throws sends nothing. */
  emit(event: object, to?: To): void;
  /**
   * Ends the open connections whose caller `match` picks (a sign-in that ended, a person removed), once the
   * method has returned, in order with its events: an event emitted before `end` still reaches them.
   */
  end(match: Match): void;
  /**
   * Runs another of the app's methods as the same caller, checked as a call of theirs would be, and gives what
   * it returns (a promise only when that method's `run` gives one). What it emits goes out with this call's.
   */
  call(method: string, params?: object): unknown;
  log: Log;
  clock: Clock;
  home: string;
};

type View = {
  resourceUri: string;
  html: () => string | Promise<string>;
  visibility?: ("model" | "app")[];
};

/**
 * One thing the app can do. Declared once, it is a call on `/rpc`, a command on the command line and, when
 * agents may call it, an MCP tool.
 */
export type Method<S extends z.ZodObject = z.ZodObject, O extends z.ZodType = z.ZodType> = {
  /** One sentence saying what it does: the command's help and the tool's description. */
  about: string;
  /**
   * Who may call it besides the owner, who may call everything: "agent", an app's own roles,
   * "administrator" for the person who administers the installation, or "*" for anyone the fronts let in.
   * Left out, only the owner may.
   */
  who?: readonly string[];
  /** The MCP tool's name, when agents may call it and it is not the method's with `_` for `.`. */
  tool?: string;
  /** An MCP Apps view. Hosts can fetch the same HTML before any call; the data comes in the tool result. */
  ui?: View;
  remote?: boolean;
  /** Each binding must resolve at least one trusted target, and every target must pass. */
  permissions?: { action:string; targets(ctx:Ctx,input:z.infer<S>):string[] }[];
  /** Whether it changes anything. Tools are marked read-only without it. */
  changes?: boolean;
  /** What it takes. Left out, it takes nothing. */
  input?: S;
  /**
   * What it gives. Left out, it gives whatever `run` returns and nothing says what that is. With it, the
   * answer is checked as the input is: a field it does not name is left out, and an answer that does not fit
   * is the method's mistake ("internal" to the caller, and logged). It is also what the app's API file says
   * a caller can count on (see `checkApi`).
   */
  output?: O;
  run(ctx: Ctx, input: z.infer<S>): z.input<O> | Promise<z.input<O>>;
  /** How the command line prints the result, given the input it was called with. Left out, text is printed as it is and anything else as JSON. */
  show?(result: any, input: any): string;
};

export type Table = Record<string, Method<any, any>>;

/** Declares one method, so that `run` knows the type of its input and, when `output` is given, of its answer. */
export const method = <S extends z.ZodObject, O extends z.ZodType = z.ZodType>(m: Method<S, O>): Method<S, O> => m;

const NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*$/;
const NOTHING = z.object({});

/**
 * Whether `caller` may call a method with this `who`. `administers` says whether a caller administers the
 * installation, and is asked only for a method with "administrator" in `who`; left out, nobody but the owner
 * does. The word is for them, and is never matched as a role.
 */
export function mayCall(caller: Caller, who: readonly string[] | undefined, administers?: (caller: Caller) => boolean): boolean {
  if (caller.kind === "owner") return true;
  if (who === undefined) return false;
  if (who.includes("*") || (who.includes(ADMINISTRATOR) && administers?.(caller) === true)) return true;
  const role = roleOf(caller);
  return (caller.kind !== "person" || isRole(role)) && who.includes(role);
}

/** The methods agents may call: the ones offered as MCP tools. */
export const agentMethods = (table: Table): [string, Method][] => Object.entries(table).filter(([, m]) => mayCall({ kind: "agent", name: "" }, m.who));

/** A method's input as a JSON Schema object, for a tool's `inputSchema` and the command line's flags. */
export function inputSchema(m: Method): { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[] } {
  const { $schema: _, ...schema } = z.toJSONSchema(m.input ?? NOTHING, { io: "input" }) as Record<string, unknown>;
  return { type: "object", properties: {}, ...schema } as ReturnType<typeof inputSchema>;
}

/** A method's answer as a JSON Schema, when it says what it gives. */
export function outputSchema(m: Method): Record<string, unknown> | undefined {
  if (m.output === undefined) return undefined;
  const { $schema: _, ...schema } = z.toJSONSchema(m.output, { io: "output" }) as Record<string, unknown>;
  return schema;
}

/**
 * A method's answer as it is given to the caller: as it is when the method does not say what it gives, else
 * with only what its `output` names. Throws when the answer does not fit, naming the field and never its value.
 */
export function checked(name: string, m: Method, result: unknown): unknown {
  if (m.output === undefined) return result;
  const parsed = m.output.safeParse(result);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const at = issue === undefined || issue.path.length === 0 ? "" : ` at "${issue.path.join(".")}"`;
  throw new Error(`${name} gave an answer its output does not describe${at}: ${issue?.code ?? "invalid"}`);
}

/** Throws when a table cannot be served: invalid names or ambiguous tools or views. */
export function checkTable(table: Table): void {
  const tools = new Set<string>();
  const views = new Map<string, View["html"]>();
  for (const [name, m] of Object.entries(table)) {
    if (!NAME.test(name)) throw new Error(`The method name "${name}" must be lower-case words joined by dots, like "album.create".`);
    if (m.ui !== undefined) {
      const { resourceUri, html, visibility } = m.ui;
      const uri = URL.parse(resourceUri);
      if (!/^ui:\/\/\S+$/.test(resourceUri) || !uri?.host || uri.username || uri.password || typeof html !== "function")
        throw new Error(`The view for "${name}" needs a ui:// resource URI and an HTML function.`);
      if (visibility !== undefined && (!Array.isArray(visibility) || visibility.some((v) => v !== "model" && v !== "app")))
        throw new Error(`The view for "${name}" has invalid visibility.`);
      if (views.has(resourceUri) && views.get(resourceUri) !== html) throw new Error(`Two views use the same resource URI at "${name}".`);
      views.set(resourceUri, html);
    }
    if (!m.who?.includes("agent") && !m.who?.includes("*")) continue;
    const tool = toolName(name, m);
    if (!TOOL.test(tool)) throw new Error(`The tool name "${tool}" must be letters, digits, _ and -, up to 64.`);
    if (tools.has(tool)) throw new Error(`Two methods are the tool "${tool}".`);
    tools.add(tool);
  }
}

const TOOL = /^[A-Za-z0-9_-]{1,64}$/;

/** The name a method has as an MCP tool. */
export const toolName = (name: string, m: Method): string => m.tool ?? name.replaceAll(".", "_");

/** What is wrong with an input, as one sentence naming the field. */
function problem(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return "The parameters are not what this method takes.";
  const at = issue.path.join(".");
  const said = /[.!?]$/.test(issue.message) ? issue.message : `${issue.message}.`;
  return at === "" ? said : `The field "${at}": ${said}`;
}

/**
 * Checks that `caller` may call `name` and that `params` is what it takes, and gives the method with its
 * input. The permission comes first, so nobody learns what else exists: to anyone but the owner a method
 * that is not there is refused like one they may not call. `administers` is as `mayCall` takes it.
 */
export function resolve(
  table: Table,
  caller: Caller,
  name: string,
  params: unknown,
  refused?: (caller: Caller, method: string) => string,
  administers?: (caller: Caller) => boolean,
): { method: Method; input: unknown } {
  const m = Object.hasOwn(table, name) ? table[name] : undefined;
  if (!mayCall(caller, m?.who, administers)) throw new RpcError("forbidden", refused?.(caller, name) ?? "You may not do that.");
  if (m === undefined) throw new RpcError("not_found", "There is no such method.");
  if (typeof params !== "object" || params === null || Array.isArray(params)) throw new RpcError("invalid", "The parameters must be an object.");
  const parsed = (m.input ?? NOTHING).safeParse(params);
  if (!parsed.success) throw new RpcError("invalid", problem(parsed.error));
  return { method: m, input: parsed.data };
}
