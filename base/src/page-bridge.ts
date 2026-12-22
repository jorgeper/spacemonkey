import { readRegistry } from "./registry.ts";
import { trialProcess } from "./trial.ts";

export type Provider = "tailscale" | "dev-tunnel";
// With lib.dom included, TypeScript hides Bun's extra constructor overload.
const Socket = WebSocket as typeof WebSocket & { new(url: string, options: Bun.WebSocketOptions): WebSocket };

// Never pass a caller's proxy headers through to the app. The tunnel has no Tailscale identity.
export function pageHeaders(provider: Provider, address: string, incoming: Headers) {
  if (incoming.has("tailscale-funnel-request") ||
      (incoming.get("sec-fetch-site") === "cross-site" && incoming.has("upgrade"))) return null;
  const origin = incoming.get("origin");
  if (origin && origin !== address) return null;
  const headers = new Headers();
  for (const key of ["accept", "accept-language", "content-type", "cookie", "origin", "range", "sec-fetch-site",
    "if-none-match", "if-modified-since", "user-agent", "x-csrf-token"]) {
    const value = incoming.get(key);
    if (value) headers.set(key, value);
  }
  if (provider === "tailscale") {
    if (!incoming.get("tailscale-user-login")?.trim()) return null;
    for (const key of ["tailscale-user-login", "tailscale-user-name", "tailscale-user-profile-pic"]) {
      const value = incoming.get(key);
      if (value) headers.set(key, value);
    }
  }
  headers.set("x-forwarded-host", new URL(address).host);
  headers.set("x-forwarded-proto", "https");
  return headers;
}

// A provider gets its own loopback listener, never an installation port. Between builds it serves nothing.
export function pageBridge(home: string, id: string, provider: Provider) {
  let address: string | undefined;
  const unavailable = () => new Response("App page unavailable.", { status: 503 });
  const server = Bun.serve<{ upstream: WebSocket }>({
    hostname: "127.0.0.1", port: 0, idleTimeout: 0,
    async fetch(request, server) {
      if (!address) return unavailable();
      const headers = pageHeaders(provider, address, request.headers);
      if (!headers || (!["GET", "HEAD"].includes(request.method) && !headers.has("origin"))) {
        return new Response(null, { status: 403 });
      }
      const row = (await readRegistry(home)).find(r => r.id === id);
      if (!row) return unavailable();
      const app = await trialProcess(home, row);
      const live = await app.current();
      if (!live?.proxies?.includes(provider) || live.pagePort === live.corePort || live.pagePort === server.port) return unavailable();
      const { pathname, search } = new URL(request.url);
      const target = `127.0.0.1:${live.pagePort}${pathname}${search}`;
      if (request.headers.has("upgrade")) {
        if (!headers.has("origin") || request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return new Response(null, { status: 403 });
        }
        const upstream = new Socket(`ws://${target}`, { headers });
        upstream.binaryType = "arraybuffer";
        const ready = await new Promise<boolean>(resolve => {
          const timer = setTimeout(() => resolve(false), 5000);
          upstream.onopen = () => { clearTimeout(timer); resolve(true); };
          upstream.onerror = () => { clearTimeout(timer); resolve(false); };
        });
        if (ready && server.upgrade(request, { data: { upstream } })) return;
        upstream.close();
        return unavailable();
      }
      const result = await fetch(`http://${target}`, {
        method: request.method, headers, body: request.body, redirect: "manual", signal: request.signal, decompress: false,
      });
      result.headers.delete("connection");
      result.headers.delete("transfer-encoding");
      return result;
    },
    websocket: {
      open(socket) {
        const { upstream } = socket.data;
        upstream.onmessage = event => socket.send(event.data);
        upstream.onclose = upstream.onerror = () => socket.close();
      },
      message(socket, message) { socket.data.upstream.send(message); },
      close(socket) { socket.data.upstream.close(); },
    },
    error: unavailable,
  });
  return {
    port: server.port!,
    enable(origin: string) { address = origin; },
    close() { address = undefined; return server.stop(true); },
  };
}
