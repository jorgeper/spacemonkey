import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BrowserSessions } from "../src/browser-sessions.ts";
import { open, start } from "../src/serve.ts";
import { albums, albumsHome, tmpHome } from "./helpers.ts";

const origin = "https://albums.example.net";
const local = "http://127.0.0.1:4901";
const day = 86400000;
const request = (cookie = "") => new Request(origin + "/stream", {
  headers: { cookie: cookie.split(";")[0]!, "user-agent": "iPhone Safari/1", "x-user": "ada" },
});

test("only the same host and login can renew a persistent sign-in, up to the idle cutoff", () => {
  const home = tmpHome();
  let now = Date.now();
  const openStore = () => new BrowserSessions(home, "albums", 4901, () => now);
  let db = openStore();
  try {
    const cookie = db.issue(request(), origin, "ada", true);
    expect(cookie.startsWith("__Host-albums_4901=")).toBe(true);
    expect(cookie.endsWith("; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=7776000")).toBe(true);
    const token = cookie.split(";")[0]!.split("=")[1]!;
    expect(JSON.stringify(db.list()).includes(token)).toBe(false);
    db.close();
    db = openStore();
    expect(readFileSync(join(home, "browser-sessions.db")).includes(token)).toBe(false);
    expect(db.list()[0]?.browser).toBe("Safari on iPhone");
    now += 89 * day;
    expect(db.read(request(cookie), origin, "ada")).toMatchObject({ owner: "ada", admin: true });
    now += 89 * day;
    expect(db.read(request(cookie), origin, "ada")?.admin).toBe(true);
    now += 89 * day;
    expect(db.read(request(cookie), origin, "bob")).toBeNull();
    expect(db.read(request(cookie), "https://other.example.net", "ada")).toBeNull();
    expect(db.read(request(cookie), local, "")).toBeNull();
    now += day;
    expect(db.read(request(cookie), origin, "ada")).toBeNull();
    expect(db.list()).toEqual([]);
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("one local and eight remote browsers, with revocation retained through restart", () => {
  const home = tmpHome();
  let db = new BrowserSessions(home, "albums", 4901);
  try {
    const first = db.issue(request(), local, "", true);
    const second = db.issue(request(), local, "", true);
    const remote = Array.from({ length: 9 }, () => db.issue(request(), origin, "ada", false));
    expect(db.list()).toHaveLength(9);
    expect(db.read(request(first), local, "")).toBeNull();
    expect(db.read(request(second), local, "")?.admin).toBe(true);
    expect(db.read(request(remote[0]), origin, "ada")).toBeNull();
    expect(db.read(request(remote[1]), origin, "ada")?.admin).toBe(false);
    expect(db.revoke("--all")).toBe(9);
    db.close();
    db = new BrowserSessions(home, "albums", 4901);
    expect(db.read(request(second), local, "")).toBeNull();
    expect(db.read(request(remote[8]), origin, "ada")).toBeNull();
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("revoking from a second connection stops an open event stream before its next event", async () => {
  const home = tmpHome();
  const db = new BrowserSessions(home, "albums", 4901);
  const cli = new BrowserSessions(home, "albums", 4901);
  const shared = new Response(null, { status: 204 });
  const app = await open({
    ...albums, web: undefined,
    gate: req => db.read(req, origin, "ada") ? undefined : new Response(null, { status: 401 }),
    routes: (req, ctx) => req.url.endsWith("/ping") ? shared : ctx.events(),
  }, home);
  try {
    const cookie = db.issue(request(), origin, "ada", false);
    const ping = await app.fetch(new Request(origin + "/ping", { headers: request(cookie).headers }));
    expect(ping.headers.get("set-cookie") === cookie).toBe(true);
    expect(shared.headers.has("set-cookie")).toBe(false);
    const res = await app.fetch(request(cookie));
    expect(res.headers.get("set-cookie") === cookie).toBe(true);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const reader = res.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    expect(cli.revoke(cli.list()[0]!.id)).toBe(1);
    app.core.emit({ type: "album" });
    expect((await reader.read()).done).toBe(true);
    expect((await app.fetch(request(cookie))).status).toBe(401);
  } finally {
    app.stop();
    cli.close();
    db.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("a signed-out browser cannot send another message on its open socket", async () => {
  const { home } = albumsHome();
  const db = new BrowserSessions(home, "albums", 4901);
  let received = false;
  const app = await start({
    ...albums, web: undefined,
    gate: req => db.read(req, origin, "ada") ? undefined : new Response(null, { status: 401 }),
    routes: (req, ctx) => ctx.socket(req, { message() { received = true; } }),
  }, home);
  try {
    const cookie = db.issue(request(), origin, "ada", false).split(";")[0]!;
    const headers = { "x-user": "ada", cookie };
    const ws = new WebSocket(`ws://127.0.0.1:${app.pagePort}/echo`, { headers } as unknown as string[]);
    const closed = Promise.withResolvers<number>();
    ws.onclose = event => closed.resolve(event.code);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("Could not open socket"));
    });
    db.revoke("--all");
    ws.send("after sign-out");
    expect(await closed.promise).toBe(1008);
    expect(received).toBe(false);
  } finally {
    app.stop();
    db.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});
