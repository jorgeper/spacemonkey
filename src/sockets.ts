// WebSockets of an app's own routes, on the page port: what a route gives `ctx.socket`, and what the page
// port does with each socket it opens. Who may open one is checked before the upgrade, as for any request.
import type { Core } from "./core.ts";
import type { Caller } from "./methods.ts";

/** An open socket of the app's own, as its handlers see it. */
export type Socket = {
  /** Who opened it, as `identify` said when it was asked for. */
  readonly caller: Caller;
  /** Sends one message. False when the socket is closed and it went nowhere. */
  send(data: string | ArrayBuffer | Uint8Array): boolean;
  /** Closes it; the `close` handler is then called as for any close. */
  close(code?: number, reason?: string): void;
};

/** What a route asks `ctx.socket` for: what is done when the socket opens, gets a message and closes, and its limits. */
export type SocketHandlers = {
  open?(ws: Socket): void | Promise<void>;
  /** One message, as text or bytes. */
  message?(ws: Socket, data: string | ArrayBuffer): void | Promise<void>;
  close?(ws: Socket, code: number, reason: string): void | Promise<void>;
  /** The biggest message taken, in bytes; a bigger one closes the socket (1009). Left out, 1 MB. */
  maxMessage?: number;
  /** Seconds with no message either way before the socket is closed (1001). Left out, 120. */
  idleSeconds?: number;
};

export const SOCKET_MAX_MESSAGE = 1024 * 1024;
export const SOCKET_IDLE_SECONDS = 120;

/** What the page port keeps with a socket of the app's own. */
export type RouteSocketData = {
  kind: "route";
  active?: () => boolean;
  caller: Caller;
  path: string;
  handlers: SocketHandlers;
  socket: Socket | null;
  opened: number;
  idle: ReturnType<typeof setTimeout> | undefined;
  release: () => void;
};

/** The part of Bun's socket this file uses. */
type Ws = {
  data: RouteSocketData;
  binaryType?: string;
  send(data: string | ArrayBuffer | Uint8Array): number;
  close(code?: number, reason?: string): void;
};

/** The fields a socket's log lines carry: where it is and who opened it. Never what was sent. */
function who(data: RouteSocketData): Record<string, unknown> {
  const c = data.caller;
  const as = c.kind === "person" ? { person: c.person.id, role: c.person.role } : c.kind === "agent" ? { agent: c.name } : {};
  return { path: data.path, as: c.kind, ...as };
}

/** Runs one of the app's handlers; one that throws or rejects is logged and closes the socket (1011). */
function guarded(core: Core, ws: Ws, run: () => void | Promise<void>): void {
  const failed = (e: unknown) => {
    core.log("socket failed", { ...who(ws.data), error: e });
    ws.close(1011, "failed");
  };
  try {
    const out = run();
    if (out instanceof Promise) out.catch(failed);
  } catch (e) {
    failed(e);
  }
}

/** Starts the socket's idle time again. */
function rested(ws: Ws): void {
  const data = ws.data;
  clearTimeout(data.idle);
  data.idle = setTimeout(() => ws.close(1001, "idle"), 1000 * (data.handlers.idleSeconds ?? SOCKET_IDLE_SECONDS));
  data.idle.unref?.();
}

const sizeOf = (data: string | ArrayBuffer | Uint8Array): number => (typeof data === "string" ? Buffer.byteLength(data) : data.byteLength);

/** What the page port's WebSocket handler does with a socket of the app's own. */
export const routeSocket = {
  open(core: Core, ws: Ws): void {
    const data = ws.data;
    ws.binaryType = "arraybuffer";
    data.opened = Date.now();
    data.socket = {
      caller: data.caller,
      send(message) {
        if (data.active && !data.active()) return false;
        rested(ws);
        return ws.send(message) !== 0;
      },
      close: (code, reason) => ws.close(code, reason),
    };
    // Closed with the core: going away (1001), as the events are.
    data.release = core.hold(() => ws.close(1001, "closed"));
    rested(ws);
    core.log("socket opened", who(data));
    const socket = data.socket;
    guarded(core, ws, () => data.handlers.open?.(socket));
  },

  message(core: Core, ws: Ws, message: string | ArrayBuffer | Uint8Array): void {
    const data = ws.data;
    if (data.socket === null) return;
    if (sizeOf(message) > (data.handlers.maxMessage ?? SOCKET_MAX_MESSAGE)) {
      ws.close(1009, "too big");
      return;
    }
    rested(ws);
    const bytes = typeof message === "string" || message instanceof ArrayBuffer ? message : (message.buffer.slice(message.byteOffset, message.byteOffset + message.byteLength) as ArrayBuffer);
    const socket = data.socket;
    guarded(core, ws, () => data.handlers.message?.(socket, bytes));
  },

  close(core: Core, ws: Ws, code: number, reason: string): void {
    const data = ws.data;
    clearTimeout(data.idle);
    data.release();
    if (data.socket === null) return;
    core.log("socket closed", { ...who(data), code, seconds: Math.round((Date.now() - data.opened) / 100) / 10 });
    const socket = data.socket;
    guarded(core, ws, () => data.handlers.close?.(socket, code, reason));
  },
};
