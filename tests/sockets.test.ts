import { afterEach, beforeEach, expect, test } from "bun:test";
import { connect } from "node:net";
import type { AppDef } from "../src/core.ts";
import { type Running, start } from "../src/serve.ts";
import type { SocketHandlers } from "../src/sockets.ts";
import { albums, albumsHome } from "./helpers.ts";

/** What the app's sockets were told, in order. */
let seen: string[];
let lines: { msg: string; fields?: Record<string, unknown> }[];
let app: Running;
let limits: Partial<SocketHandlers>;

/** Albums with a socket at `/echo` that says hello, answers each message in kind, and notes what it is told. */
const echoing = (): AppDef => ({
  ...albums,
  // A request through a public front door (here, one that adds this header) is never served.
  gate: (req) => (req.headers.has("tailscale-funnel-request") ? new Response("Not here.", { status: 403 }) : undefined),
  routes: (req, ctx) => {
    if (new URL(req.url).pathname !== "/echo") return albums.routes!(req, ctx);
    return ctx.socket(req, {
      ...limits,
      open(ws) {
        seen.push(`open ${ws.caller.kind === "person" ? ws.caller.person.id : ws.caller.kind}`);
        ws.send("hello");
      },
      message(ws, data) {
        seen.push(typeof data === "string" ? `text ${data}` : `bytes ${data.byteLength}`);
        ws.send(typeof data === "string" ? data.toUpperCase() : new Uint8Array(data).reverse());
      },
      close(_ws, code) {
        seen.push(`close ${code}`);
      },
    });
  },
});

beforeEach(async () => {
  seen = [];
  lines = [];
  limits = {};
  const { home } = albumsHome('[page]\norigins = ["https://albums.example.net"]\n');
  app = await start(echoing(), home, { log: (msg, fields) => void lines.push({ msg, fields }) });
});
afterEach(() => app.stop());

const ada = { "x-user": "ada@example.net" };

/** A socket at `/echo` on the page port, open, with what it has been sent so far and how it closed. */
async function opened(headers: Record<string, string> = ada) {
  const ws = new WebSocket(`ws://127.0.0.1:${app.pagePort}/echo`, { headers } as unknown as string[]);
  ws.binaryType = "arraybuffer";
  const got: (string | number[])[] = [];
  const closed = Promise.withResolvers<number>();
  let next = Promise.withResolvers<void>();
  ws.onmessage = (m) => {
    got.push(typeof m.data === "string" ? m.data : [...new Uint8Array(m.data as ArrayBuffer)]);
    next.resolve();
    next = Promise.withResolvers<void>();
  };
  ws.onclose = (e) => closed.resolve(e.code);
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
  /** Waits until `n` messages have come. */
  const until = async (n: number) => {
    while (got.length < n) await Promise.race([next.promise, Bun.sleep(2000).then(() => Promise.reject(new Error("nothing came")))]);
  };
  return { ws, got, until, closed: closed.promise };
}

/** The status line of the answer to an upgrade of `/echo` on the page port, as sent. */
async function upgradeStatus(headers: Record<string, string>): Promise<string> {
  const sock = connect(app.pagePort!, "127.0.0.1");
  await new Promise((done) => sock.once("connect", done));
  let got = "";
  const head = new Promise<string>((done) =>
    sock.on("data", (c: Buffer) => {
      got += c.toString();
      if (got.includes("\r\n")) done(got.slice(0, got.indexOf("\r\n")));
    }),
  );
  const more = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  sock.write(`GET /echo HTTP/1.1\r\nHost: 127.0.0.1:${app.pagePort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${more}\r\n`);
  const out = await head;
  sock.destroy();
  return out;
}

test("a route's socket opens for a known caller, and messages go both ways, as text and as bytes", async () => {
  const { ws, got, until } = await opened();
  await until(1);
  ws.send("ping");
  ws.send(new Uint8Array([1, 2, 3]));
  await until(3);
  expect(got).toEqual(["hello", "PING", [3, 2, 1]]);
  expect(seen).toEqual(["open ada@example.net", "text ping", "bytes 3"]);
});

test("one from the page itself or from an origin in [page] origins opens", async () => {
  expect(await upgradeStatus({ ...ada, origin: `http://127.0.0.1:${app.pagePort}` })).toBe("HTTP/1.1 101 Switching Protocols");
  expect(await upgradeStatus({ ...ada, origin: "https://albums.example.net" })).toBe("HTTP/1.1 101 Switching Protocols");
});

test("with no caller, from another site, or through the gate's front door, it is refused before the upgrade", async () => {
  expect(await upgradeStatus({})).toStartWith("HTTP/1.1 401");
  expect(await upgradeStatus({ ...ada, origin: "https://evil.example.com" })).toStartWith("HTTP/1.1 403");
  expect(await upgradeStatus({ ...ada, origin: `http://127.0.0.1:${app.pagePort}`, "sec-fetch-site": "cross-site" })).toStartWith("HTTP/1.1 403");
  expect(await upgradeStatus({ ...ada, "tailscale-funnel-request": "?1" })).toStartWith("HTTP/1.1 403");
  expect(seen).toEqual([]);
  // The same address asked for with no upgrade is not a socket.
  expect((await fetch(`http://127.0.0.1:${app.pagePort}/echo`, { headers: ada })).status).toBe(400);
});

test("closing the core closes its sockets, and the app is told", async () => {
  const { closed } = await opened();
  app.stop();
  expect(await closed).toBe(1001);
  expect(seen).toEqual(["open ada@example.net", "close 1001"]);
});

test("a message over the limit closes the socket; so does a socket left idle", async () => {
  limits = { maxMessage: 4, idleSeconds: 1 };
  const big = await opened();
  big.ws.send("12345");
  expect(await big.closed).toBe(1009);
  expect(seen).not.toContain("text 12345");
  const quiet = await opened();
  const started = Date.now();
  expect(await quiet.closed).toBe(1001);
  expect(Date.now() - started).toBeGreaterThan(800);
});

test("a socket is logged when it opens and closes, with who and for how long, never what was sent", async () => {
  const { ws, until, closed } = await opened();
  ws.send("a secret word");
  await until(2);
  ws.close(1000);
  await closed;
  await Bun.sleep(20);
  const mine = lines.filter((l) => l.msg.startsWith("socket"));
  expect(mine.map((l) => l.msg)).toEqual(["socket opened", "socket closed"]);
  expect(mine[0]!.fields).toEqual({ path: "/echo", as: "person", person: "ada@example.net", role: "member" });
  expect(mine[1]!.fields).toMatchObject({ path: "/echo", person: "ada@example.net", code: 1000, seconds: expect.any(Number) });
  expect(JSON.stringify(lines)).not.toContain("secret");
});
