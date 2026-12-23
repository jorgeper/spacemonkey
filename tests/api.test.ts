import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type Api, apiOf, breaks, checkApi } from "../src/api.ts";
import { type AppDef, Core } from "../src/core.ts";
import { method, type Table } from "../src/methods.ts";
import { ada, albums, tmpEmptyDir, tmpHome } from "./helpers.ts";

const Album = z.object({ id: z.number().int(), title: z.string(), year: z.number().int().nullable(), kind: z.enum(["trip", "family"]) });

/** A made-up app whose one method says what it takes and what it gives, to be changed a field at a time. */
const app = (methods: Table): AppDef => ({ name: "albums", port: 0, methods });
const create = (more: Partial<Parameters<typeof method>[0]> = {}) =>
  method({
    about: "Make an album.",
    who: ["member", "agent"],
    input: z.object({ title: z.string().min(1), year: z.number().int().optional(), kind: z.enum(["trip", "family"]).optional() }),
    output: Album,
    run: () => ({ id: 1, title: "Trips", year: null, kind: "trip" as const }),
    ...more,
  } as never);
const before = apiOf(app({ "album.create": create() }));
const against = (methods: Table): string[] => breaks(before, apiOf(app(methods)));

test("an app's API is every method, the kit's own included, with who may call it and what it takes and gives", () => {
  const api = apiOf(albums);
  expect(Object.keys(api.methods)).toEqual([...Object.keys(api.methods)].sort());
  expect(api.methods["album.create"]).toMatchObject({ about: "Make an album.", who: ["agent", "member"], tool: "album_create" });
  expect(api.methods["album.create"]!.input.required).toEqual(["title"]);
  expect(api.methods["album.delete"]).toMatchObject({ who: [] });
  expect(api.methods["album.delete"]!.tool).toBeUndefined();
  expect(api.methods["token.create"]).toBeDefined();
  expect(before.methods["album.create"]!.output).toMatchObject({ type: "object", required: ["id", "title", "year", "kind"] });
});

test("an API that only grew breaks nothing", () => {
  expect(against({ "album.create": create() })).toEqual([]);
  expect(
    against({
      "album.create": create({
        about: "Make one.",
        who: ["member", "agent", "guest"],
        input: z.object({ title: z.string().min(1).describe("Its title."), year: z.number().optional(), kind: z.enum(["trip", "family", "work"]).optional(), cover: z.string().optional() }),
        output: Album.extend({ cover: z.string().nullable() }),
      }),
      "album.list": method({ about: "The albums.", who: ["*"], run: () => [] }),
    }),
  ).toEqual([]);
  // Anyone who got in is every role there was.
  expect(against({ "album.create": create({ who: ["*"] }) })).toEqual([]);
});

test("a method that went away, closed to a role, or with another tool name breaks its callers", () => {
  expect(against({})).toEqual(["album.create is gone."]);
  expect(against({ "album.create": create({ who: ["agent"] }) })).toEqual(['album.create: "member" may no longer call it.']);
  // Kept to the administrator, a method is closed to every other member; the file says who it is for.
  expect(against({ "album.create": create({ who: ["administrator", "agent"] }) })).toEqual(['album.create: "member" may no longer call it.']);
  const kept = apiOf(app({ "album.create": create({ who: ["administrator"] }) }));
  expect(kept.methods["album.create"]!.who).toEqual(["administrator"]);
  expect(kept.methods["admin.change"]!.who).toEqual(["administrator"]);
  expect(breaks(kept, apiOf(app({ "album.create": create({ who: ["agent"] }) })))).toEqual(["album.create: the administrator may no longer call it."]);
  // Opened to members, it is still the administrator's, who is one of them.
  expect(breaks(kept, apiOf(app({ "album.create": create({ who: ["member"] }) })))).toEqual([]);
  expect(against({ "album.create": create({ tool: "make_album" }) })).toEqual(['album.create: its tool was "album_create" and is now "make_album".']);
});

test("an input that asks for more, or takes less, breaks its callers", () => {
  const input = (shape: z.ZodRawShape) => against({ "album.create": create({ input: z.object(shape) }) });
  const was = { title: z.string().min(1), year: z.number().int().optional(), kind: z.enum(["trip", "family"]).optional() };
  expect(input({ ...was, cover: z.string() })).toEqual(['album.create: the input field "cover" must now be given.']);
  expect(input({ ...was, year: z.number().int() })).toEqual(['album.create: the input field "year" must now be given.']);
  expect(input({ title: was.title, kind: was.kind })).toEqual(['album.create: the input field "year" is gone.']);
  expect(input({ ...was, year: z.string().optional() })).toEqual(['album.create: the input field "year" was "integer" and is now "string".']);
  expect(input({ ...was, kind: z.enum(["trip"]).optional() })).toEqual(['album.create: the input field "kind" no longer takes "family".']);
  expect(input({ ...was, title: z.string().min(3) })).toEqual(['album.create: the input field "title" has a tighter minLength.']);
  expect(input({ ...was, title: z.string() })).toEqual([]);
  expect(input({ ...was, title: z.string().min(1).regex(/^[A-Z]/) })).toEqual(['album.create: the input field "title" has a different pattern.']);
});

test("an output that gives less, or another kind of thing, breaks its callers", () => {
  const output = (o: z.ZodType | undefined) => against({ "album.create": create({ output: o }) });
  expect(output(undefined)).toEqual(["album.create: it no longer says what it gives."]);
  expect(output(Album.omit({ year: true }))).toEqual(['album.create: the output field "year" is gone.']);
  expect(output(Album.extend({ title: z.string().optional() }))).toEqual(['album.create: the output field "title" may now be left out.']);
  expect(output(Album.extend({ id: z.string() }))).toEqual(['album.create: the output field "id" was "integer" and is now "string".']);
  expect(output(Album.extend({ kind: z.enum(["trip", "family", "work"]) }))).toEqual(['album.create: the output field "kind" may now be "work".']);
  expect(output(Album.extend({ title: z.string().nullable() }))).toEqual(['album.create: the output field "title" was "string" and is now ["string","null"].']);
  expect(output(Album.extend({ title: z.string().max(10) }))).toEqual([]);
  // What was sometimes nothing and is now always there still fits.
  expect(output(Album.extend({ year: z.number().int() }))).toEqual([]);
});

test("a list's things and a thing inside a thing are looked into", () => {
  const list = (o: z.ZodType) => method({ about: "The albums.", who: ["*"], output: o, run: () => [] });
  const was = apiOf(app({ "album.list": list(z.array(z.object({ id: z.number(), by: z.object({ name: z.string() }) }))) }));
  const is = apiOf(app({ "album.list": list(z.array(z.object({ id: z.number(), by: z.object({}) }))) }));
  expect(breaks(was, is)).toEqual(['album.list: the output field "[].by.name" is gone.']);
});

test("the API file is written once, and after that only when asked", () => {
  const file = join(tmpEmptyDir(), "api.json");
  const first = app({ "album.create": create() });
  expect(checkApi(first, file, undefined)).toEqual([]);
  expect((JSON.parse(readFileSync(file, "utf8")) as Api).methods["album.create"]).toBeDefined();
  expect(checkApi(first, file, undefined)).toEqual([]);

  const grown = app({ "album.create": create(), "album.list": method({ about: "The albums.", run: () => [] }) });
  expect(checkApi(grown, file, undefined)).toEqual([expect.stringContaining("SPACEMONKEY_API=write")]);
  expect((JSON.parse(readFileSync(file, "utf8")) as Api).methods["album.list"]).toBeUndefined();
  expect(checkApi(grown, file, "write")).toEqual([]);
  expect(checkApi(grown, file, undefined)).toEqual([]);

  const broken = app({ "album.list": method({ about: "The albums.", run: () => [] }) });
  expect(checkApi(broken, file, undefined)).toEqual(["album.create is gone.", expect.stringContaining("SPACEMONKEY_API=break")]);
  // "write" keeps a file that only grew, never one that broke.
  expect(checkApi(broken, file, "write")).toEqual(["album.create is gone.", expect.stringContaining("SPACEMONKEY_API=break")]);
  expect(checkApi(broken, file, "break")).toEqual([]);
  expect(checkApi(broken, file, undefined)).toEqual([]);
  expect(existsSync(file)).toBe(true);
});

test("an answer is held to the method's output: what it does not name is left out, and one that does not fit is the method's mistake", async () => {
  const said: { msg: string; error?: unknown }[] = [];
  const out = z.object({ id: z.number(), title: z.string() });
  const core = new Core(
    app({
      "album.one": method({ about: "One.", who: ["member"], output: out, run: () => ({ id: 1, title: "Trips", secret: "hunter2" }) as never }),
      "album.later": method({ about: "One, later.", who: ["member"], output: out, run: async () => ({ id: 2, title: "Family" }) }),
      "album.wrong": method({ about: "Not an album.", who: ["member"], output: out, run: () => ({ id: "hunter2" }) as never }),
      "album.wronglater": method({ about: "Not an album, later.", who: ["member"], output: out, run: async () => ({ id: 3 }) as never }),
      "album.free": method({ about: "Anything.", who: ["member"], run: () => ({ any: "thing" }) }),
    }),
    tmpHome(),
    (msg, more) => void said.push({ msg, ...(more as object) }),
  );
  try {
    expect(await core.call(ada, "album.one", {})).toEqual({ id: 1, title: "Trips" });
    expect(core.callNow(ada, "album.one", {})).toEqual({ id: 1, title: "Trips" });
    expect(await core.call(ada, "album.later", {})).toEqual({ id: 2, title: "Family" });
    expect(await core.call(ada, "album.free", {})).toEqual({ any: "thing" });
    await expect(core.call(ada, "album.wrong", {})).rejects.toMatchObject({ code: "internal" });
    await expect(core.call(ada, "album.wronglater", {})).rejects.toMatchObject({ code: "internal" });
    const failed = said.filter((s) => s.msg === "method failed").map((s) => String((s.error as Error).message));
    expect(failed).toEqual([expect.stringContaining('album.wrong gave an answer its output does not describe at "id"'), expect.stringContaining('at "title"')]);
    expect(failed.join()).not.toContain("hunter2");
  } finally {
    core.stop();
  }
});
