import { afterEach, beforeEach, expect, test } from "bun:test";
import { z } from "zod";
import { Core } from "../src/core.ts";
import { RpcError } from "../src/errors.ts";
import { method } from "../src/methods.ts";
import { ada, AGENT, albums, guest, OWNER, tmpHome } from "./helpers.ts";

let core: Core;
let logged: { msg: string; fields?: Record<string, unknown> }[];

beforeEach(() => {
  logged = [];
  core = new Core(albums, tmpHome("[albums]\ncolour = \"blue\"\n"), (msg, fields) => void logged.push({ msg, fields }));
});
afterEach(() => core.stop());

test("a call runs the method with its checked input, and nothing answers as null", async () => {
  expect(await core.call(ada, "album.create", { title: "Trips", year: 2026 })).toEqual({ id: 1, title: "Trips", year: 2026 });
  expect(await core.call(guest, "album.list", {})).toEqual([{ id: 1, title: "Trips", year: 2026 }]);
  await expect(core.call(ada, "album.create", { title: "Trips" })).rejects.toMatchObject({ code: "taken" });
  await expect(core.call(guest, "album.create", { title: "Mine" })).rejects.toMatchObject({ code: "forbidden" });
});

test("something unexpected is logged and the caller is told nothing of it", async () => {
  const e = (await core.call(ada, "album.break", {}).catch((x) => x)) as Error;
  expect(e).toMatchObject({ code: "internal" });
  expect(e.message).not.toContain("hunter2");
  expect(logged[0]).toMatchObject({ msg: "method failed", fields: { method: "album.break" } });
});

test("each call is one log line: the method, who called and how it went, never its parameters", async () => {
  await core.call(ada, "album.create", { title: "Secret trip" });
  await core.call(guest, "album.create", { title: "Mine" }).catch(() => {});
  core.callNow(OWNER, "album.list", {});
  const calls = logged.filter((l) => l.msg === "call").map((l) => l.fields);
  expect(calls).toEqual([
    { method: "album.create", as: "person", person: "ada@example.net", role: "member", ok: true },
    { method: "album.create", as: "person", person: "guy@example.net", role: "guest", ok: false, code: "forbidden" },
    { method: "album.list", as: "owner", ok: true },
  ]);
  expect(JSON.stringify(logged)).not.toContain("Secret trip");
});

test("a sentence for parameters that are not what a method takes ends as a sentence does", async () => {
  const e = (await core.call(ada, "album.create", { title: 5 }).catch((x) => x)) as Error;
  expect(e).toMatchObject({ code: "invalid" });
  expect(e.message).toMatch(/^The field "title": .*\.$/);
});

test("events go out once a method has returned, to everyone or to one person; a method that throws sends none", async () => {
  const owner: object[] = [];
  const hers: object[] = [];
  const his: object[] = [];
  core.subscribe(OWNER, (e) => owner.push(e));
  core.subscribe(ada, (e) => hers.push(e));
  core.subscribe(guest, (e) => his.push(e));
  await core.call(ada, "album.create", { title: "Trips" });
  expect(owner).toEqual([{ type: "album", album: { id: 1, title: "Trips", year: null } }]);
  expect(hers).toEqual([...owner, { type: "yours", title: "Trips" }]);
  expect(his).toEqual(owner);
  await core.call(OWNER, "album.delete", { id: 99 }).catch(() => {});
  expect(owner).toHaveLength(1);
});

test("an agent never listens, and a listener that throws is dropped while the others still hear", async () => {
  expect(() => core.subscribe(AGENT, () => {})).toThrow(expect.objectContaining({ code: "forbidden" }));
  let ended = false;
  const heard: object[] = [];
  core.subscribe(ada, () => { throw new Error("gone"); }, () => (ended = true));
  core.subscribe(OWNER, (e) => heard.push(e));
  await core.call(ada, "album.create", { title: "Trips" });
  expect(ended).toBe(true);
  expect(heard).toHaveLength(1);
});

test("every app has me, status and tokens; a token is an agent, held to what agents may call", async () => {
  expect(await core.call(ada, "me", {})).toEqual({ kind: "person", id: "ada@example.net", role: "member", name: "Ada" });
  expect(await core.call(OWNER, "me", {})).toEqual({ kind: "owner" });
  // This core has no port (the app's is 0, any free one, and nothing listens), so there is no address to say.
  expect(await core.call(AGENT, "status", {})).toMatchObject({ name: "albums", version: "1.2.3", core: null });
  expect(core.coreAddress).toBeNull();
  await expect(core.call(ada, "status", {})).rejects.toMatchObject({ code: "forbidden" });
  await expect(core.call(AGENT, "token.create", { name: "more" })).rejects.toMatchObject({ code: "forbidden" });
  const { token } = (await core.call(OWNER, "token.create", { name: "helper" })) as { token: string };
  expect(core.agentFor(token)).toEqual({ kind: "agent", name: "helper" });
  expect(core.agentFor("sm_nothing")).toBeNull();
  await core.call(OWNER, "token.revoke", { name: "helper" });
  expect(core.agentFor(token)).toBeNull();
});

test("the core's address is its port on this computer: the one it is told, else config.toml's", () => {
  const told = new Core(albums, tmpHome("[core]\nport = 4100\n"), undefined, undefined, null, 4900);
  const read = new Core(albums, tmpHome("[core]\nport = 4100\n"));
  const none = new Core(albums, tmpHome("[core]\nport = 4100\n"), undefined, undefined, null, null);
  try {
    expect(told.coreAddress).toBe("http://127.0.0.1:4900");
    expect(read.coreAddress).toBe("http://127.0.0.1:4100");
    expect(none.coreAddress).toBeNull();
  } finally {
    for (const c of [told, read, none]) c.stop();
  }
  // The environment comes before config.toml, as it does for the port itself.
  process.env.ALBUMS_PORT = "4321";
  try {
    const named = new Core(albums, tmpHome("[core]\nport = 4100\n"));
    expect(named.coreAddress).toBe("http://127.0.0.1:4321");
    named.stop();
  } finally {
    delete process.env.ALBUMS_PORT;
  }
});

test("a method is given the app's own part of config.toml", () => {
  expect(core.config).toEqual({ albums: { colour: "blue" } });
});

test("a method can end connections after its events, and the core can end them at once", async () => {
  const seen: string[] = [];
  const def = {
    ...albums,
    methods: {
      ...albums.methods,
      "album.close": method({
        about: "Says goodbye to Ada, then ends her connections.",
        changes: true,
        run({ emit, end }) {
          emit({ type: "bye" });
          end((c) => c.kind === "person" && c.person.id === "ada@example.net");
          emit({ type: "after" });
        },
      }),
    },
  };
  const c = new Core(def, tmpHome());
  c.subscribe(ada, (e) => seen.push(`ada ${(e as { type: string }).type}`), () => seen.push("ada ended"));
  c.subscribe(guest, (e) => seen.push(`guest ${(e as { type: string }).type}`), () => seen.push("guest ended"));
  await c.call(OWNER, "album.close", {});
  expect(seen).toEqual(["ada bye", "guest bye", "ada ended", "guest after"]);
  c.end((caller) => caller.kind === "person");
  expect(seen.at(-1)).toBe("guest ended");
  c.stop();
});

test("a new connection hears the app's hello first, and a hello that throws refuses it", async () => {
  const c = new Core(
    {
      ...albums,
      hello: (caller) => {
        if (caller.kind === "person" && caller.person.role === "guest") throw new RpcError("forbidden", "no");
        return { type: "hello", kind: caller.kind };
      },
    },
    tmpHome(),
  );
  const got: object[] = [];
  c.subscribe(ada, (e) => got.push(e));
  await c.call(ada, "album.create", { title: "Trips" });
  expect(got[0]).toEqual({ type: "hello", kind: "person" });
  expect(got).toHaveLength(3);
  expect(() => c.subscribe(guest, () => {})).toThrow("You may not listen.");
  c.stop();
});

test("an app whose owner is one of its people says so, and the owner's connections hear that person's events", async () => {
  const c = new Core({ ...albums, personOf: (caller) => (caller.kind === "owner" ? "ada@example.net" : caller.kind === "person" ? caller.person.id : null) }, tmpHome());
  const owner: object[] = [];
  c.subscribe(OWNER, (e) => owner.push(e));
  await c.call(ada, "album.create", { title: "Trips" });
  expect(owner).toContainEqual({ type: "yours", title: "Trips" });
  c.stop();
});

test("a method can run another as the same caller, checked as theirs, and its events go out with the call's", async () => {
  const c = new Core(
    {
      ...albums,
      methods: {
        ...albums.methods,
        "album.copy": method({
          about: "Makes an album through album.create, as whoever asked.",
          who: ["member", "guest"],
          changes: true,
          input: z.object({ title: z.string() }),
          run: ({ call }, { title }) => call("album.create", { title }),
        }),
      },
    },
    tmpHome(),
  );
  const got: object[] = [];
  c.subscribe(OWNER, (e) => got.push(e));
  expect(await c.call(ada, "album.copy", { title: "Copy" })).toMatchObject({ title: "Copy" });
  expect(got).toEqual([{ type: "album", album: { id: 1, title: "Copy", year: null } }]);
  await expect(c.call(guest, "album.copy", { title: "No" })).rejects.toMatchObject({ code: "forbidden" });
  c.stop();
});

test("me never gives what the app keeps about a sign-in", async () => {
  const me = await core.call({ kind: "person", person: { id: "ada", role: "member", data: { session: "s1" } } }, "me", {});
  expect(me).toEqual({ kind: "person", id: "ada", role: "member" });
});

test("callNow gives a synchronous method's answer at once, its events sent, and refuses one that is not", async () => {
  const c = new Core(
    { ...albums, refused: (caller, name) => `${caller.kind} may not ${name}.`, methods: { ...albums.methods, "album.later": method({ about: "Answers later.", run: async () => 1 }) } },
    tmpHome(),
    (msg, fields) => void logged.push({ msg, fields }),
  );
  const got: object[] = [];
  c.subscribe(OWNER, (e) => got.push(e));
  expect(c.callNow(ada, "album.create", { title: "Now" })).toMatchObject({ title: "Now" });
  expect(got).toHaveLength(1);
  expect(() => c.callNow(OWNER, "album.later", {})).toThrow("Something went wrong; see the core log.");
  expect(() => c.callNow(guest, "album.delete", { id: 1 })).toThrow("person may not album.delete.");
  c.stop();
});
