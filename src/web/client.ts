// What an app's page needs to talk to its core: `import { call, events } from "spacemonkey/web"`. Runs in a
// browser; who is asking is decided by the core from the request, never said here.

/** A refusal from the core: its sentence, and its code ("forbidden", "invalid", "signed_out", an app's own). */
export class CallError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "CallError";
  }
}

/** Calls one of the app's methods as whoever is looking at the page, and gives its result. */
export async function call<T = unknown>(method: string, params: object = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method, params }) });
  } catch {
    throw new CallError("unreachable", "The app cannot be reached.");
  }
  let reply: { ok: true; result: T } | { ok: false; error: { code: string; message: string } };
  try {
    reply = await res.json();
  } catch {
    throw new CallError("unreachable", `The app answered with something else (HTTP ${res.status}).`);
  }
  if (!reply.ok) throw new CallError(reply.error.code, reply.error.message);
  return reply.result;
}

/**
 * Listens to what the core tells this person, calling `on` with each event, and keeps listening: a lost
 * connection is opened again, a little later each time up to half a minute, and `reconnected` is called when
 * it is back (the page may have missed events, and should read again). Returns what stops it.
 */
export function events(on: (event: any) => void, reconnected?: () => void): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let wait = 500;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let before = false;
  const open = () => {
    ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/events`);
    ws.onopen = () => {
      wait = 500;
      if (before) reconnected?.();
      before = true;
    };
    ws.onmessage = (m) => {
      try {
        on(JSON.parse(String(m.data)));
      } catch {
        // one bad frame is not the end of listening
      }
    };
    ws.onclose = () => {
      if (stopped) return;
      timer = setTimeout(open, wait);
      wait = Math.min(wait * 2, 30_000);
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    ws?.close();
  };
}
