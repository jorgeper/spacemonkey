import { afterEach, beforeEach, expect, test } from "bun:test";
import { Core } from "../src/core.ts";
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
  expect(await core.call(AGENT, "status", {})).toMatchObject({ name: "albums", version: "1.2.3" });
  await expect(core.call(ada, "status", {})).rejects.toMatchObject({ code: "forbidden" });
  await expect(core.call(AGENT, "token.create", { name: "more" })).rejects.toMatchObject({ code: "forbidden" });
  const { token } = (await core.call(OWNER, "token.create", { name: "helper" })) as { token: string };
  expect(core.agentFor(token)).toEqual({ kind: "agent", name: "helper" });
  expect(core.agentFor("sm_nothing")).toBeNull();
  await core.call(OWNER, "token.revoke", { name: "helper" });
  expect(core.agentFor(token)).toBeNull();
});

test("a method is given the app's own part of config.toml", () => {
  expect(core.config).toEqual({ albums: { colour: "blue" } });
});
