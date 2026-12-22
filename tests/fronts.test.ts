import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { type Running, start } from "../src/serve.ts";
import { albums, albumsHome } from "./helpers.ts";

let app: Running;
let token: string;
let home: string;

beforeEach(async () => {
  ({ home, token } = albumsHome('[page]\norigins = ["https://albums.example.net"]\n'));
  app = await start(albums, home);
});
afterEach(() => app.stop());

const core = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${app.port}${path}`, init);
const page = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${app.pagePort}${path}`, init);
const post = (method: string, params: object, headers: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify({ method, params }),
});
const as = (bearer: string) => ({ authorization: `Bearer ${bearer}` });

/** The first `n` events a socket gets, once `then` has run. */
async function heard(url: string, headers: Record<string, string>, n: number, then: () => Promise<unknown>): Promise<unknown[]> {
  const ws = new WebSocket(url, { headers } as unknown as string[]);
  const got: unknown[] = [];
  const done = Promise.withResolvers<void>();
  ws.onmessage = (m) => {
    got.push(JSON.parse(String(m.data)));
    if (got.length === n) done.resolve();
  };
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
  await then();
  await Promise.race([done.promise, Bun.sleep(2000)]);
  ws.close();
  return got;
}

test("the core port takes the owner's token for every call, and nothing without one", async () => {
  const made = await (await core("/rpc", post("album.create", { title: "Trips" }, as(token)))).json();
  expect(made).toEqual({ ok: true, result: { id: 1, title: "Trips", year: null } });
  expect(await (await core("/rpc", post("album.delete", { id: 1 }, as(token)))).json()).toEqual({ ok: true, result: { id: 1 } });
  expect((await core("/rpc", post("album.list", {}, {}))).status).toBe(401);
  expect((await core("/rpc", post("album.list", {}, as("wrong")))).status).toBe(401);
  expect((await core("/nothing")).status).toBe(404);
  expect((await core("/rpc", { method: "POST", headers: as(token), body: "not json" })).status).toBe(400);
  for (const params of [[1], "x", 5, null]) expect((await core("/rpc", post("album.list", params as object, as(token)))).status).toBe(400);
  const refused = await (await core("/rpc", post("album.create", {}, as(token)))).json();
  expect(refused).toMatchObject({ ok: false, error: { code: "invalid" } });
});

test("an access token is an agent: it makes the calls agents may, until it is revoked", async () => {
  const { result } = (await (await core("/rpc", post("token.create", { name: "helper" }, as(token)))).json()) as { result: { token: string } };
  const agent = as(result.token);
  expect(await (await core("/rpc", post("album.create", { title: "Trips" }, agent))).json()).toMatchObject({ ok: true });
  expect(await (await core("/rpc", post("album.delete", { id: 1 }, agent))).json()).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect((await core("/events", { headers: agent })).status).toBe(401);
  await core("/rpc", post("token.revoke", { name: "helper" }, as(token)));
  expect((await core("/rpc", post("album.list", {}, agent))).status).toBe(401);
});

test("the core port refuses anything that came through a front door, whatever its token", async () => {
  expect((await core("/rpc", post("album.list", {}, { ...as(token), "x-forwarded-for": "10.0.0.1" }))).status).toBe(403);
  expect((await core("/rpc", post("album.list", {}, { ...as(token), "tailscale-user-login": "ada@example.net" }))).status).toBe(403);
});

test("the page port knows people by what identify says, and nobody without it", async () => {
  expect((await page("/rpc", post("album.list", {}, {}))).status).toBe(401);
  const ada = { "x-user": "ada@example.net", "x-name": "Ada" };
  expect(await (await page("/rpc", post("me", {}, ada))).json()).toEqual({ ok: true, result: { kind: "person", id: "ada@example.net", role: "member", name: "Ada" } });
  expect(await (await page("/rpc", post("album.create", { title: "Trips" }, ada))).json()).toMatchObject({ ok: true });
  expect(await (await page("/rpc", post("album.create", { title: "Mine" }, { "x-user": "guest1" }))).json()).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await (await page("/rpc", post("album.delete", { id: 1 }, ada))).json()).toMatchObject({ ok: false, error: { code: "forbidden" } });
});

test("the page port never makes anyone the owner: not by the owner's token, not by what identify answers", async () => {
  expect((await page("/rpc", post("album.delete", { id: 1 }, as(token)))).status).toBe(401);
  expect((await page("/rpc", post("album.delete", { id: 1 }, { "x-user": "root" }))).status).toBe(401);
  expect((await page("/mcp", { method: "POST", headers: as(token), body: "{}" })).status).toBe(404);
});

test("a call from another site's page is refused; one from the page itself, or from no browser, is not", async () => {
  const ada = { "x-user": "ada@example.net" };
  const from = (origin: string, more: Record<string, string> = {}) => page("/rpc", post("album.list", {}, { ...ada, origin, ...more }));
  expect((await from("https://evil.example.com")).status).toBe(403);
  expect((await from(`http://127.0.0.1:${app.pagePort}`)).status).toBe(200);
  expect((await from("https://albums.example.net")).status).toBe(200); // [page] origins
  expect((await from("https://photos.example.net", { "x-forwarded-host": "photos.example.net" })).status).toBe(200);
  expect((await from(`http://127.0.0.1:${app.pagePort}`, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await page("/events", { headers: { ...ada, upgrade: "websocket", origin: "https://evil.example.com" } })).status).toBe(403);
});

test("the page is built once and served, with the files beside it; nothing outside its folder", async () => {
  const html = await page("/");
  expect(html.status).toBe(200);
  expect(html.headers.get("content-type")).toContain("text/html");
  const script = /src="([^"]+\.js)"/.exec(await html.text())![1]!;
  const js = await page(script.replace(/^\.?\/?/, "/"));
  expect(js.headers.get("cache-control")).toContain("immutable");
  expect(await js.text()).toContain("/rpc"); // the kit's page client was bundled in
  const icon = readFileSync(new URL("./fixtures/web/icon.txt", import.meta.url));
  expect(await (await page("/icon.txt")).bytes()).toEqual(new Uint8Array(icon));
  expect((await page("/app.ts")).status).toBe(404);
  expect((await page("/..%2f..%2fhelpers.ts")).status).toBe(404);
  expect((await page("/%2e%2e/%2e%2e/helpers.ts")).status).toBe(404);
});

test("the app's own routes are asked before the page's files, and told who is asking", async () => {
  expect(await (await page("/whoami")).text()).toBe("nobody");
  expect(await (await page("/whoami", { headers: { "x-user": "ada@example.net" } })).text()).toBe("ada@example.net");
});

test("events reach the owner on the core port and a person on the page port", async () => {
  const create = () => core("/rpc", post("album.create", { title: "Trips" }, as(token)));
  expect(await heard(`ws://127.0.0.1:${app.port}/events`, as(token), 1, create)).toEqual([{ type: "album", album: { id: 1, title: "Trips", year: null } }]);
  const mine = () => page("/rpc", post("album.create", { title: "More" }, { "x-user": "ada@example.net" }));
  const got = await heard(`ws://127.0.0.1:${app.pagePort}/events`, { "x-user": "ada@example.net" }, 2, mine);
  expect(got).toEqual([{ type: "album", album: { id: 2, title: "More", year: null } }, { type: "yours", title: "More" }]);
});

test("MCP over HTTP: the tools are the methods agents may call, and a call is made as the token's holder", async () => {
  const { result } = (await (await core("/rpc", post("token.create", { name: "helper" }, as(token)))).json()) as { result: { token: string } };
  const mcp = async (body: object, bearer = result.token) =>
    (await core("/mcp", { method: "POST", headers: { "content-type": "application/json", ...as(bearer) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) })).json() as Promise<any>;
  const init = await mcp({ method: "initialize", params: { protocolVersion: "2025-06-18" } });
  expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "albums", version: "1.2.3" }, instructions: "Albums of photos." });
  const tools = (await mcp({ method: "tools/list" })).result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
  expect(tools.map((t) => t.name).sort()).toEqual(["about", "album_create", "album_list", "me", "status"]);
  expect(tools.find((t) => t.name === "album_create")!.annotations.readOnlyHint).toBe(false);
  const made = await mcp({ method: "tools/call", params: { name: "album_create", arguments: { title: "Trips" } } });
  expect(made.result.isError).toBe(false);
  expect(JSON.parse(made.result.content[0].text)).toEqual({ id: 1, title: "Trips", year: null });
  const again = await mcp({ method: "tools/call", params: { name: "album_create", arguments: { title: "Trips" } } });
  expect(again.result).toEqual({ content: [{ type: "text", text: "There is already an album called Trips." }], isError: true });
  // Not a tool, even for the owner's token: what agents may not call is not offered at all.
  expect((await mcp({ method: "tools/call", params: { name: "album_delete", arguments: { id: 1 } } }, token)).error.code).toBe(-32602);
  expect((await core("/mcp", { method: "POST", body: "{}" })).status).toBe(401);
  const note = await core("/mcp", { method: "POST", headers: as(result.token), body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  expect(note.status).toBe(202);
});

test("a second core in the same home is refused, and a home that is not set up says so", async () => {
  await expect(start(albums, home)).rejects.toThrow("already running");
  const { tmpEmptyDir } = await import("./helpers.ts");
  await expect(start(albums, tmpEmptyDir())).rejects.toThrow("not set up");
});

test("--as takes whoever opens the page to be that person, only where identify names nobody", async () => {
  app.stop();
  app = await start(albums, home, { as: "you" });
  expect(await (await page("/rpc", post("me", {}, {}))).json()).toMatchObject({ result: { id: "you", role: "member" } });
  expect(await (await page("/rpc", post("me", {}, { "x-user": "ada@example.net" }))).json()).toMatchObject({ result: { id: "ada@example.net" } });
});

test("ports given to start win over config.toml's, and started can say what the running core does", async () => {
  const { home } = albumsHome("[core]\nport = 1\n");
  const said: string[] = [];
  const running = await start({ ...albums, started: (_core, say) => void say("ready") }, home, { port: 0, say: (s) => said.push(s) });
  expect(running.port).not.toBe(1);
  expect(said).toEqual(["ready"]);
  running.stop();
});

/** The head of the answer to a WebSocket upgrade of `/events` on `port`, as sent. */
async function upgradeHead(port: number, headers: Record<string, string>): Promise<string> {
  const sock = connect(port, "127.0.0.1");
  await new Promise((done) => sock.once("connect", done));
  let got = "";
  const head = new Promise<string>((done) =>
    sock.on("data", (c: Buffer) => {
      got += c.toString();
      if (got.includes("\r\n\r\n")) done(got.slice(0, got.indexOf("\r\n\r\n")));
    }),
  );
  const more = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  sock.write(`GET /events HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${more}\r\n`);
  const out = await head;
  sock.destroy();
  return out.toLowerCase();
}

test("an events socket's 101 is never cached, on either port", async () => {
  for (const head of [await upgradeHead(app.port, as(token)), await upgradeHead(app.pagePort!, { "x-user": "ada@example.net" })]) {
    expect(head).toStartWith("http/1.1 101");
    expect(head).toContain("cache-control: no-store");
  }
});
