import { expect, test } from "bun:test";
import { checkDef } from "../src/core.ts";
import { type Caller, checkTable, inputSchema, mayCall, method, resolve } from "../src/methods.ts";
import { ada, AGENT, albums, guest, OWNER } from "./helpers.ts";

const table = albums.methods;

test("the owner may call everything; anyone else only what a method's who names", () => {
  expect(mayCall(OWNER, undefined)).toBe(true);
  expect(mayCall(ada, undefined)).toBe(false);
  expect(mayCall(AGENT, undefined)).toBe(false);
  expect(mayCall(ada, ["member"])).toBe(true);
  expect(mayCall(guest, ["member"])).toBe(false);
  expect(mayCall(AGENT, ["member"])).toBe(false);
  expect(mayCall(AGENT, ["agent"])).toBe(true);
  expect(mayCall(guest, ["*"])).toBe(true);
});

test('"administrator" in who is for whoever the core says administers the app, and is never a role', () => {
  expect(mayCall(OWNER, ["administrator"])).toBe(true);
  expect(mayCall(ada, ["administrator"])).toBe(false);
  expect(mayCall(ada, ["administrator"], () => true)).toBe(true);
  expect(mayCall(ada, ["administrator"], () => false)).toBe(false);
  expect(mayCall(AGENT, ["administrator"])).toBe(false);
  // Administering the app opens nothing that does not name the administrator.
  expect(mayCall(guest, ["member"], () => true)).toBe(false);
  expect(mayCall(ada, undefined, () => true)).toBe(false);
  // A person whose role is the word itself is not the administrator by that.
  const named: Caller = { kind: "person", person: { id: "eve@example.net", role: "administrator" } };
  expect(mayCall(named, ["administrator"])).toBe(false);
  const settings = { "folder.set": method({ about: "Where files are kept.", who: ["administrator"], run: () => "ok" }) };
  expect(() => resolve(settings, ada, "folder.set", {})).toThrow(expect.objectContaining({ code: "forbidden" }));
  expect(() => resolve(settings, ada, "folder.set", {}, undefined, () => false)).toThrow(expect.objectContaining({ code: "forbidden" }));
  expect(resolve(settings, ada, "folder.set", {}, undefined, (c) => c === ada).method).toBe(settings["folder.set"]);
});

test("a method that is not there is refused like one the caller may not call, and only the owner is told", () => {
  expect(() => resolve(table, ada, "album.nothing", {})).toThrow(expect.objectContaining({ code: "forbidden" }));
  expect(() => resolve(table, ada, "album.delete", { id: 1 })).toThrow(expect.objectContaining({ code: "forbidden" }));
  expect(() => resolve(table, OWNER, "album.nothing", {})).toThrow(expect.objectContaining({ code: "not_found" }));
  expect(() => resolve(table, ada, "constructor", {})).toThrow(expect.objectContaining({ code: "forbidden" }));
  expect(() => resolve(table, OWNER, "__proto__", {})).toThrow(expect.objectContaining({ code: "not_found" }));
});

test("the input is checked, and the refusal names the field", () => {
  expect(resolve(table, ada, "album.create", { title: "Trips", year: 2026, more: 1 }).input).toEqual({ title: "Trips", year: 2026 });
  expect(() => resolve(table, ada, "album.create", { title: 3 })).toThrow(expect.objectContaining({ code: "invalid", message: expect.stringContaining('"title"') }));
  expect(() => resolve(table, ada, "album.create", [])).toThrow(expect.objectContaining({ code: "invalid" }));
  expect(() => resolve(table, ada, "album.create", null)).toThrow(expect.objectContaining({ code: "invalid" }));
});

test("a method's input as a schema, with what is required and each field's sentence", () => {
  const schema = inputSchema(table["album.create"]!);
  expect(schema.type).toBe("object");
  expect(schema.required).toEqual(["title"]);
  expect(schema.properties.title).toMatchObject({ type: "string", description: "The album's title." });
  expect(schema.properties.year!.type).toBe("integer");
  expect(inputSchema(table["album.list"]!)).toMatchObject({ type: "object", properties: {} });
});

test("a name must be lower-case words joined by dots, and not one of the kit's own", () => {
  const m = method({ about: "x", run: () => 1 });
  expect(() => checkTable({ "Album.create": m })).toThrow();
  expect(() => checkTable({ "album create": m })).toThrow();
  expect(() => checkDef({ ...albums, methods: { "token.create": m } })).toThrow("the kit's own");
  expect(() => checkDef({ ...albums, name: "Albums" })).toThrow();
});
