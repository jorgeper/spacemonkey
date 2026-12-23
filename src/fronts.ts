import { delegated } from "./oauth.ts";
import { adminPage } from "./admin-page.ts";
import { browserRequests } from "./browser-sessions.ts";
// The core's two HTTP fronts, both on 127.0.0.1. The core port is for programs on this machine that hold a
// token: the owner's command line, and agents. The page port is for people, through whatever is published
// in front of it; it never takes a token for the owner, so nothing the owner alone may do can be done from it.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Core, Identify } from "./core.ts";
import { noOnePage, type SignIn } from "./signin.ts";
import { RpcError } from "./errors.ts";
import type { Log } from "./log.ts";
import { reply as mcpReply, type Server as McpServer, toolsOf } from "./mcp.ts";
import { ADMINISTRATOR, type Caller } from "./methods.ts";
import type { Page } from "./page.ts";
import { type RouteSocketData, routeSocket, type SocketHandlers } from "./sockets.ts";

/** The most a call's body may be. An app's own routes read their bodies themselves, up to `BODY_ROOM` or the app's `maxBody`. */
export const MAX_BODY = 1024 * 1024;
export const BODY_ROOM = 64 * MAX_BODY;

/** Fixed sentences: a refusal says nothing about what was wrong beyond its status. */
const SAID = {
  badCall: "The request body must be JSON with a method and params.",
  forbidden: "This request is refused.",
  nothing: "There is nothing here.",
  tooBig: "The request body is over 1 MB.",
  notUpgraded: "Expected a WebSocket upgrade.",
  internal: "Something went wrong; see the core log.",
  token: "A valid token is needed.",
  signedOut: "You are not signed in.",
} as const;

const refuse = (status: number, sentence: string): Response =>
  new Response(sentence, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The body as text, or null when it is over `MAX_BODY` bytes: refused by its length, or as soon as more is read. */
async function readBody(req: Request): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const bearerOf = (req: Request): string | null => /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;

/**
 * `POST /rpc` for `caller`, its `body` already read: 413 or 400 for the body, else `{ ok: true, result }` or
 * `{ ok: false, error: { code, message } }`, both HTTP 200.
 */
async function rpcReply(core: Core, caller: Caller, body: string | null): Promise<Response> {
  if (body === null) return refuse(413, SAID.tooBig);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = null;
  }
  if (!isObject(parsed) || typeof parsed.method !== "string" || parsed.method === "") return refuse(400, SAID.badCall);
  if (parsed.params !== undefined && !isObject(parsed.params)) return refuse(400, SAID.badCall);
  try {
    return json({ ok: true, result: await core.call(caller, parsed.method, parsed.params ?? {}) });
  } catch (e) {
    const err = e instanceof RpcError ? e : new RpcError("internal", SAID.internal);
    return json({ ok: false, error: { code: err.code, message: err.message } });
  }
}

type EventsData = { kind: "events"; caller: Caller; unsubscribe: (() => void) | null; active?: () => boolean };
/** A socket on either port: the core's events, or one of the app's own routes. */
type SocketData = (EventsData | RouteSocketData) & {
  check?: ReturnType<typeof setInterval>;
};

/** Subscribes an open events socket to the core's events, one JSON text frame each. */
function listen(core: Core, ws: Bun.ServerWebSocket<EventsData>): void {
  try {
    ws.data.unsubscribe = core.subscribe(
      ws.data.caller,
      (event) => {
        if (ws.data.active && !ws.data.active()) return ws.close(1008, "signed out");
        // 0: the connection is gone. Throwing drops this subscription only.
        if (ws.send(JSON.stringify(event)) === 0) throw new Error("send failed");
      },
      () => ws.close(1001, "closed"),
    );
  } catch (e) {
    // Refused (a `hello` that says no) is 1008; a core that cannot take it now, 1011.
    if (e instanceof RpcError && e.code === "forbidden") ws.close(1008, "refused");
    else ws.close(1011, "unavailable");
  }
}

const isEvents = (ws: Bun.ServerWebSocket<SocketData>): ws is Bun.ServerWebSocket<EventsData> => ws.data.kind === "events";

/** `maxPayloadLength` is the most any socket's message may be; a route's socket may take less. */
const websocket = (core: Core, maxPayloadLength?: number): Bun.WebSocketHandler<SocketData> => ({
  maxPayloadLength,
  open(ws) {
    const active = ws.data.active;
    if (active) {
      if (!active()) return ws.close(1008, "signed out");
      ws.data.check = setInterval(() => {
        if (!active()) ws.close(1008, "signed out");
      }, 5000);
      ws.data.check.unref();
    }
    if (isEvents(ws)) listen(core, ws);
    else routeSocket.open(core, ws as Bun.ServerWebSocket<RouteSocketData>);
  },
  message(ws, message) {
    if (ws.data.active && !ws.data.active()) return ws.close(1008, "signed out");
    // An events client only listens.
    if (!isEvents(ws)) routeSocket.message(core, ws as Bun.ServerWebSocket<RouteSocketData>, message);
  },
  close(ws, code, reason) {
    clearInterval(ws.data.check);
    if (!isEvents(ws)) return routeSocket.close(core, ws as Bun.ServerWebSocket<RouteSocketData>, code, reason);
    ws.data.unsubscribe?.();
    ws.data.unsubscribe = null;
  },
});

export type Front = { port: number; stop(): void };

/** The part of a running server a request's answer may need: lifting the time a quiet connection is given. */
type Srv = { timeout(req: Request, seconds: number): void; requestIP?(req: Request): { address: string } | null };

const BEAT_MS = 20_000;

/**
 * `caller`'s events as server-sent events: `event: <type>` when the event has one made of plain letters, and
 * `data: <the event as JSON>`. It ends when the reader goes away or the core stops.
 */
function eventStream(core: Core, caller: Caller, active?: () => boolean): Response {
  const encoder = new TextEncoder();
  let end = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      let beat: ReturnType<typeof setInterval> | undefined;
      let unsubscribe = () => {};
      let ended = false;
      end = () => {
        if (ended) return;
        ended = true;
        clearInterval(beat);
        unsubscribe();
        try {
          c.close();
        } catch {
          // closed by the reader already
        }
      };
      // A browser that loses the stream asks again after this long.
      c.enqueue(encoder.encode("retry: 2000\n\n"));
      try {
        unsubscribe = core.subscribe(
          caller,
          (event) => {
            if (active && !active()) return end();
            const type = (event as { type?: unknown }).type;
            const named = typeof type === "string" && /^[A-Za-z0-9_.-]+$/.test(type) ? `event: ${type}\n` : "";
            c.enqueue(encoder.encode(`${named}data: ${JSON.stringify(event)}\n\n`));
          },
          () => end(),
        );
      } catch {
        end();
        return;
      }
      beat = setInterval(() => {
        try {
          if (active && !active()) return end();
          c.enqueue(encoder.encode(": beat\n\n"));
        } catch {
          end();
        }
      }, BEAT_MS);
      beat.unref?.();
    },
    cancel() {
      end();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();

/**
 * Whether a request carries a header a front door adds (`Forwarded`, `Via`, `X-Forwarded-*`, `Tailscale-*`).
 * Nothing is ever published in front of the core port, so such a request came through one by mistake. Only
 * the names are looked at, never a value.
 */
function forwarded(req: Request): boolean {
  for (const name of req.headers.keys()) {
    if (name === "forwarded" || name === "via" || name.startsWith("x-forwarded-") || name.startsWith("tailscale-")) return true;
  }
  return false;
}

/**
 * The core port. `POST /rpc` takes `{ method, params }`; `GET /events` upgrades to a WebSocket that gets each
 * event as one JSON text frame (the owner only); `POST /mcp` is the app's MCP server, a JSON-RPC message in
 * and its answer out. All need `Authorization: Bearer <token>`: the owner's, or an agent's access token.
 * Never logs a token, a body or an event.
 */
export function serveCore(core: Core, ownerToken: string, port: number, log: Log = () => {}): Front {
  const want = sha256(ownerToken);
  /** Compared as SHA-256 hashes, so the time taken says nothing about how much of the token matched. */
  const callerOf = (req: Request): Caller | null => {
    const given = bearerOf(req);
    if (given === null) return null;
    return timingSafeEqual(sha256(given), want) ? { kind: "owner" } : core.agentFor(given);
  };

  const route = async (req: Request, srv: Bun.Server<SocketData>): Promise<Response | undefined> => {
    // Checked before the token, so a refusal does not tell whether the token was right.
    if (forwarded(req)) return refuse(403, SAID.forbidden);
    const path = new URL(req.url).pathname;
    const what = `${req.method} ${path}`;
    if (what !== "POST /rpc" && what !== "GET /events" && what !== "POST /mcp") return refuse(404, SAID.nothing);
    if (what === "GET /events") {
      const caller = callerOf(req);
      if (caller?.kind !== "owner") return refuse(401, SAID.token);
      return srv.upgrade(req, { data: { kind: "events", caller, unsubscribe: null }, headers: UPGRADE_HEADERS }) ? undefined : refuse(400, SAID.notUpgraded);
    }
    // The body first: from the token's check to the call nothing waits, so a revoked token runs nothing.
    const body = await readBody(req);
    const caller = callerOf(req);
    if (caller === null) return refuse(401, SAID.token);
    if (what === "POST /rpc") return rpcReply(core, caller, body);
    if (body === null) return refuse(413, SAID.tooBig);
    const out = await mcpReply(body, mcpServer(core, caller));
    return out === null ? new Response(null, { status: 202 }) : json(out);
  };

  const server = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: BODY_ROOM,
    async fetch(req, srv) {
      try {
        return await route(req, srv);
      } catch (e) {
        log("core request failed", { method: req.method, error: e instanceof Error ? e.name : "unknown" });
        return refuse(500, SAID.internal);
      }
    },
    websocket: websocket(core),
  });
  return { port: server.port ?? port, stop: () => void server.stop(true) };
}

/** The app's MCP server for `caller`: the tools are the ones agents may call, whoever holds the token. */
export function mcpServer(core: Core, caller: Caller): McpServer {
  return {
    name: core.def.name,
    version: core.def.version,
    instructions: core.def.instructions ?? core.def.about,
    tools: toolsOf(core.table).filter(t=>core.access.visible(caller,core.table[t.method]!)),
    call: async (method, params) => {
      try {
        return { ok: true, result: await core.call(caller, method, params) };
      } catch (e) {
        return { ok: false, message: e instanceof RpcError ? e.message : SAID.internal };
      }
    },
  };
}

/**
 * Whether a request that changes something, or opens a socket, was made by the page itself. A browser says
 * where such a request comes from (`Origin`); one from another site's page is refused, as it would otherwise
 * carry the person's identity along. A request with no `Origin` is not from a browser page and is let through.
 */
function ownPage(req: Request, allowed: readonly string[]): boolean {
  if (req.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  if (allowed.includes(origin)) return true;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  return host === req.headers.get("host") || host === req.headers.get("x-forwarded-host");
}

export type PageOptions = {
  origins?: readonly string[];
  as?: string;
  log?: Log;
  /** Who is asking, when the app does not say itself: the kit's sign-in for the app's network. */
  identify?: Identify;
  /** The kit's sign-in link, when that is how people come in: its addresses are answered before the app's. */
  signIn?: SignIn;
};

/**
 * What the page port answers to one request: the app's `gate` first, then `POST /rpc` and `GET /events` (a
 * WebSocket) for whoever `identify` says is asking, the app's own routes, and the page's files. `as` is a
 * person every request is taken to come from when `identify` names nobody: for trying the app on one
 * computer, never behind a published address. Undefined is a request that became a WebSocket.
 */
export function pageRoute(
  core: Core,
  page: Page,
  opts: PageOptions = {},
): (req: Request, srv?: Srv & { upgrade?: Bun.Server<SocketData>["upgrade"] }) => Promise<Response | undefined> {
  const callerOf = async (req: Request): Promise<Caller | null> => {
    const person = (await (core.def.identify ?? opts.identify)?.(req)) ?? (opts.as === undefined ? null : { id: opts.as, role: "member", name: opts.as });
    if (person === null) return null;
    // Whatever `identify` answers, a person is never the owner or an agent: those hold a token. Nor is
    // "administrator" a role: the core says who administers the app.
    if (person.role === "owner" || person.role === "agent" || person.role === "*" || person.role === ADMINISTRATOR) return null;
    return { kind: "person", person };
  };

  return async (req, srv) => {
    const gated = await core.def.gate?.(req, { ip: srv?.requestIP?.(req)?.address ?? "unknown" });
    if (gated !== undefined) return gated;
    const signing = await opts.signIn?.route(req);
    if (signing !== undefined) return signing;
    const serve = () => respond(req, srv);
    const response = await core.access.onPage(req, serve);
    const session = browserRequests.get(req);
    if (session && response?.ok && !response.headers.has("set-cookie") &&
        !/\bpublic\b/i.test(response.headers.get("cache-control") ?? "")) {
      // A route may reuse its Response. Keep this browser's cookie on this reply only.
      const headers = new Headers(response.headers);
      headers.set("set-cookie", session.cookie);
      headers.set("cache-control", "private, no-store");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return response;
  };

  async function respond(req: Request, srv?: Srv & { upgrade?: Bun.Server<SocketData>["upgrade"] }) {
    const path = new URL(req.url).pathname;
    const reads = req.method === "GET" || req.method === "HEAD";
    const upgrade = req.headers.get("upgrade")?.toLowerCase() === "websocket";
    // Only a request for a WebSocket: any other `GET /events` is the app's, as every other address is.
    const isEvents = path === "/events" && req.method === "GET" && upgrade;
    // A socket, the kit's or the app's, is opened by the page itself or by no browser at all.
    if ((!reads || upgrade) && !ownPage(req, opts.origins ?? [])) return refuse(403, SAID.forbidden);
    const prefix=core.access.prefix;
    if((path.startsWith("/.well-known/")||["/admin","/admin.css","/admin.js","/authorize","/token","/mcp","/revoke"].includes(path.slice(prefix.length)))) {
      const response=await adminPage(core.access,req,await callerOf(req));
      if(response) return response;
    }
    if ((path === "/rpc" || path===prefix+"/rpc") && req.method === "POST") {
      const body = await readBody(req);
      // A delegated credential is never a browser session, including when it expires.
      if (/^Bearer smat_/i.test(req.headers.get("authorization") ?? "")) {
        const access = core.access;
        if (!access.origin || access.spec.resourcePath !== "/rpc" || path !== prefix + "/rpc")
          return refuse(401, SAID.forbidden);
        const base = new URL(access.origin);
        if ((req.headers.get("x-forwarded-host") ?? new URL(req.url).host) !== base.host)
          return refuse(403, SAID.forbidden);
        const caller = delegated(access, req, base.origin + "/.well-known/oauth-protected-resource" + path);
        if (caller instanceof Response) return caller;
        return rpcReply(core, caller, body);
      }
      const caller = await callerOf(req);
      if (caller === null) return json({ ok: false, error: { code: "signed_out", message: "You are not signed in." } }, 401);
      return rpcReply(core, caller, body);
    }
    if (isEvents) {
      const caller = await callerOf(req);
      if (caller === null) return refuse(401, SAID.forbidden);
      return srv?.upgrade?.(req, { data: { kind: "events", caller, unsubscribe: null, active: browserRequests.get(req)?.active }, headers: { ...UPGRADE_HEADERS, ...core.def.headers } })
        ? undefined
        : refuse(400, SAID.notUpgraded);
    }
    const caller = await callerOf(req);
    // Where the kit signs people in, someone it does not know gets none of the app's pages and nothing from its
    // routes, unless the app says it answers anyone there. They get how to sign in, and the page's other files
    // (an icon, the manifest, the script), which say nothing of what the app keeps.
    const stranger = caller === null && core.def.identify === undefined;
    if (core.def.routes !== undefined && (!stranger || core.def.anyone?.(req) === true)) {
      const events = (): Response => {
        if (caller === null) return refuse(401, SAID.forbidden);
        // A stream is quiet for as long as nothing happens: it is not to be ended for that.
        srv?.timeout(req, 0);
        return eventStream(core, caller, browserRequests.get(req)?.active);
      };
      const socket = (asked: Request, handlers: SocketHandlers): Response => {
        if (caller === null) return refuse(401, SAID.forbidden);
        if (asked.headers.get("upgrade")?.toLowerCase() !== "websocket") return refuse(400, SAID.notUpgraded);
        const data: RouteSocketData = { kind: "route", caller, path, handlers, active: browserRequests.get(req)?.active, socket: null, opened: 0, idle: undefined, release: () => {} };
        if (!srv?.upgrade?.(asked, { data, headers: { ...UPGRADE_HEADERS, ...core.def.headers } })) return refuse(400, SAID.notUpgraded);
        const upgraded = new Response(null, { status: 204 });
        UPGRADED.add(upgraded);
        return upgraded;
      };
      const own = await core.def.routes(req, { caller, core, events, socket });
      if (own !== undefined) return UPGRADED.has(own) ? undefined : own;
    }
    const file = reads ? page.get(path) : null;
    if (stranger) {
      // The page itself, or an address with no file that a browser asked for as a page.
      const aPage = reads && (path === "/" || path === "/index.html" || (file === null && /\btext\/html\b/.test(req.headers.get("accept") ?? "")));
      if (aPage) return opts.signIn?.shown() ?? noOnePage(core.def.name);
      // Something of the app's routes may be there for someone: who is asking is the first thing to settle.
      if (file === null && core.def.routes !== undefined) return refuse(401, SAID.signedOut);
    }
    return file ?? refuse(404, SAID.nothing);
  }
}

/** The answers `ctx.socket` gave for a request that became a WebSocket: the page port answers nothing more to it. */
const UPGRADED = new WeakSet<Response>();

/** The 101 of a socket is never cached, like every other answer. */
const UPGRADE_HEADERS = { "cache-control": "no-store" };

/** `res` with the app's `headers` on it. */
export function withHeaders(core: Core, res: Response): Response {
  const add = Object.entries(core.def.headers ?? {});
  if (add.length === 0) return res;
  let out = res;
  try {
    for (const [k, v] of add) out.headers.set(k, v);
  } catch {
    // Headers that cannot be changed (a redirect's): the same answer, made anew.
    out = new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
    for (const [k, v] of add) out.headers.set(k, v);
  }
  return out;
}

/** The page port: `pageRoute`, listening. */
export function servePage(core: Core, page: Page, port: number, opts: PageOptions = {}): Front {
  const log = opts.log ?? (() => {});
  const route = pageRoute(core, page, opts);
  const server = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: core.def.maxBody ?? BODY_ROOM,
    async fetch(req, srv) {
      try {
        const res = await route(req, srv);
        return res === undefined ? undefined : withHeaders(core, res);
      } catch (e) {
        log("page request failed", { method: req.method, error: e instanceof Error ? e.name : "unknown" });
        return withHeaders(core, refuse(500, SAID.internal));
      }
    },
    websocket: websocket(core, core.def.maxBody ?? BODY_ROOM),
  });
  return { port: server.port ?? port, stop: () => void server.stop(true) };
}
