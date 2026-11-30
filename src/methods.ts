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
export type Caller = { kind: "owner" } | { kind: "agent"; name: string } | { kind: "person"; person: Person };

/** The word a method's `who` is checked against: "owner", "agent", or the person's own role. */
export const roleOf = (caller: Caller): string => (caller.kind === "person" ? caller.person.role : caller.kind);

/** Who an event goes to: everyone listening when left out, else one person's connections (see `personOf` in `AppDef`). */
export type To = { person: string };

/** Picks connections by who opened them: for `end`. */
export type Match = (caller: Caller) => boolean;

/** What a method is given besides its input. */
export type Ctx = {
  caller: Caller;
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

/**
 * One thing the app can do. Declared once, it is a call on `/rpc`, a command on the command line and, when
 * agents may call it, an MCP tool.
 */
export type Method<S extends z.ZodObject = z.ZodObject> = {
  /** One sentence saying what it does: the command's help and the tool's description. */
  about: string;
  /**
   * The roles that may call it besides the owner, who may call everything: "agent", an app's own roles, or
   * "*" for anyone the fronts let in. Left out, only the owner may.
   */
  who?: readonly string[];
  /** The MCP tool's name, when agents may call it and it is not the method's with `_` for `.`. */
  tool?: string;
  /** Whether it changes anything. Tools are marked read-only without it. */
  changes?: boolean;
  /** What it takes. Left out, it takes nothing. */
  input?: S;
  run(ctx: Ctx, input: z.infer<S>): unknown;
  /** How the command line prints the result, given the input it was called with. Left out, text is printed as it is and anything else as JSON. */
  show?(result: any, input: any): string;
};

export type Table = Record<string, Method<any>>;

/** Declares one method, so that `run` knows the type of its input. */
export const method = <S extends z.ZodObject>(m: Method<S>): Method<S> => m;

const NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*$/;
const NOTHING = z.object({});

/** Whether `caller` may call a method with this `who`. */
export function mayCall(caller: Caller, who: readonly string[] | undefined): boolean {
  if (caller.kind === "owner") return true;
  return who !== undefined && (who.includes("*") || who.includes(roleOf(caller)));
}

/** The methods agents may call: the ones offered as MCP tools. */
export const agentMethods = (table: Table): [string, Method][] => Object.entries(table).filter(([, m]) => mayCall({ kind: "agent", name: "" }, m.who));

/** A method's input as a JSON Schema object, for a tool's `inputSchema` and the command line's flags. */
export function inputSchema(m: Method): { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[] } {
  const { $schema: _, ...schema } = z.toJSONSchema(m.input ?? NOTHING, { io: "input" }) as Record<string, unknown>;
  return { type: "object", properties: {}, ...schema } as ReturnType<typeof inputSchema>;
}

/** Throws when a table cannot be served: a name that is not lower-case words joined by dots. */
export function checkTable(table: Table): void {
  const tools = new Set<string>();
  for (const [name, m] of Object.entries(table)) {
    if (!NAME.test(name)) throw new Error(`The method name "${name}" must be lower-case words joined by dots, like "album.create".`);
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
 * that is not there is refused like one they may not call.
 */
export function resolve(
  table: Table,
  caller: Caller,
  name: string,
  params: unknown,
  refused?: (caller: Caller, method: string) => string,
): { method: Method; input: unknown } {
  const m = Object.hasOwn(table, name) ? table[name] : undefined;
  if (!mayCall(caller, m?.who)) throw new RpcError("forbidden", refused?.(caller, name) ?? "You may not do that.");
  if (m === undefined) throw new RpcError("not_found", "There is no such method.");
  if (typeof params !== "object" || params === null || Array.isArray(params)) throw new RpcError("invalid", "The parameters must be an object.");
  const parsed = (m.input ?? NOTHING).safeParse(params);
  if (!parsed.success) throw new RpcError("invalid", problem(parsed.error));
  return { method: m, input: parsed.data };
}
