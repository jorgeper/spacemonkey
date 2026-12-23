import { administration } from "./admin.ts";
import { Access, deny, type Permissions, validateBindings } from "./access.ts";
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { type Clock, realClock } from "./clock.ts";
import { RpcError } from "./errors.ts";
import { Hub } from "./hub.ts";
import { appRoot, buildWords, KIT_VERSION, lookVersion, readBuild } from "./build.ts";
import { type Installer, installationFrom, installerOf, type Network, paths, requireConfig, titleOf } from "./home.ts";
import type { Target } from "./client.ts";
import type { Log } from "./log.ts";
import { type Caller, checked, checkTable, type Ctx, type Match, method, type Person, resolve, type Table, type To } from "./methods.ts";
import type { SocketHandlers } from "./sockets.ts";
import { type Migration, openStore } from "./store.ts";
import { Tokens } from "./tokens.ts";

/** Says who a request on the page port comes from, or null when it cannot tell. */
export type Identify = (req: Request) => Person | null | Promise<Person | null>;

/**
 * What an app's `started` may give back: called once when the core stops. With a promise, stopping waits
 * until it is kept before the store is closed and the program ends: for a store of the app's own that must
 * finish what it is writing.
 */
export type Ended = () => void | Promise<void>;

/** What a route of the app's own is given. */
export type RouteCtx = {
  /** Who is asking: null when nobody `identify` knows. */
  caller: Caller | null;
  core: Core;
  /**
   * The answer that is the caller's events as server-sent events, for a page that listens with `EventSource`
   * at an address of the app's own. Each event is `event: <its type>` (when it has one) and `data: <the event
   * as JSON>`; a comment line every 20 seconds keeps the connection open.
   */
  events(): Response;
  /**
   * Takes the request as a WebSocket of the app's own, and gives the answer the route returns. The caller,
   * the app's `gate` and the page's origin have been checked by then; with no caller it is refused (401), as
   * is a request that is not a WebSocket upgrade (400). `ws.caller` is who opened it.
   */
  socket(req: Request, handlers: SocketHandlers): Response;
};

/** The app's own answer to a request on the page port that is not a call, or undefined to leave it to the kit. */
export type Route = (req: Request, ctx: RouteCtx) => Response | undefined | Promise<Response | undefined>;

/**
 * What the command line gives a command of the app's own: where to write (made inert), the calls and the
 * events of the core it was pointed at, and that `target` itself; `input` reads standard input when there is one.
 */
export type CommandIo = {
  out: (s: string) => void;
  err: (s: string) => void;
  input?: () => Promise<string>;
  call: <T>(method: string, params?: object) => Promise<T>;
  events: () => Promise<WebSocket>;
  target: Target;
};

/** Everything an app tells the kit about itself. */
export type AppDef = {
  /** Lower-case, like `photos`: the command, the home folder (`~/.photos`) and the start of its environment variables. */
  name: string;
  /**
   * The name as people read it, like `Photo Box`: what the sign-in page, Settings, Administration and what the
   * commands say call the app. Left out, they call it by `name`.
   */
  title?: string;
  version?: string;
  /** One sentence saying what the app is: the top of `help`, and what agents are told unless `instructions` says more. */
  about?: string;
  /** What an agent is told about the app and its tools, when it is more than `about`. */
  instructions?: string;
  /** The core's port, on 127.0.0.1 only. The page port is the next one unless `pagePort` names it. */
  port: number;
  pagePort?: number;
  methods: Table;
  /**
   * Who may do what, when the app has more to say than its methods' `who`. Left out, the app still has
   * Administration: the administrator is the person who installed it.
   */
  permissions?: Permissions;
  /** The app's own folder, where installing records the build. Left out, it is found from the program that was started. */
  root?: string;
  /** The store's file. Left out, it is `state/<name>.db` in the app's home. */
  store?: string;
  /** Set only when the default store and everything else to restore live in the home's state folder. */
  backup?: "state";
  /** The store's tables, as SQL (or a function given the store) run once each, in order. */
  migrations?: readonly Migration[];
  /**
   * The names of the environment variables that set the ports, when they are not the kit's `<NAME>_PORT`
   * (the core's) and `<NAME>_PAGE_PORT`.
   */
  env?: { port?: string; pagePort?: string };
  /**
   * What is wrong in the app's own sections of `config.toml`, in a few words for the person, or null when
   * nothing is. Asked with the whole file as written, before anything is done with it. When something is
   * wrong the kit refuses as it does for a file it cannot read: only `help`, `version`, `setup`, `stop` and
   * `startup` run, and every other command names the file, says this and changes nothing. Those few still
   * need the definition, so an app that reads its section to build it takes a wrong one for an empty one there.
   * It answers and does not throw: what it throws is a fault in the app, and is shown as one, with its trace.
   */
  configProblem?: (config: Record<string, unknown>) => string | null;
  /** The most a request to the app's own routes may carry, in bytes. Left out, 64 MB. A call is 1 MB at most. */
  maxBody?: number;
  /**
   * Asked first about every request on the page port, before a call, the events or a route: an answer given
   * here is the answer. For what an app never serves at all, or serves at another address. `from.ip` is the
   * address the request came from ("unknown" when it cannot be told): behind a proxy, the proxy's.
   */
  gate?: (req: Request, from: { ip: string }) => Response | undefined | Promise<Response | undefined>;
  /**
   * Called once when the core starts, before it listens: for what takes time and is needed only by the
   * running core, not by each command. `say` writes a line where `serve` writes (nowhere under `open`), for
   * what the running core tells whoever watches it. What it returns is called when the core stops, and
   * waited for when it answers with a promise (see `Ended`).
   */
  started?: (core: Core, say: (line: string) => void) => void | Ended | Promise<void | Ended>;
  /** The folder with the page's `index.html`. Left out, the app has no page. */
  web?: string;
  /**
   * Who a request on the page port comes from. Left out, the kit's sign-in for the network the app is set up
   * on (`[network] mode` in config.toml): Tailscale's word on a tailnet, else a sign-in link from the command line.
   */
  identify?: Identify;
  /**
   * The sentence a caller is told when they may not call a method (or it does not exist, for anyone but the
   * owner). Left out, "You may not do that."
   */
  refused?: (caller: Caller, method: string) => string;
  /** Headers added to every answer on the page port, refusals and the events socket included: a policy for what the page may load. */
  headers?: Record<string, string>;
  /** Requests on the page port that are not calls: an upload, a download, a webhook. */
  routes?: Route;
  /**
   * Which requests `routes` also answers for someone who is not signed in: a page anyone may open, a webhook.
   * Left out, none: where the kit signs people in (the app gives no `identify`), `routes` is asked only about
   * requests from someone, and the kit answers the rest itself, with how to sign in for a browser that asked for
   * a page.
   */
  anyone?: (req: Request) => boolean;
  /**
   * Whose events a caller's connections hear, as a person's id (what `emit(event, { person })` names). Left
   * out, a person hears their own and the owner none: for an app whose owner is also one of its people.
   */
  personOf?: (caller: Caller) => string | null;
  /**
   * The first event each new connection gets, before any other: what the page needs to draw at once. Throwing
   * refuses the connection (a sign-in that ended since the request came in, say).
   */
  hello?: (caller: Caller) => object | null | undefined;
  /**
   * Commands that are not methods, by their words (`chat`, or `group delete`): a terminal chat, an import, one
   * that asks before it acts. They come before the methods, and before the kit's `setup`, `mcp` and `version`.
   */
  commands?: Record<string, { about: string; run(args: string[], io: CommandIo): Promise<number> | number }>;
};

const APP_NAME = /^[a-z][a-z0-9-]{0,31}$/;
/** Names the kit's own commands and methods use. */
const RESERVED = ["me", "about", "token.create", "token.list", "token.revoke"];

/** Throws when an app's description cannot be run. */
export function checkDef(def: AppDef): void {
  if (!APP_NAME.test(def.name)) throw new Error(`The app name "${def.name}" must be lower-case letters, digits and -, starting with a letter.`);
  // One line of text: it goes into sentences, and into what starts the app at sign-in.
  if (def.title !== undefined && (def.title.trim() === "" || /\p{Cc}/u.test(def.title))) throw new Error(`The title of "${def.name}" must be one line of text.`);
  if(Object.keys(def.methods).some(x=>x.startsWith("admin."))) throw Error("Reserved admin method");
  checkTable(def.methods);
  validateBindings(def.permissions?.actions??[],def.methods);
  for (const name of RESERVED) if (Object.hasOwn(def.methods, name)) throw new Error(`The method name "${name}" is the kit's own.`);
}

/** What a call leaves to do once it has returned, in order: an event to send, or connections to end. */
type Pending = { event: object; to?: To } | { end: Match };

/** The methods every app has. An app's own `status` takes the place of the kit's. */
function builtins(core: Core, tokens: Tokens): Table {
  const name = z.object({ name: z.string().describe("The token's name, like laptop.") });
  return {
    me: method({
      about: "Who you are to this app.",
      who: ["*"],
      run: ({ caller }) => {
        if (caller.kind !== "person") return caller;
        const { data: _, ...person } = caller.person;
        // The administrator is also told where Administration is: a page draws its link from that, wherever it is.
        return { kind: "person", ...person, ...(core.access.admin(caller) ? { administrator: true, administration: `${core.access.prefix}/admin` } : {}) };
      },
      show: (r) => (r.kind === "person" ? `${r.name ?? r.id} (${r.role})` : r.kind === "agent" ? `the agent ${r.name}` : "the owner"),
    }),
    about: method({
      about: "The app's version, the versions of what it is built on, and the build it runs.",
      who: ["*"],
      run: () => core.about(),
      // A core that runs an older kit answers with no title.
      show: (r) => [`${titleOf(r)} ${r.version ?? ""}`.trim(), `Space Monkey ${r.kit}`, ...(r.look === null ? [] : [`Tofu ${r.look}`]), buildWords(r.build)].join("\n"),
    }),
    status: method({
      about: "Whether the core is running, its version, since when, and the core's address on this computer.",
      who: ["agent"],
      run: () => ({ name: core.def.name, title: titleOf(core.def), version: core.def.version ?? null, started: core.started, core: core.coreAddress }),
      show: (r) => `${titleOf(r)}${r.version === null ? "" : ` ${r.version}`} is running, since ${new Date(r.started).toISOString()}.${r.core === null ? "" : `\nCore: ${r.core}`}`,
    }),
    "token.create": method({
      about: "Make an access token for an agent. It is shown once.",
      changes: true,
      input: name,
      run: (_, input) => tokens.create(input.name),
      show: (r) => r.token,
    }),
    "token.list": method({
      about: "The access tokens: name, when made and when last used. Never a token.",
      run: () => tokens.list(),
      show: (rows) => (rows.length === 0 ? "There are no tokens." : rows.map((r: { name: string }) => r.name).join("\n")),
    }),
    "token.revoke": method({
      about: "End an access token.",
      changes: true,
      input: name,
      run: (_, input) => tokens.revoke(input.name),
      show: (r) => `The token ${r.name} no longer works.`,
    }),
  };
}

/** An app's whole table, the kit's methods with its own, to read (names, inputs, who): nothing in it can be run. */
export const describe = (def: AppDef): Table => ({ ...builtins(null as never, null as never), ...administration(), ...def.methods });

/**
 * The app itself, with no network: its store, its methods and its listeners. The fronts (fronts.ts) and the
 * tests call it; it never trusts what a request says about who is asking.
 */
export class Core {
  readonly table: Table;
  readonly access: Access;
  /** How the page is reached, as config.toml says. */
  readonly network: Network;
  /** The page's address as people open it (see `installation`), or null when there is none to give out. */
  readonly address: string | null;
  /**
   * The core's own address, on this computer only (`http://127.0.0.1:<the core's port>`): where a program
   * that holds a token sends its calls. Null when the core has no port: one opened without listening.
   */
  get coreAddress(): string | null {
    return this.corePort ? `http://127.0.0.1:${this.corePort}` : null;
  }
  /** Said by whoever listens for the core, once it does: the port taken, when any free one was asked for. */
  listensOn(port: number): void {
    this.corePort = port;
  }
  /** The administrator's login, or "" when there is none yet. */
  readonly administrator: string;
  /** The person who installed the app: their one id, and the names that mean them. */
  readonly installer: Installer;
  allowed(caller:Caller,action:string,id:string) {
    return this.access.check(caller,action,id).allowed;
  }
  /** What the app is and runs on, for Settings and Administration. */
  about() {
    const root = this.def.root ?? appRoot();
    // How people come in: the app's own way, Tailscale's word, or the kit's link, which is the one a page can sign out of.
    const signIn = this.def.identify !== undefined ? "app" : this.network.mode === "tailscale" ? "tailscale" : "link";
    return { name: this.def.name, title: titleOf(this.def), version: this.def.version ?? null, kit: KIT_VERSION, look: lookVersion(root), build: readBuild(root), network: this.network.mode, signIn } as const;
  }
  readonly db: Database;
  readonly started: number;
  readonly config: Record<string, unknown>;
  private readonly hub: Hub;
  private readonly tokens: Tokens;
  private readonly held = new Set<() => void>();
  /** The port `coreAddress` is made of; null for none. */
  private corePort: number | null;
  private stopped = false;

  constructor(
    readonly def: AppDef,
    readonly home: string,
    readonly log: Log = () => {},
    private readonly clock: Clock = realClock,
    /** The page's port, when whoever builds the core knows it better than config.toml does; null for none. */
    page?: number | null,
    /** The core's port, in the same way. */
    port?: number | null,
  ) {
    checkDef(def);
    this.hub = new Hub(def.personOf);
    this.config = requireConfig(home, def);
    this.db = openStore(def.store ?? paths(home, def.name).db, def.migrations);
    this.tokens = new Tokens(this.db, clock);
    this.table = { ...builtins(this, this.tokens), ...administration(), ...def.methods };
    // Where the app is and who administers it, by the one rule an app is also given (`installation`).
    const here = installationFrom(def, this.config, page);
    this.network = here.network;
    this.address = here.address;
    this.corePort = port === undefined ? here.ports.core : port;
    this.installer = installerOf(this.config);
    const admin = (this.administrator = here.administrator ?? "");
    if (def.permissions && !admin) throw Error("Configure a trusted administrator");
    const provider = here.provider ?? "The app's own sign-in";
    // Where the kit signs people in, its address is where connected apps are approved, unless the app names
    // another. An app that signs people in itself is reached in a way the kit does not know, and names its own.
    const origin = def.permissions?.origin ?? (def.identify === undefined ? this.address ?? undefined : undefined);
    this.access = new Access(this, def.permissions ? { ...def.permissions, admin, provider: def.permissions.provider ?? provider, origin } : { actions: [], resources: () => [], facts: () => null, admin, provider });
    this.started = clock.now();
  }

  /**
   * Calls `name` as `caller`. Throws an `RpcError`: the caller's own (forbidden, invalid, whatever the method
   * says), or "internal" for anything unexpected, which is logged and never shown. Events the method emitted
   * go out once it has returned.
   */
  async call(caller: Caller, name: string, params: unknown): Promise<unknown> {
    if (this.stopped) throw new RpcError("internal", "The core is stopping.");
    const pending: Pending[] = [];
    let result: unknown;
    try {
      result = await this.run(caller, name, params, pending);
    } catch (e) {
      throw this.failed(caller, name, e);
    }
    this.called(caller, name);
    this.flush(pending);
    return result ?? null;
  }

  /**
   * `call` for a method whose `run` gives its answer at once: the answer, its events already sent, with
   * nothing awaited in between. For an app whose methods are all synchronous, and its tests. A method that
   * gives a promise is a mistake here (logged, and "internal" to the caller).
   */
  callNow(caller: Caller, name: string, params: unknown): unknown {
    if (this.stopped) throw new RpcError("internal", "The core is stopping.");
    const pending: Pending[] = [];
    let result: unknown;
    try {
      result = this.run(caller, name, params, pending);
      if (typeof (result as { then?: unknown } | null)?.then === "function") throw new Error(`${name} is not synchronous; use call.`);
    } catch (e) {
      throw this.failed(caller, name, e);
    }
    this.called(caller, name);
    this.flush(pending);
    return result ?? null;
  }

  /**
   * What the caller is told of a failure: its own `RpcError`, or "internal" for anything else, which is
   * logged with what went wrong. Either way the call's line says it failed.
   */
  private failed(caller: Caller, name: string, e: unknown): RpcError {
    if (e instanceof RpcError) {
      this.called(caller, name, e.code);
      return e;
    }
    this.log("method failed", { method: name, error: e });
    this.called(caller, name, "internal");
    return new RpcError("internal", "Something went wrong; see the core log.");
  }

  /** One log line per call: the method, who called and whether it failed; never its parameters or its answer. */
  private called(caller: Caller, name: string, code?: string): void {
    const who = caller.kind === "person" ? { person: caller.person.id, role: caller.person.role } : caller.kind === "agent" ? { agent: caller.name } : {};
    this.log("call", { method: name, as: caller.kind, ...who, ok: code === undefined, ...(code === undefined ? {} : { code }) });
  }

  /** Sends a call's events and ends its connections, in the order the method asked. */
  private flush(pending: Pending[]): void {
    for (const p of pending) {
      if ("end" in p) this.hub.end(p.end);
      else this.hub.send(p.event, p.to);
    }
  }

  /** Checks and runs one method, its events and ends kept in `pending`; a method it calls shares them. */
  private run(caller: Caller, name: string, params: unknown, pending: Pending[]): unknown {
    const candidate=Object.hasOwn(this.table,name)?this.table[name]:undefined;
    if (candidate && !this.access.visible(caller,candidate)) {
      this.access.audit(caller,name,"-","no eligible resource or grant");
      deny();
    }
    const { method: m, input } = resolve(this.table, caller, name, params, this.def.refused, (c) => this.access.admin(c));
    const ctx: Ctx = {
      caller,
      access:this.access,
      allowed:(action,id)=>this.allowed(caller,action,id),
      db: this.db,
      config: this.config,
      emit: (event, to) => void pending.push({ event, to }),
      end: (match) => void pending.push({ end: match }),
      call: (method, more = {}) => this.run(caller, method, more, pending),
      log: this.log,
      clock: this.clock,
      home: this.home,
    };
    for(const b of m.permissions??[]) {
      const ids=b.targets(ctx,input as never);
      if(!ids.length || !ids.every(id=>ctx.allowed(b.action,id))) deny();
    }
    const result: unknown = m.run(ctx, input as never);
    if (m.output === undefined) return result;
    const isPromise = typeof (result as { then?: unknown } | null)?.then === "function";
    return isPromise ? (result as Promise<unknown>).then((r) => checked(name, m, r)) : checked(name, m, result);
  }

  /** The caller an access token is, or null. */
  agentFor(token: string): Caller | null {
    const name = this.tokens.nameOf(token);
    return name === null ? null : { kind: "agent", name };
  }

  /**
   * Adds a listener for events; agents never listen. Its first event is the app's `hello`, when it has one;
   * a `hello` that throws refuses it. Returns what removes it.
   */
  subscribe(caller: Caller, send: (event: object) => void, ended?: () => void): () => void {
    if (this.stopped || caller.kind === "agent") throw new RpcError("forbidden", "You may not listen.");
    let first: object | null | undefined;
    try {
      first = this.def.hello?.(caller);
    } catch (e) {
      if (!(e instanceof RpcError)) this.log("hello failed", { error: e });
      throw new RpcError("forbidden", "You may not listen.");
    }
    const unsubscribe = this.hub.subscribe(caller, (event)=>{ if(this.def.permissions?.event?.(this,caller,event)??true) send(event); }, ended);
    if (first !== null && first !== undefined) this.hub.sendTo(unsubscribe, first);
    return unsubscribe;
  }

  /** Ends the open connections whose caller `match` picks, now: for what happens outside a method. */
  end(match: Match): void {
    this.hub.end(match);
  }

  /** Tells listeners something from outside a method: a timer, a route. */
  emit(event: object, to?: To): void {
    this.hub.send(event, to);
  }

  /**
   * A connection of the app's own that is to be closed when the core stops, as the events are: `close` is
   * called then. Returns what lets it go, once it has closed by itself.
   */
  hold(close: () => void): () => void {
    if (this.stopped) {
      close();
      return () => {};
    }
    this.held.add(close);
    return () => void this.held.delete(close);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.hub.closeAll();
    for (const close of [...this.held]) {
      this.held.delete(close);
      try {
        close();
      } catch (e) {
        this.log("close failed", { error: e });
      }
    }
    this.db.close();
  }
}
