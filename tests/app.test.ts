// What an app that was there before the kit needs of it: a store of its own, a page it writes itself, people
// it does not know, and events as a stream.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { run } from "../src/cli.ts";
import type { AppDef } from "../src/core.ts";
import { headerWords, proxyIdentity, tailscaleIdentity } from "../src/identity.ts";
import { method } from "../src/methods.ts";
import { open, start } from "../src/serve.ts";
import { ada, albumsHome, tmpEmptyDir, tmpHome } from "./helpers.ts";

/** A made-up app with a page of its own making: notes anyone who reaches it may read, and members may add. */
const notes = (more: Partial<AppDef> = {}): AppDef => ({
  name: "notes",
  port: 0,
  identify: proxyIdentity({ id: "x-user" }, "member", { nobody: "guest" }),
  migrations: [
    (db) => {
      db.run("CREATE TABLE IF NOT EXISTS note (id INTEGER PRIMARY KEY, text TEXT NOT NULL)");
      const columns = db.query<{ name: string }, []>("PRAGMA table_info(note)").all();
      if (!columns.some((c) => c.name === "by")) db.run("ALTER TABLE note ADD COLUMN by TEXT");
    },
    "CREATE INDEX note_by ON note (by)",
  ],
  methods: {
    "note.list": method({ about: "The notes.", who: ["member", "guest"], run: ({ db }) => db.query("SELECT text FROM note ORDER BY id").all() }),
    "note.add": method({
      about: "Add a note.",
      who: ["member"],
      changes: true,
      input: z.object({ text: z.string().describe("What it says.") }),
      run({ db, emit, caller }, { text }) {
        db.run("INSERT INTO note (text, by) VALUES (?, ?)", [text, caller.kind === "person" ? caller.person.id : null]);
        emit({ type: "note", text });
        emit({ quiet: true });
        return text;
      },
    }),
  },
  ...more,
});

const post = (method: string, params: object, headers: Record<string, string> = {}) =>
  new Request("http://notes.example.net/rpc", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ method, params }) });

test("the store can be a file of the app's own, and a migration that is a function meets tables already there", async () => {
  const file = join(tmpEmptyDir(), "kept", "notes.db");
  const home = tmpHome();
  // Written before the app used the kit: no `by`, no count of migrations.
  const fresh = await open(notes({ store: file }), home);
  fresh.stop();
  const before = new Database(file);
  before.run("DROP INDEX note_by");
  before.run("ALTER TABLE note DROP COLUMN by");
  before.run("DELETE FROM spacemonkey_meta");
  before.run("INSERT INTO note (text) VALUES ('kept')");
  before.close();
  const app = await open(notes({ store: file }), home);
  expect(await app.core.call(ada, "note.add", { text: "new" })).toBe("new");
  expect(await app.core.call(ada, "note.list", {})).toEqual([{ text: "kept" }, { text: "new" }]);
  app.stop();
  expect(existsSync(join(home, "state", "notes.db"))).toBe(false);
});

test("a request from nobody the proxy names is a person with the role the app gives it, and never more", async () => {
  const app = await open(notes(), tmpHome());
  expect(await (await app.fetch(post("me", {}))).json()).toEqual({ ok: true, result: { kind: "person", id: "", role: "guest" } });
  expect(await (await app.fetch(post("note.list", {}))).json()).toEqual({ ok: true, result: [] });
  expect(await (await app.fetch(post("note.add", { text: "x" }))).json()).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await (await app.fetch(post("note.add", { text: "x" }, { "x-user": "ada@example.net" }))).json()).toEqual({ ok: true, result: "x" });
  app.stop();
  // Without it, as before: nobody.
  const closed = await open(notes({ identify: proxyIdentity({ id: "x-user" }) }), tmpHome());
  expect((await closed.fetch(post("note.list", {}))).status).toBe(401);
  closed.stop();
});

test("Tailscale's login is given in lower case and a name outside ASCII is decoded", async () => {
  const who = (headers: Record<string, string>) => tailscaleIdentity("member", { nobody: "guest" })(new Request("http://notes.example.net/", { headers }));
  expect(await who({ "tailscale-user-login": " Renee@Example.NET ", "tailscale-user-name": "=?utf-8?q?Ren=C3=A9e_D=27Arc?=" })).toEqual({
    id: "renee@example.net",
    role: "member",
    name: "Renée D'Arc",
    picture: undefined,
  });
  expect(await who({})).toEqual({ id: "", role: "guest" });
  expect(await tailscaleIdentity()(new Request("http://notes.example.net/"))).toBeNull();
  expect(headerWords("=?UTF-8?B?UmVuw6ll?= and plain")).toBe("Renée and plain");
  expect(headerWords("=?utf-8?q?=FF=FE?=")).toBe("=?utf-8?q?=FF=FE?="); // not UTF-8: left as it came
});

test("the gate is asked before a call, the events and the routes", async () => {
  const app = await open(
    notes({
      gate: (req) => (req.headers.has("x-outside") ? new Response("never", { status: 403 }) : undefined),
      routes: () => new Response("route"),
    }),
    tmpHome(),
  );
  const outside = { "x-outside": "1", "x-user": "ada@example.net" };
  expect((await app.fetch(post("note.list", {}, outside))).status).toBe(403);
  expect(await (await app.fetch(new Request("http://notes.example.net/anything", { headers: outside }))).text()).toBe("never");
  expect((await app.fetch(new Request("http://notes.example.net/events", { headers: { ...outside, upgrade: "websocket" } }))).status).toBe(403);
  expect(await (await app.fetch(new Request("http://notes.example.net/anything"))).text()).toBe("route");
  app.stop();
});

test("with no page folder the routes answer every address, /events too unless a WebSocket is asked for", async () => {
  const app = await open(notes({ routes: (req) => new Response(`own ${new URL(req.url).pathname}`) }), tmpHome());
  const get = async (path: string, headers: Record<string, string> = {}) => (await app.fetch(new Request(`http://notes.example.net${path}`, { headers }))).text();
  expect(await get("/")).toBe("own /");
  expect(await get("/events")).toBe("own /events");
  expect(await get("/rpc")).toBe("own /rpc");
  // Asked for as a WebSocket it is the kit's; here there is no connection to make one of.
  expect((await app.fetch(new Request("http://notes.example.net/events", { headers: { upgrade: "websocket" } }))).status).toBe(400);
  app.stop();
});

test("a route can answer with the caller's events as server-sent events", async () => {
  const lifted: number[] = [];
  const app = await open(notes({ routes: (req, ctx) => (new URL(req.url).pathname === "/stream" ? ctx.events() : undefined) }), tmpHome());
  const res = await app.fetch(new Request("http://notes.example.net/stream"), { timeout: (_, seconds) => void lifted.push(seconds) });
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  expect(lifted).toEqual([0]);
  const reader = res.body!.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  expect(await read()).toBe("retry: 2000\n\n");
  await app.core.call(ada, "note.add", { text: "milk" });
  expect((await read()) + (await read())).toBe('event: note\ndata: {"type":"note","text":"milk"}\n\ndata: {"quiet":true}\n\n');
  // The core stopping ends the stream.
  app.stop();
  expect((await reader.read()).done).toBe(true);
});

test("started is run once before anything is answered, and what it returns when the core stops", async () => {
  const seen: string[] = [];
  const def = notes({
    started: async (core) => {
      await Bun.sleep(1);
      seen.push(`started ${core.def.name}`);
      return () => void seen.push("stopped");
    },
    routes: () => new Response(seen.join()),
  });
  const app = await open(def, tmpHome());
  expect(await (await app.fetch(new Request("http://notes.example.net/"))).text()).toBe("started notes");
  app.stop();
  expect(seen).toEqual(["started notes", "stopped"]);
  // And by the core that listens.
  const { home } = albumsHome();
  const { ensureToken } = await import("../src/home.ts");
  ensureToken(home, "notes");
  const running = await start(def, home);
  running.stop();
  expect(seen).toEqual(["started notes", "stopped", "started notes", "stopped"]);
});

test("stopping waits for what the app takes time to close, and only then lets the home go", async () => {
  const seen: string[] = [];
  const closing = Promise.withResolvers<void>();
  const def = notes({
    started: () => async () => {
      seen.push("closing");
      await closing.promise;
      seen.push("closed");
    },
  });
  const { home } = albumsHome();
  const { ensureToken, paths } = await import("../src/home.ts");
  const { lockHolder } = await import("../src/lock.ts");
  ensureToken(home, "notes");
  const running = await start(def, home, { port: 0 });
  const stopped = running.stop();
  expect(stopped).toBeInstanceOf(Promise);
  // The app is still closing: the home is this core's, and a second core is refused.
  expect(seen).toEqual(["closing"]);
  expect(lockHolder(paths(home, "notes").lock)).not.toBeNull();
  await expect(start(def, home, { port: 0 })).rejects.toThrow("already running");
  closing.resolve();
  await stopped;
  expect(seen).toEqual(["closing", "closed"]);
  expect(lockHolder(paths(home, "notes").lock)).toBeNull();
  // An app that closes at once is stopped at once, as before: nothing to wait for.
  const quick = await start(notes({ started: () => () => void seen.push("at once") }), home, { port: 0 });
  expect(quick.stop()).toBeUndefined();
  expect(lockHolder(paths(home, "notes").lock)).toBeNull();
  // And without ports: open's stop waits the same way.
  const slow = Promise.withResolvers<void>();
  const app = await open(notes({ started: () => () => slow.promise }), tmpHome());
  const ending = app.stop();
  expect(ending).toBeInstanceOf(Promise);
  slow.resolve();
  await ending;
});

test("an app names its own port variables and the most its routes take", async () => {
  const { home } = albumsHome();
  const { ensureToken } = await import("../src/home.ts");
  ensureToken(home, "notes");
  const def = notes({
    env: { port: "NOTES_TEST_CORE", pagePort: "NOTES_TEST_PAGE" },
    maxBody: 2048,
    routes: async (req) => (req.method === "PUT" ? new Response(String((await req.arrayBuffer()).byteLength)) : undefined),
  });
  // The kit's own name for the core's port is no longer read: here it is what the page is published at.
  process.env.NOTES_PORT = "1";
  process.env.NOTES_TEST_PAGE = "0";
  try {
    const running = await start(def, home);
    expect(running.port).not.toBe(1);
    const put = (size: number) => fetch(`http://127.0.0.1:${running.pagePort}/file`, { method: "PUT", body: new Uint8Array(size) });
    expect(await (await put(2000)).text()).toBe("2000");
    expect((await put(4096)).status).toBe(413);
    running.stop();
  } finally {
    delete process.env.NOTES_PORT;
    delete process.env.NOTES_TEST_PAGE;
  }
});

test("on the command line a text field given as - is read from standard input", async () => {
  const { home } = albumsHome();
  const { ensureToken } = await import("../src/home.ts");
  ensureToken(home, "notes");
  const def = notes();
  const running = await start(def, home);
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
  expect(await run(def, ["note", "add", "-"], { ...io, input: async () => "from a pipe\n" }, { home, port: running.port })).toBe(0);
  expect(out.pop()).toBe("from a pipe\n");
  expect(await run(def, ["note", "add", "-"], io, { home, port: running.port })).toBe(2);
  expect(err.pop()).toContain("standard input");
  running.stop();
});

test("an app's own status takes the kit's place, a method can name its tool, and headers go on every page answer", async () => {
  const def = notes({
    headers: { "content-security-policy": "default-src 'self'" },
    routes: (req) => (new URL(req.url).pathname === "/away" ? Response.redirect("http://notes.example.net/", 302) : undefined),
    methods: {
      ...notes().methods,
      status: method({ about: "Whether the notes are open.", who: ["agent", "member"], run: () => ({ open: true }) }),
      "note.count": method({ about: "How many notes.", who: ["agent"], tool: "how_many", run: ({ db }) => db.query("SELECT count(*) AS n FROM note").get() }),
    },
  });
  const app = await open(def, tmpHome());
  expect(await app.core.call({ kind: "agent", name: "a" }, "status", {})).toEqual({ open: true });
  const { toolsOf } = await import("../src/mcp.ts");
  expect(toolsOf(app.core.table).map((t) => t.name)).toEqual(["me", "about", "status", "how_many"]);
  for (const res of [await app.fetch(post("note.list", {}, { "x-user": "ada" })), await app.fetch(new Request("http://notes.example.net/nothing")), await app.fetch(new Request("http://notes.example.net/away"))]) {
    expect(res.headers.get("content-security-policy")).toBe("default-src 'self'");
  }
  app.stop();
  expect(() => open(notes({ methods: { "a.b": method({ about: "", who: ["agent"], tool: "x y", run: () => 1 }) } }), tmpHome())).toThrow();
});

test("the gate is told where a request came from", async () => {
  let seen = "";
  const home = tmpHome();
  (await import("../src/home.ts")).ensureToken(home, "notes");
  const running = await start(notes({ gate: (_req, from) => ((seen = from.ip), new Response("gated")) }), home, { port: 0 });
  expect(await (await fetch(`http://127.0.0.1:${running.pagePort}/`)).text()).toBe("gated");
  expect(seen).toBe("127.0.0.1");
  running.stop();
});
