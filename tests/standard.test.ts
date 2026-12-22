// What every app has without asking: its versions and build, Administration, and a way to sign in on the
// network it is set up for.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildWords, KIT_VERSION, lookVersion, readBuild } from "../src/build.ts";
import { run } from "../src/cli.ts";
import type { AppDef } from "../src/core.ts";
import { adminLogin, network } from "../src/home.ts";
import { method } from "../src/methods.ts";
import { open } from "../src/serve.ts";
import { installer, makeLink } from "../src/signin.ts";
import { OWNER, tmpEmptyDir, tmpHome } from "./helpers.ts";

/** A made-up app that says nothing about who its people are, or what they may do beyond its methods. */
const notes = (more: Partial<AppDef> = {}): AppDef => ({
  name: "notes",
  version: "2.1.0",
  port: 0,
  migrations: ["CREATE TABLE note (id INTEGER PRIMARY KEY, text TEXT NOT NULL) STRICT"],
  methods: {
    "note.list": method({ about: "The notes.", who: ["member"], run: ({ db }) => db.query("SELECT text FROM note ORDER BY id").all() }),
    "note.add": method({ about: "Add a note.", who: ["member"], changes: true, input: z.object({ text: z.string() }), run: ({ db }, { text }) => void db.run("INSERT INTO note (text) VALUES (?)", [text]) }),
  },
  ...more,
});

const LOCAL = "http://127.0.0.1:4901";
const rpc = (address: string, name: string, headers: Record<string, string> = {}) =>
  new Request(`${address}/rpc`, { method: "POST", headers: { "content-type": "application/json", origin: address, host: new URL(address).host, ...headers }, body: JSON.stringify({ method: name, params: {} }) });
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;

/** An app folder as installing leaves it: a package.json, and the build when one was recorded. */
function appFolder(build?: object): string {
  const root = tmpEmptyDir();
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "notes", dependencies: { tofu: "github:someone/tofu#v0.30.1" } }));
  if (build) writeFileSync(join(root, "build.json"), JSON.stringify(build));
  return root;
}

test("the build is what installing recorded beside the code, and source when nothing was", () => {
  const commit = "3f2a9c1d00aa41b2a2c7d5e6f708192a3b4c5d6e";
  expect(readBuild(appFolder())).toEqual({ kind: "source" });
  expect(readBuild(null)).toEqual({ kind: "source" });
  expect(readBuild(appFolder({ kind: "release", version: "1.4.0", commit }))).toEqual({ kind: "release", version: "1.4.0", commit });
  expect(buildWords({ kind: "release", version: "1.4.0" })).toBe("Release 1.4.0");
  expect(buildWords({ kind: "main", commit })).toBe("main at 3f2a9c1");
  expect(buildWords({ kind: "worktree", name: "22-reverse-video", commit, dirty: true })).toBe("Worktree 22-reverse-video at 3f2a9c1, with uncommitted changes");
  expect(buildWords({ kind: "worktree", name: "22-reverse-video", commit, dirty: false })).toBe("Worktree 22-reverse-video at 3f2a9c1");
  // A record that is not one of these is not believed.
  expect(readBuild(appFolder({ kind: "release", version: "<b>1</b>" }))).toEqual({ kind: "source" });
  expect(readBuild(appFolder({ kind: "main", commit: "not a commit" }))).toEqual({ kind: "source" });
});

test("about gives the app's version, the kit's, the look's and the build, to anyone who is let in", async () => {
  const commit = "3f2a9c1d00aa41b2a2c7d5e6f708192a3b4c5d6e";
  const root = appFolder({ kind: "main", commit });
  expect(lookVersion(root)).toBe("0.30.1");
  const app = await open(notes({ root }), tmpHome(), { as: "ada" });
  try {
    const said = await (await app.fetch(rpc(LOCAL, "about"))).json();
    expect(said.result).toEqual({ name: "notes", version: "2.1.0", kit: KIT_VERSION, look: "0.30.1", build: { kind: "main", commit }, network: "local", signIn: "link" });
    const lines: string[] = [];
    expect(() => run(notes({ about: "x", methods: { about: method({ about: "Mine.", run: () => 1 }) } }), ["help"], { out: (s) => void lines.push(s), err: () => {} })).toThrow("the kit's own");
  } finally {
    app.stop();
  }
});

test("the network and the administrator are read from config.toml, and anything else is local", () => {
  expect(network({})).toEqual({ mode: "local", host: null });
  expect(network({ network: { mode: "tailscale", host: "notes.example.ts.net" } })).toEqual({ mode: "tailscale", host: "notes.example.ts.net" });
  expect(network({ network: { mode: "dev-tunnel", host: "https://notes.example.net/" } })).toEqual({ mode: "dev-tunnel", host: null });
  expect(network({ network: { mode: "carrier-pigeon", host: "notes.example.net" } })).toEqual({ mode: "local", host: null });
  expect(adminLogin({ admin: { login: " Ada@Example.net " } })).toBe("ada@example.net");
  expect(adminLogin({})).toBeNull();
});

test("an app that declares no permissions still has Administration, for the person who installed it", async () => {
  const app = await open(notes(), tmpHome());
  try {
    // Nobody is signed in yet: the page says how, and Administration is refused.
    const first = await app.fetch(new Request(`${LOCAL}/`));
    expect(first.status).toBe(200);
    expect(await first.text()).toContain("notes web link");
    expect((await app.fetch(new Request(`${LOCAL}/admin`))).status).toBe(403);
    expect((await app.fetch(rpc(LOCAL, "me"))).status).toBe(401);

    const key = makeLink(app.core.home, LOCAL).split("#")[1]!;
    const signed = await app.fetch(new Request(`${LOCAL}/_login`, { method: "POST", headers: { origin: LOCAL }, body: key }));
    expect(signed.status).toBe(204);
    const cookie = cookieOf(signed);
    const me = await (await app.fetch(rpc(LOCAL, "me", { cookie }))).json();
    expect(me.result).toMatchObject({ kind: "person", id: installer(), role: "member", administrator: true });
    const admin = await app.fetch(new Request(`${LOCAL}/admin`, { headers: { cookie } }));
    expect(admin.status).toBe(200);
    const seen = await (await app.fetch(rpc(LOCAL, "admin.inspect", { cookie }))).json();
    expect(seen.result).toMatchObject({ service: "notes", version: "2.1.0", kit: KIT_VERSION, provider: "Sign-in link", administrator: installer(), actions: [] });
    expect(seen.result.build).toBeString();
    // The page itself, now that the browser is signed in: there is none in this app, so nothing is there.
    expect((await app.fetch(new Request(`${LOCAL}/`, { headers: { cookie } }))).status).toBe(404);

    // Signing out ends it for that browser.
    expect((await app.fetch(new Request(`${LOCAL}/_logout`, { method: "POST", headers: { origin: LOCAL, cookie } }))).status).toBe(204);
    expect((await app.fetch(rpc(LOCAL, "me", { cookie }))).status).toBe(401);
  } finally {
    app.stop();
  }
});

test("a sign-in link works once, only for five minutes, only at the address it was made for, and only from the page", async () => {
  const app = await open(notes(), tmpHome());
  const login = (key: string, address = LOCAL, origin = address) => app.fetch(new Request(`${address}/_login`, { method: "POST", headers: { origin }, body: key }));
  try {
    const key = () => makeLink(app.core.home, LOCAL).split("#")[1]!;
    const once = key();
    expect((await login(once)).status).toBe(204);
    expect((await login(once)).status).toBe(401);
    // A wrong guess spends the link that was waiting.
    const waiting = key();
    expect((await login("0".repeat(64))).status).toBe(401);
    expect((await login(waiting)).status).toBe(401);
    // Another site's page cannot sign this browser in.
    expect((await login(key(), LOCAL, "https://elsewhere.example.net")).status).toBe(403);
    // Made for another address.
    const other = makeLink(app.core.home, "http://127.0.0.1:5001").split("#")[1]!;
    expect((await login(other)).status).toBe(401);
    // Too late.
    const late = makeLink(app.core.home, LOCAL, () => Date.now() - 6 * 60 * 1000).split("#")[1]!;
    expect((await login(late)).status).toBe(401);
    // Only the hash is kept.
    const fresh = key();
    expect(await Bun.file(join(app.core.home, "state", "link")).text()).not.toContain(fresh);
  } finally {
    app.stop();
  }
});

test("a local app answers nothing through a proxy, and a tunnelled one only at its own name", async () => {
  const local = await open(notes(), tmpHome());
  try {
    expect((await local.fetch(new Request(`${LOCAL}/`, { headers: { "x-forwarded-host": "notes.example.net" } }))).status).toBe(403);
    expect((await local.fetch(new Request(`${LOCAL}/`, { headers: { "tailscale-user-login": "ada@example.net" } }))).status).toBe(403);
    expect((await local.fetch(new Request("http://notes.example.net/"))).status).toBe(403);
  } finally {
    local.stop();
  }
  const tunnel = "https://notes.example.net";
  const app = await open(notes(), tmpHome('[network]\nmode = "dev-tunnel"\nhost = "notes.example.net"\n'));
  try {
    const through = { "x-forwarded-host": "notes.example.net", "x-forwarded-proto": "https" };
    expect((await app.fetch(new Request(`${LOCAL}/`, { headers: { "x-forwarded-host": "other.example.net" } }))).status).toBe(403);
    const key = makeLink(app.core.home, tunnel).split("#")[1]!;
    const signed = await app.fetch(new Request(`${LOCAL}/_login`, { method: "POST", headers: { ...through, origin: tunnel }, body: key }));
    expect(signed.status).toBe(204);
    expect(signed.headers.get("set-cookie")).toContain("Secure");
    const cookie = cookieOf(signed);
    expect((await (await app.fetch(rpc(LOCAL, "me", { ...through, origin: tunnel, cookie }))).json()).result).toMatchObject({ id: installer(), administrator: true });
    // The tunnel's sign-in is not one on this computer, which keeps its own.
    expect((await app.fetch(rpc(LOCAL, "me", { cookie }))).status).toBe(401);
  } finally {
    app.stop();
  }
});

test("on a tailnet Tailscale says who is looking, and the administrator is the login config.toml names", async () => {
  const app = await open(notes(), tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n[admin]\nlogin = "ada@example.net"\n'));
  const as = (login: string) => ({ "tailscale-user-login": login, host: "notes.example.ts.net" });
  try {
    expect((await app.fetch(rpc("https://notes.example.ts.net", "me"))).status).toBe(401);
    expect((await (await app.fetch(rpc("https://notes.example.ts.net", "me", as("Ada@example.net")))).json()).result).toMatchObject({ id: "ada@example.net", administrator: true });
    const guy = await (await app.fetch(rpc("https://notes.example.ts.net", "me", as("guy@example.net")))).json();
    expect(guy.result).toMatchObject({ id: "guy@example.net", role: "member" });
    expect(guy.result.administrator).toBeUndefined();
    expect((await (await app.fetch(rpc("https://notes.example.ts.net", "admin.inspect", as("guy@example.net")))).json()).error.code).toBe("forbidden");
    expect((await app.fetch(new Request("https://notes.example.ts.net/admin", { headers: as("guy@example.net") }))).status).toBe(403);
    expect((await app.fetch(new Request("https://notes.example.ts.net/admin", { headers: as("ada@example.net") }))).status).toBe(200);
  } finally {
    app.stop();
  }
  // With no administrator named, only the owner is one: nobody on the page, whatever their login.
  const unnamed = await open(notes(), tmpHome('[network]\nmode = "tailscale"\n'));
  try {
    expect((await (await unnamed.fetch(rpc("https://notes.example.ts.net", "me", as("ada@example.net")))).json()).result.administrator).toBeUndefined();
    expect(await unnamed.core.call(OWNER, "admin.inspect", {})).toMatchObject({ provider: "Tailscale", administrator: "" });
  } finally {
    unnamed.stop();
  }
});

test("the command line makes the link, lists the browsers and signs them out", async () => {
  const home = tmpHome('[page]\nport = 4901\n');
  const said: string[] = [];
  const io = { out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  expect(await run(notes(), ["web", "link"], io, { home })).toBe(0);
  expect(said.at(-1)).toMatch(/^Open this link within five minutes, in the browser to sign in:\nhttp:\/\/127\.0\.0\.1:4901\/_signin#[a-f0-9]{64}$/);
  expect(await run(notes(), ["web", "sessions"], io, { home })).toBe(0);
  expect(said.at(-1)).toBe("No browser is signed in.");
  expect(await run(notes(), ["help"], io, { home })).toBe(0);
  expect(said.at(-1)).toContain("notes web link");

  // Behind a tunnel the link is for the tunnel's address, unless this computer's is asked for.
  const tunnelled = tmpHome('[page]\nport = 4901\n[network]\nmode = "dev-tunnel"\nhost = "notes.example.net"\n');
  await run(notes(), ["web", "link"], io, { home: tunnelled });
  expect(said.at(-1)).toContain("https://notes.example.net/_signin#");
  await run(notes(), ["web", "link", "--local"], io, { home: tunnelled });
  expect(said.at(-1)).toContain("http://127.0.0.1:4901/_signin#");

  // On a tailnet there is no link to make, and an app with its own sign-in has none of these commands.
  const tailnet = tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n');
  await run(notes(), ["web", "link"], io, { home: tailnet });
  expect(said.at(-1)).toContain("no link is needed");
  expect(await run(notes({ identify: () => null }), ["web", "link"], io, { home })).toBe(2);
});

test("the settings a page imports build for a browser, with the kit's pages in them", async () => {
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, "..", "src", "web", "settings.ts")], target: "browser" });
  expect(built.success).toBe(true);
  const code = await built.outputs[0]!.text();
  for (const words of ["Appearance", "Space Monkey", "Open Administration", "Sign out", "/_logout"]) expect(code).toContain(words);
});
