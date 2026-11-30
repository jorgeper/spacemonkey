import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Caller, checkApi, Core } from "spacemonkey";
import { def } from "../src/app.ts";
import type { Note } from "../src/methods.ts";

// The methods are tried on the core itself, with no network: a caller, a name, an input.
let home: string;
let core: Core;
const ada: Caller = { kind: "person", person: { id: "ada@example.net", role: "member" } };
const agent: Caller = { kind: "agent", name: "helper" };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "__name__-"));
  core = new Core(def, home);
});
afterEach(() => {
  core.stop();
  rmSync(home, { recursive: true, force: true });
});

test("a note that is added is listed, newest first", async () => {
  await core.call(ada, "note.add", { text: "milk" });
  await core.call(ada, "note.add", { text: "eggs" });
  const notes = (await core.call(ada, "note.list", {})) as Note[];
  expect(notes.map((n) => n.text)).toEqual(["eggs", "milk"]);
  expect(notes[0]!.by).toBe("ada@example.net");
});

test("an agent can add a note and cannot remove one", async () => {
  const note = (await core.call(agent, "note.add", { text: "from an agent" })) as Note;
  await expect(core.call(agent, "note.remove", { id: note.id })).rejects.toMatchObject({ code: "forbidden" });
  await core.call(ada, "note.remove", { id: note.id });
  expect(await core.call(ada, "note.list", {})).toEqual([]);
});

test("an empty note is refused", async () => {
  await expect(core.call(ada, "note.add", { text: "  " })).rejects.toMatchObject({ code: "invalid" });
});

// `api.json` is the API this app has given out. A method added, or a field that may be left out, is kept
// with `SPACEMONKEY_API=write bun test`; anything that would stop a caller working fails here, and is kept
// only with `SPACEMONKEY_API=break bun test`, when it is meant.
test("the API only grows: whatever was written against it still works", () => {
  expect(checkApi(def, join(import.meta.dir, "..", "api.json"))).toEqual([]);
});
