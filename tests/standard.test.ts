// What every app has without asking: its versions and build, Administration, and a way to sign in on the
// network it is set up for.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildWords, KIT_VERSION, lookVersion, readBuild } from "../src/build.ts";
import { run } from "../src/cli.ts";
import { call, events } from "../src/client.ts";
import { type AppDef, checkDef, Core, describe } from "../src/core.ts";
import { CliError } from "../src/errors.ts";
import { adminLogin, asInstaller, ensureInstaller, ensureToken, installation, installer, installerOf, loadConfig, network, paths, setConfig } from "../src/home.ts";
import { type Caller, method } from "../src/methods.ts";
import { open, start } from "../src/serve.ts";
import { makeLink } from "../src/signin.ts";
import type { Sys } from "../src/system.ts";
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

/** Permissions that name no address, administrator or provider: the installation's are used. */
const permissions = { actions: [{ id: "read", label: "Read notes", resource: "book" }], resources: () => [{ id: "notes", label: "Notes", type: "book" }], facts: () => ({ member: true }) };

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
    expect(said.result).toEqual({ name: "notes", title: "notes", version: "2.1.0", kit: KIT_VERSION, look: "0.30.1", build: { kind: "main", commit }, network: "local", signIn: "link" });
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
    expect(me.result).toMatchObject({ kind: "person", id: installer(), role: "member", administrator: true, administration: "/admin" });
    const admin = await app.fetch(new Request(`${LOCAL}/admin`, { headers: { cookie } }));
    expect(admin.status).toBe(200);
    expect(await admin.text()).toContain("<title>Administration</title>");
    const script = await app.fetch(new Request(`${LOCAL}/admin.js`, { headers: { cookie } }));
    expect(script.headers.get("content-type")).toContain("javascript");
    const code = await script.text();
    for (const words of ["Who can do what", "Other apps (OAuth)", "Remove this app"]) expect(code).toContain(words);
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

test("someone who is not signed in gets no page and nothing from the app's routes, only how to sign in", async () => {
  // An app that draws pages of its own, and answers one address for anyone.
  let asked = 0;
  const own = {
    web: new URL("./fixtures/web", import.meta.url).pathname,
    routes: (req: Request, { caller }: { caller: Caller | null }) => {
      asked++;
      const path = new URL(req.url).pathname;
      return path === "/album/7" || path === "/open" ? new Response(caller?.kind === "person" ? caller.person.id : "nobody") : undefined;
    },
  };
  const get = (app: { fetch(req: Request): Promise<Response> }, address: string, headers: Record<string, string> = {}) => app.fetch(new Request(address, { headers }));
  const browser = { accept: "text/html,application/xhtml+xml" };

  const app = await open(notes(own), tmpHome());
  try {
    // A browser that asks for a page, the app's own or the page itself, is shown how to sign in, where it asked.
    for (const path of ["/", "/index.html", "/album/7", "/album/7?photo=2", "/nothing/here"]) {
      const shown = await get(app, LOCAL + path, browser);
      expect(shown.status).toBe(200);
      expect(await shown.text()).toContain("notes web link");
    }
    // The page that says how also keeps where it was asked, and goes back there once the browser is signed in.
    const how = await (await get(app, LOCAL + "/album/7", browser)).text();
    const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(how)![1]!;
    // The page's script, run as a browser would at an address, with what the browser kept from before.
    const visit = async (path: string, hash: string, kept: Map<string, string>) => {
      const went: string[] = [];
      const location = { pathname: path.split("?")[0], search: path.includes("?") ? "?" + path.split("?")[1] : "", hash, replace: (to: string) => void went.push(to) };
      const localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
      const fetch = async () => ({ ok: true });
      new Function("location", "localStorage", "history", "fetch", "document", script)(location, localStorage, { replaceState() {} }, fetch, { getElementById: () => ({}) });
      await Bun.sleep(1);
      return went;
    };
    const kept = new Map<string, string>();
    expect(await visit("/album/7?photo=2", "", kept)).toEqual([]);
    expect(await visit("/_signin", "#" + "a".repeat(64), kept)).toEqual(["/album/7?photo=2"]);
    // It is kept for one sign-in, and without it the browser goes to the page itself.
    expect(await visit("/_signin", "#" + "a".repeat(64), kept)).toEqual(["/"]);
    // Only an address of the app's own is gone back to, and only for ten minutes.
    for (const to of ["//elsewhere.example/x", "/\\elsewhere.example", "https://elsewhere.example/"]) {
      expect(await visit("/_signin", "#" + "a".repeat(64), new Map([["spacemonkey-asked", JSON.stringify([Date.now(), to])]]))).toEqual(["/"]);
    }
    expect(await visit("/_signin", "#" + "a".repeat(64), new Map([["spacemonkey-asked", JSON.stringify([Date.now() - 11 * 60 * 1000, "/album/7"])]]))).toEqual(["/"]);
    // Anything else that is not a file is refused, whatever it asks to do.
    expect((await get(app, LOCAL + "/album/7")).status).toBe(401);
    expect((await app.fetch(new Request(LOCAL + "/album/7", { method: "POST", headers: { origin: LOCAL, host: new URL(LOCAL).host }, body: "x" }))).status).toBe(401);
    expect(asked).toBe(0);
    // What a tab or a home screen asks for before anyone is signed in is still given.
    expect((await get(app, LOCAL + "/icon.txt")).status).toBe(200);

    const signed = await app.fetch(new Request(`${LOCAL}/_login`, { method: "POST", headers: { origin: LOCAL }, body: makeLink(app.core.home, LOCAL).split("#")[1]! }));
    const cookie = cookieOf(signed);
    expect(await (await get(app, LOCAL + "/album/7", { ...browser, cookie })).text()).toBe(installer());
    expect((await get(app, LOCAL + "/", { ...browser, cookie })).headers.get("content-type")).toContain("text/html");
    expect(await (await get(app, LOCAL + "/", { ...browser, cookie })).text()).not.toContain("notes web link");
  } finally {
    app.stop();
  }

  // An app says which of its addresses anyone may ask for; its routes hear of no other.
  asked = 0;
  const open1 = await open(notes({ ...own, anyone: (req: Request) => new URL(req.url).pathname === "/open" }), tmpHome());
  try {
    expect(await (await get(open1, LOCAL + "/open", browser)).text()).toBe("nobody");
    expect((await get(open1, LOCAL + "/album/7")).status).toBe(401);
    expect(asked).toBe(1);
  } finally {
    open1.stop();
  }

  // On a tailnet there is nothing to sign in with: someone Tailscale does not name is told so, and refused.
  asked = 0;
  const net = "https://notes.example.ts.net";
  const tailnet = await open(notes(own), tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n'));
  try {
    for (const path of ["/", "/album/7"]) {
      const told = await get(tailnet, net + path, { ...browser, host: "notes.example.ts.net" });
      expect(told.status).toBe(401);
      expect(await told.text()).toContain("signed in to Tailscale as a person");
    }
    expect((await get(tailnet, net + "/album/7", { host: "notes.example.ts.net" })).status).toBe(401);
    expect(asked).toBe(0);
    expect(await (await get(tailnet, net + "/album/7", { ...browser, host: "notes.example.ts.net", "tailscale-user-login": "ada@example.net" })).text()).toBe("ada@example.net");
  } finally {
    tailnet.stop();
  }

  // An app that says who is asking itself is asked about everyone, as before.
  const itsOwn = await open(notes({ ...own, identify: () => null }), tmpHome());
  try {
    expect(await (await get(itsOwn, LOCAL + "/album/7", browser)).text()).toBe("nobody");
  } finally {
    itsOwn.stop();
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
    expect(guy.result.administration).toBeUndefined();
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

test("an app is told where its installation is and who administers it, by the rule the kit itself goes by", () => {
  const photos = { name: "photos", port: 4900 };
  expect(installation(photos, tmpHome())).toEqual({
    address: "http://127.0.0.1:4901",
    administrator: installer(),
    installer: installer(),
    provider: "Sign-in link",
    network: { mode: "local", host: null },
    ports: { core: 4900, page: 4901 },
  });
  // On a tailnet it has the name it was given there, and the administrator the network command wrote.
  const tailnet = tmpHome('[page]\nport = 4950\n[network]\nmode = "tailscale"\nhost = "photos.example.ts.net"\n[admin]\nlogin = "Ada@Example.net"\n');
  expect(installation(photos, tailnet)).toMatchObject({ address: "https://photos.example.ts.net", administrator: "ada@example.net", provider: "Tailscale", ports: { core: 4900, page: 4950 } });
  // A tailnet that is not set up yet has no name and nobody to administer it: the installer has no login there.
  expect(installation(photos, tmpHome('[network]\nmode = "tailscale"\n'))).toMatchObject({ address: "http://127.0.0.1:4901", administrator: null });
  // Through a tunnel the address is the tunnel's, and the link still signs in the person who installed the app.
  expect(installation(photos, tmpHome('[network]\nmode = "dev-tunnel"\nhost = "photos.example.net"\n'))).toMatchObject({ address: "https://photos.example.net", administrator: installer(), provider: "Sign-in link" });
  // An app that says who is looking itself has no installer to fall back on, and names its own administrator.
  expect(installation({ ...photos, identify: () => null }, tmpHome())).toMatchObject({ administrator: null, provider: null });
  expect(installation({ ...photos, identify: () => null, permissions: { admin: "root" } }, tmpHome())).toMatchObject({ administrator: "root" });
  // A port left to the system is no address to give out.
  expect(installation({ name: "photos", port: 0 }, tmpHome()).address).toBeNull();
});

test("an app with permissions that names no address, administrator or provider has the installation's", async () => {
  const host = "https://notes.example.ts.net";
  const as = { "tailscale-user-login": "ada@example.net", host: "notes.example.ts.net" };
  const app = await open(notes({ permissions }), tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n[admin]\nlogin = "ada@example.net"\n'));
  try {
    expect(app.core.address).toBe(host);
    expect(app.core.administrator).toBe("ada@example.net");
    const seen = await (await app.fetch(rpc(host, "admin.inspect", as))).json();
    expect(seen.result).toMatchObject({ provider: "Tailscale", administrator: "ada@example.net", origin: host });
    // Connected apps are approved at that address, and Administration answers there and nowhere else.
    const said = await (await app.fetch(new Request(`${host}/.well-known/oauth-authorization-server`, { headers: as }))).json();
    expect(said.issuer).toBe(host);
    expect((await app.fetch(new Request(`${host}/admin`, { headers: as }))).status).toBe(200);
    expect((await app.fetch(new Request("https://other.example.net/admin", { headers: { ...as, host: "other.example.net" } }))).status).toBe(403);
  } finally {
    app.stop();
  }
  // What the app names itself is kept.
  const named = await open(notes({ identify: () => ({ id: "root", role: "member" }), permissions: { ...permissions, admin: "root", provider: "Trusted proxy", origin: "https://notes.example.net/notes" } }), tmpHome());
  try {
    expect(named.core.access.origin).toBe("https://notes.example.net/notes");
    expect(named.core.access.spec).toMatchObject({ admin: "root", provider: "Trusted proxy" });
  } finally {
    named.stop();
  }
  // An app that declares no permissions has no connected apps, wherever it is.
  const plain = await open(notes(), tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n[admin]\nlogin = "ada@example.net"\n'));
  try {
    expect(plain.core.access.origin).toBeUndefined();
  } finally {
    plain.stop();
  }
});

test("the core's address is the same from the moment it is built, and is the page's port when whoever builds it knows that", async () => {
  const seen: (string | null)[] = [];
  const def = notes({ port: 4900, permissions, started: (core) => void seen.push(core.address) });
  // An app's tests open it with nothing listening: on this computer alone it has no address to give out.
  const opened = await open(def, tmpHome());
  expect([...seen, opened.core.address, opened.core.access.origin]).toEqual([null, null, undefined]);
  opened.stop();
  // Served, it is the port it is about to listen on, and one the system picks is none to give out.
  const built = (page?: number) => {
    const core = new Core(def, tmpHome(), undefined, undefined, page);
    core.stop();
    return core.address;
  };
  expect([built(4950), built(0), built()]).toEqual(["http://127.0.0.1:4950", null, "http://127.0.0.1:4901"]);
  const home = tmpHome();
  ensureToken(home, "notes");
  const running = await start(def, home, { port: 0 });
  try {
    expect([seen.at(-1), running.core.address]).toEqual([null, null]);
  } finally {
    running.stop();
  }
});

test("an app that signs people in itself is reached in a way the kit does not know, and keeps what it had", async () => {
  // Behind a proxy of its own, with permissions and no address named: Administration answers under any name,
  // and there are no connected apps, as before the kit could fill an address in.
  const app = await open(notes({ identify: () => ({ id: "root", role: "member" }), permissions: { ...permissions, admin: "root" } }), tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n'));
  try {
    expect(app.core.access.origin).toBeUndefined();
    expect(app.core.access.spec.provider).toBe("The app's own sign-in");
    expect((await app.fetch(new Request("https://notes.example.net/admin"))).status).toBe(200);
    expect((await app.fetch(new Request("https://notes.example.net/.well-known/oauth-authorization-server"))).status).toBe(404);
  } finally {
    app.stop();
  }
});

test("an app's resources, facts and person are handed where it is and who administers it", async () => {
  const handed: unknown[] = [];
  const app = await open(
    notes({
      permissions: {
        ...permissions,
        resources: (_, at) => [{ id: "notes", label: "Notes", type: "book", members: [at.administrator] }],
        facts: (_db, _caller, _resource, _action, at) => (handed.push(at), { member: true }),
        person: (_, id, at) => ({ id, role: id === at.administrator ? "member" : "guest", data: { at: at.address } }),
      },
    }),
    tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n[admin]\nlogin = "ada@example.net"\n'),
  );
  try {
    expect(app.core.access.resources()).toEqual([{ id: "notes", label: "Notes", type: "book", members: ["ada@example.net"] }]);
    app.core.allowed({ kind: "person", person: { id: "ada@example.net", role: "member" } }, "read", "notes");
    expect(handed).toEqual([{ address: "https://notes.example.ts.net", administrator: "ada@example.net" }]);
    expect(app.core.access.person("ada@example.net")).toEqual({ id: "ada@example.net", role: "member", data: { at: "https://notes.example.ts.net" } });
    expect(app.core.access.person("guy@example.net")).toMatchObject({ role: "guest" });
  } finally {
    app.stop();
  }
});

test("the person who installed the app is one person, however they come in", async () => {
  const me = installer();
  const said = (app: { fetch(req: Request): Promise<Response> }, address: string, headers: Record<string, string>) =>
    app.fetch(rpc(address, "me", headers)).then((r) => r.json()).then((j) => j.result);
  const linked = async (app: Awaited<ReturnType<typeof open>>) => {
    const key = makeLink(app.core.home, LOCAL).split("#")[1]!;
    return cookieOf(await app.fetch(new Request(`${LOCAL}/_login`, { method: "POST", headers: { origin: LOCAL }, body: key })));
  };

  // Installed on this computer, then put on a tailnet: the id stays the one it had, and their login is one more name.
  const home = tmpHome();
  expect(ensureInstaller(home)).toEqual({ id: me, names: [me] });
  expect(ensureInstaller(home, " Ada@Example.net ")).toEqual({ id: me, names: [me, "ada@example.net"] });
  setConfig(home, "admin", "login", "ada@example.net");
  setConfig(home, "network", "mode", "tailscale");
  setConfig(home, "network", "host", "notes.example.ts.net");
  // The administrator's login being written afterwards changes nothing: the id is written once.
  expect(ensureInstaller(home)).toEqual({ id: me, names: [me, "ada@example.net"] });
  expect(installation({ name: "notes", port: 4900 }, home)).toMatchObject({ administrator: me, installer: me });
  const tailnet = "https://notes.example.ts.net";
  const as = (login: string) => ({ "tailscale-user-login": login, host: "notes.example.ts.net" });
  let app = await open(notes(), home);
  try {
    expect(await said(app, tailnet, as("Ada@example.net"))).toMatchObject({ id: me, administrator: true });
    // Anybody else on the tailnet is who Tailscale says they are.
    const guy = await said(app, tailnet, as("guy@example.net"));
    expect(guy).toMatchObject({ id: "guy@example.net" });
    expect(guy.administrator).toBeUndefined();
  } finally {
    app.stop();
  }
  // And back on this computer alone, the link signs in that same person.
  setConfig(home, "network", "mode", "local");
  app = await open(notes(), home);
  try {
    expect(await said(app, LOCAL, { cookie: await linked(app) })).toMatchObject({ id: me, administrator: true });
  } finally {
    app.stop();
  }

  // A home from before this, already on a tailnet: what is theirs is filed under their login there, so that is the id.
  const before = tmpHome('[admin]\nlogin = "ada@example.net"\n');
  expect(installerOf(loadConfig(before).values)).toEqual({ id: "ada@example.net", names: ["ada@example.net", me] });
  app = await open(notes(), before);
  try {
    expect(await said(app, LOCAL, { cookie: await linked(app) })).toMatchObject({ id: "ada@example.net", administrator: true });
  } finally {
    app.stop();
  }

  // What config.toml says wins, and a name is matched whatever its case.
  const who = installerOf({ installer: { id: "Ada", names: ["ADA@example.net"] }, admin: { login: "someone@else.net" } });
  expect(who).toEqual({ id: "ada", names: ["ada", "ada@example.net"] });
  expect(asInstaller(who, "Ada@Example.net")).toBe("ada");
  expect(asInstaller(who, "guy@example.net")).toBe("guy@example.net");
  // An app that says who is looking itself has its own names: the installer's are not read into them.
  const own = tmpHome(`[installer]\nid = "${me}"\nnames = ["${me}", "root"]\n`);
  expect(installation({ name: "notes", port: 4900, identify: () => null, permissions: { admin: "root" } }, own).administrator).toBe("root");
});

/** What a command says, line by line, on either output. */
function heard() {
  const said: string[] = [];
  return { said, io: { out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) } };
}

// A computer that cannot be asked for anything but what it is: a command that was not refused fails here,
// and makes no device, fetches no release and starts nothing on the computer the tests run on.
const nowhere = new Proxy({ platform: "linux" } as Sys, {
  get: (known, key) => {
    if (key in known) return known[key as keyof Sys];
    throw new Error(`the system was asked for ${String(key)}`);
  },
});

/** The way out of a home whose settings cannot be used: what still runs there. */
const NEED_NO_SETTING = [["help"], ["version"], ["setup"], ["startup"], ["_facts"], ["stop"]];

test("nothing is done in a home whose config.toml cannot be read, and what is wrong in the file is said", async () => {
  // A line that is not TOML, in a home on ports of its own: read as empty, it would be the app's usual ports.
  const broken = '[core]\nport = 4990\n\n[network\nmode = "tailscale"\n';
  const home = tmpHome(broken);
  ensureToken(home, "notes");
  const file = join(home, "config.toml");
  const ran: string[] = [];
  const notes: AppDef = {
    name: "notes",
    port: 4900,
    methods: { "note.list": method({ about: "The notes.", run: () => [] }) },
    commands: { tidy: { about: "Tidy the home.", run: () => ran.push("tidy") } },
  };
  const { said, io } = heard();
  const cli = (...args: string[]) => run(notes, args, io, { home }, nowhere);
  const refused = async (...args: string[]) => {
    said.length = 0;
    expect(await cli(...args)).toBe(1);
    expect(said).toEqual([expect.stringContaining(`${file} cannot be read, so nothing was done (`)]);
    expect(said[0]).toContain("Expected ']'");
  };

  // An app is never stopped by asking: it is told there is no address to give out and no administrator, and why.
  expect(loadConfig(home)).toEqual({ values: {}, problem: expect.stringContaining("config.toml could not be read: ") });
  expect(installation(notes, home)).toMatchObject({ address: null, administrator: null });
  expect(installation({ ...notes, identify: () => null, permissions: { admin: "root" } }, home).administrator).toBeNull();
  expect(() => ensureInstaller(home)).toThrow("cannot be read");

  // No core is started, with a port or without one: the store is not even made.
  await refused("serve");
  await expect(start(notes, home, { port: 0 })).rejects.toThrow("cannot be read");
  await expect(open(notes, home)).rejects.toThrow("cannot be read");
  expect(existsSync(paths(home, "notes").db)).toBe(false);

  // No core is asked anything, from the command line or from code: whatever answers on the app's usual ports
  // is another installation.
  await refused("note", "list");
  await refused("about");
  await refused("web", "link");
  await refused("web", "sessions");
  await refused("mcp");
  await expect(call(notes, "note.list", {}, { home })).rejects.toThrow("cannot be read");
  expect(() => events(notes, { home })).toThrow("cannot be read");

  // The app's own commands are refused as the kit's are: none works on settings read as empty.
  await refused("tidy");
  expect(ran).toEqual([]);

  // Nothing is installed, gone back to, started, restarted or put on a network.
  mkdirSync(join(home, "app", "src"), { recursive: true });
  writeFileSync(join(home, "app", "src", "main.ts"), "");
  mkdirSync(join(home, "app.previous"));
  for (const args of [["install"], ["install", "--plan"], ["install", "release"], ["rollback"], ["start"], ["restart"], ["network"], ["network", "local"], ["network", "tailscale"]]) await refused(...args);
  expect(readFileSync(file, "utf8")).toBe(broken);
  expect(existsSync(join(home, "tailnet"))).toBe(false);

  // What needs no setting still runs: the way out is not closed too.
  for (const args of NEED_NO_SETTING) expect(await cli(...args)).toBe(0);
  expect(said.at(-1)).toBe("notes is not running.");

  // Something in the file's place that cannot be opened is no more an empty file than one that is not TOML.
  const folder = tmpHome();
  ensureToken(folder, "notes");
  mkdirSync(join(folder, "config.toml"));
  expect(loadConfig(folder).problem).not.toBeNull();
  said.length = 0;
  expect(await run(notes, ["about"], io, { home: folder }, nowhere)).toBe(1);
  expect(said).toEqual([expect.stringContaining(`${join(folder, "config.toml")} cannot be read, so nothing was done (`)]);
  // Nor is a link to a file that is gone. Where this account may not make a link, there is none to try.
  const linked = tmpHome();
  const made = (() => {
    try {
      symlinkSync(join(linked, "gone.toml"), join(linked, "config.toml"));
      return true;
    } catch {
      return false;
    }
  })();
  if (made) expect(() => ensureInstaller(linked)).toThrow("cannot be read");

  // Put right, the home is the one it says it is.
  writeFileSync(file, '[core]\nport = 4990\n');
  expect(installation(notes, home)).toMatchObject({ address: "http://127.0.0.1:4991", ports: { core: 4990, page: 4991 } });
});

test("an app's own section that is wrong is refused as a file that cannot be read is", async () => {
  const broken = '[core]\nport = 4990\n\n[notes]\nfolders = "one"\n';
  const home = tmpHome(broken);
  ensureToken(home, "notes");
  const file = join(home, "config.toml");
  const ran: string[] = [];
  const notes: AppDef = {
    name: "notes",
    port: 4900,
    methods: { "note.list": method({ about: "The notes.", run: () => [] }) },
    commands: { tidy: { about: "Tidy the home.", run: () => ran.push("tidy") && 0 } },
    // Said over two lines, as a validator's words can be.
    configProblem: (config) => (Array.isArray((config.notes as { folders?: unknown } | undefined)?.folders ?? []) ? null : "`[notes] folders`\n  takes a list"),
  };
  const refusal = `${file} is wrong, so nothing was done (\`[notes] folders\` takes a list). Put the file right, then run this again.`;
  const { said, io } = heard();
  const cli = (...args: string[]) => run(notes, args, io, { home }, nowhere);

  for (const args of [["serve"], ["note", "list"], ["about"], ["mcp"], ["web", "link"], ["tidy"], ["install"], ["install", "--plan"], ["rollback"], ["start"], ["restart"], ["network", "local"]]) {
    said.length = 0;
    expect(await cli(...args)).toBe(1);
    expect(said).toEqual([refusal]);
  }
  expect(ran).toEqual([]);

  // From code as well, and before the store is made.
  await expect(start(notes, home, { port: 0 })).rejects.toThrow(refusal);
  await expect(open(notes, home)).rejects.toThrow(refusal);
  await expect(call(notes, "note.list", {}, { home })).rejects.toThrow(refusal);
  expect(() => events(notes, { home })).toThrow(refusal);
  expect(existsSync(paths(home, "notes").db)).toBe(false);
  expect(readFileSync(file, "utf8")).toBe(broken);

  // The way out stays open, and the kit's own sections are still read.
  for (const args of NEED_NO_SETTING) expect(await cli(...args)).toBe(0);
  expect(installation(notes, home).address).toBe("http://127.0.0.1:4991");

  // A file that cannot be read is said to be that, and the app is not asked about it.
  writeFileSync(file, "[notes\n");
  await expect(open({ ...notes, configProblem: () => { throw new Error("asked"); } }, home)).rejects.toThrow("cannot be read");

  // Put right, the app's own command runs.
  writeFileSync(file, '[notes]\nfolders = ["one"]\n');
  expect(await cli("tidy")).toBe(0);
  expect(ran).toEqual(["tidy"]);
});

/** Notes with a setting kept to the administrator, and one an agent may read as well. */
const kept = (): AppDef => {
  const folder = method({ about: "Where files are kept.", who: ["administrator"], run: () => "kept" });
  const both = method({ about: "The schedule.", who: ["administrator", "agent"], run: () => "weekly" });
  return notes({ methods: { ...notes().methods, "folder.show": folder, "schedule.show": both } });
};
const onTailnet = (login: string) => ({ "tailscale-user-login": login, host: "notes.example.ts.net" });

test('a method with "administrator" in who is the administrator\'s and the owner\'s, and the catalog says so', async () => {
  const app = await open(kept(), tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n[admin]\nlogin = "ada@example.net"\n'));
  const host = "https://notes.example.ts.net";
  const as = onTailnet;
  const person = (id: string, more: object = {}): Caller => ({ kind: "person", person: { id, role: "member" }, ...more });
  try {
    expect((await (await app.fetch(rpc(host, "folder.show", as("ada@example.net")))).json()).result).toBe("kept");
    expect((await (await app.fetch(rpc(host, "folder.show", as("guy@example.net")))).json()).error.code).toBe("forbidden");
    expect(await app.core.call(OWNER, "folder.show", {})).toBe("kept");
    await expect(app.core.call({ kind: "agent", name: "helper" }, "folder.show", {})).rejects.toMatchObject({ code: "forbidden" });
    expect(await app.core.call({ kind: "agent", name: "helper" }, "schedule.show", {})).toBe("weekly");
    // Not by the word as a role, and not through a connected app acting for the administrator.
    await expect(app.core.call({ kind: "person", person: { id: "guy@example.net", role: "administrator" } }, "folder.show", {})).rejects.toMatchObject({ code: "forbidden" });
    await expect(app.core.call(person("ada@example.net", { grant: "g1" }), "folder.show", {})).rejects.toMatchObject({ code: "forbidden" });
    // What the member may call is as before.
    expect((await (await app.fetch(rpc(host, "note.list", as("guy@example.net")))).json()).result).toEqual([]);
    const seen = (await app.core.call(person("ada@example.net"), "admin.inspect", {})) as { methods: { name: string; who: string[] }[] };
    const who = (name: string) => seen.methods.find((m) => m.name === name)?.who;
    expect(who("folder.show")).toEqual(["administrator"]);
    expect(who("admin.change")).toEqual(["administrator"]);
  } finally {
    app.stop();
  }
});

test("with no administrator named, a method kept to the administrator is the owner's alone", async () => {
  const unnamed = await open(kept(), tmpHome('[network]\nmode = "tailscale"\n'));
  try {
    expect((await (await unnamed.fetch(rpc("https://notes.example.ts.net", "folder.show", onTailnet("ada@example.net")))).json()).error.code).toBe("forbidden");
    expect(await unnamed.core.call(OWNER, "folder.show", {})).toBe("kept");
  } finally {
    unnamed.stop();
  }
});

test("an app that says who is looking itself makes nobody the administrator by calling them that", async () => {
  const own = await open({ ...kept(), identify: () => ({ id: "guy@example.net", role: "administrator" }) }, tmpHome('[admin]\nlogin = "ada@example.net"\n'));
  try {
    expect((await own.fetch(rpc(LOCAL, "me"))).status).toBe(401);
  } finally {
    own.stop();
  }
});

test("the administrator is a member: under another role of the app's own, nobody on the page is", async () => {
  const folder = method({ about: "Where files are kept.", who: ["administrator", "editor"], run: ({ caller, access }) => access!.admin(caller) });
  const def = notes({ methods: { "folder.show": folder }, identify: () => ({ id: "ada@example.net", role: "editor" }) });
  const app = await open(def, tmpHome('[admin]\nlogin = "ada@example.net"\n'));
  try {
    // Let in by the role, and not as the administrator.
    expect((await (await app.fetch(rpc(LOCAL, "folder.show"))).json()).result).toBe(false);
    expect((await (await app.fetch(rpc(LOCAL, "admin.inspect"))).json()).error.code).toBe("forbidden");
  } finally {
    app.stop();
  }
});

test("an app is called by its title where people read it, and by its name where a command is typed", async () => {
  const def = notes({ title: "Field <Notes>" });
  const app = await open(def, tmpHome());
  try {
    const page = await (await app.fetch(new Request(`${LOCAL}/_signin`))).text();
    expect(page).toContain("<h1>Sign in to Field &#60;Notes&#62;</h1>");
    expect(page).toContain("On the computer Field &#60;Notes&#62; is installed on, run <code>notes web link</code>");
    expect(app.core.about()).toMatchObject({ name: "notes", title: "Field <Notes>" });
    expect(await app.core.call(OWNER, "status", {})).toMatchObject({ name: "notes", title: "Field <Notes>" });
    expect(await app.core.call(OWNER, "admin.inspect", {})).toMatchObject({ service: "notes", title: "Field <Notes>" });
  } finally {
    app.stop();
  }

  const home = tmpHome();
  const said: string[] = [];
  const cli = (on: AppDef, ...args: string[]) => run(on, args, { out: (s) => void said.push(s), err: (s) => void said.push(s) }, { home });
  await cli(def, "note", "list");
  expect(said.pop()).toBe("Field <Notes> is not set up here. Run `notes install`.");
  await cli(def, "setup");
  expect(said.pop()).toStartWith(`Field <Notes> is set up in ${home}.`);
  expect(said).toEqual([]);
  await cli(def, "stop");
  expect(said.pop()).toBe("Field <Notes> is not running.");
  await cli(def, "stop", "now");
  expect(said.pop()).toBe("Use it as: notes stop");
  await cli(def, "network");
  expect(said.pop()).toStartWith("Field <Notes> is on this computer only");
  // With no title, the name is all there is to call it.
  await cli(notes(), "stop");
  expect(said.pop()).toBe("notes is not running.");
});

test("a program that calls another app is told which of three things keeps it from answering", async () => {
  // It knows the other app by its name only: 0 is a port it does not know.
  const other = { name: "photos", title: "Photo Box", port: 0 };
  const asked = async (home: string) => {
    const refusals = [await call(other, "about", {}, { home }).catch((e) => e), await (async () => events(other, { home }))().catch((e) => e)];
    for (const e of refusals) expect(e).toBeInstanceOf(CliError);
    expect(refusals[1]).toMatchObject({ code: refusals[0].code, message: refusals[0].message });
    return { code: refusals[0].code, message: refusals[0].message };
  };

  const home = tmpHome();
  expect(await asked(home)).toEqual({ code: "not_set_up", message: "Photo Box is not set up here. Run `photos install`." });
  ensureToken(home, "photos");
  expect(await asked(home)).toEqual({ code: "no_port", message: "No port is known for Photo Box: its config.toml names none. Put the port it runs on there, as `port` under `[core]`." });

  // A port the home names, that nothing listens on: one that was free a moment ago.
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const free = probe.port;
  probe.stop(true);
  writeFileSync(join(home, "config.toml"), `[core]\nport = ${free}\n`);
  expect(await asked(home)).toEqual({ code: "not_running", message: "Photo Box is not running. Start it with `photos start`." });
});

test("what a core with an older kit says of itself, with no title, is shown by its name", () => {
  const table = describe(notes());
  expect(table.status!.show!({ name: "notes", version: "2.1.0", started: 0, core: null }, {})).toStartWith("notes 2.1.0 is running");
  expect(table.about!.show!({ name: "notes", version: "2.1.0", kit: "0.14.1", look: null, build: { kind: "source" } }, {})).toStartWith("notes 2.1.0\n");
});

test("a title is one line of text", () => {
  for (const title of ["", "  ", "Field\nNotes", "Notes\u001b[2J"]) expect(() => checkDef(notes({ title }))).toThrow("one line of text");
  expect(() => checkDef(notes({ title: "Félix's Notes" }))).not.toThrow();
});
