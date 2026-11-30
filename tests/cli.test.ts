import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, run } from "../src/cli.ts";
import { ownerToken } from "../src/home.ts";
import { serveStdio, toolsOf } from "../src/mcp.ts";
import { inputSchema } from "../src/methods.ts";
import { type Running, start } from "../src/serve.ts";
import { describe } from "../src/core.ts";
import { albums, albumsHome, tmpEmptyDir } from "./helpers.ts";
import { Readable } from "node:stream";

const create = inputSchema(albums.methods["album.create"]!);

test("words fill the required fields, and each field is a flag", () => {
  expect(parseArgs(create, ["Trips"])).toEqual({ title: "Trips" });
  expect(parseArgs(create, ["--title", "Trips", "--year", "2026"])).toEqual({ title: "Trips", year: 2026 });
  expect(parseArgs(create, ["--year=2026", "Trips", "--shared"])).toEqual({ title: "Trips", year: 2026, shared: true });
  expect(parseArgs(create, ["Trips", "--no-shared", "--tags", "sea", "--tags", "sun"])).toEqual({ title: "Trips", shared: false, tags: ["sea", "sun"] });
  expect(parseArgs(create, ["--json", '{"title":"Trips","year":1}'])).toEqual({ title: "Trips", year: 1 });
});

test("a command used wrongly says how, and exits 2", () => {
  for (const args of [["Trips", "More"], ["--nothing", "x"], ["Trips", "--year", "soon"], ["Trips", "--year"], ["--json", "[]"]]) {
    expect(() => parseArgs(create, args)).toThrow(expect.objectContaining({ exit: 2 }));
  }
});

let app: Running;
let home: string;
let out: string[];
let err: string[];
const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
const cli = (...args: string[]) => run(albums, args, io, { home, port: app.port });

beforeEach(async () => {
  out = [];
  err = [];
  ({ home } = albumsHome());
  app = await start(albums, home);
});
afterEach(() => app.stop());

test("every method is a command, run by the core that is running", async () => {
  expect(await cli("album", "create", "Trips", "--year", "2026")).toBe(0);
  expect(JSON.parse(out.pop()!)).toEqual({ id: 1, title: "Trips", year: 2026 });
  expect(await cli("album", "list")).toBe(0);
  expect(out.pop()).toBe("Trips"); // the method's own way of showing it
  expect(await cli("status")).toBe(0);
  expect(out.pop()).toStartWith("albums 1.2.3 is running");
});

test("a refusal from the core is its sentence on stderr and exit 1; a wrong command exits 2", async () => {
  await cli("album", "create", "Trips");
  expect(await cli("album", "create", "Trips")).toBe(1);
  expect(err.pop()).toBe("There is already an album called Trips.");
  expect(await cli("album", "nothing")).toBe(2);
  expect(await cli("album", "create")).toBe(1); // the core says what is missing
  expect(err.pop()).toContain('"title"');
});

test("help lists the kit's commands and every method with its fields", async () => {
  expect(await cli("help")).toBe(0);
  const text = out.pop()!;
  for (const part of ["Albums of photos.", "albums serve", "albums album create <title> [--year]", "albums token create <name>", "Make an album."]) expect(text).toContain(part);
  expect(await cli("album", "create", "--help")).toBe(0);
  expect(out.pop()).toContain("The year it is from. (optional)");
});

test("a token made on the command line is printed once and works", async () => {
  expect(await cli("token", "create", "helper")).toBe(0);
  const token = out.pop()!;
  expect(token).toStartWith("sm_");
  expect(app.core.agentFor(token)).toEqual({ kind: "agent", name: "helper" });
  expect(await cli("token", "list")).toBe(0);
  expect(out.pop()).toBe("helper");
});

test("with no core running, or no setup, it says what to run", async () => {
  app.stop();
  expect(await cli("album", "list")).toBe(1);
  expect(err.pop()).toBe("albums is not running. Start it with `albums serve`.");
  expect(await run(albums, ["album", "list"], io, { home: tmpEmptyDir() })).toBe(1);
  expect(err.pop()).toContain("albums setup");
});

test("setup makes the home, private to its owner, with the owner's token, and keeps the token when run again", async () => {
  const fresh = join(tmpEmptyDir(), "home");
  expect(await run(albums, ["setup"], io, { home: fresh })).toBe(0);
  expect(statSync(fresh).mode & 0o777).toBe(0o700);
  expect(statSync(join(fresh, ".env")).mode & 0o777).toBe(0o600);
  const token = ownerToken(fresh, "albums");
  expect(token).toHaveLength(43);
  await run(albums, ["setup"], io, { home: fresh });
  expect(ownerToken(fresh, "albums")).toBe(token);
  expect(existsSync(join(fresh, "state"))).toBe(true);
  expect(out.join("\n")).not.toContain(token!);
});

test("MCP over stdio: a line in, a line out, and nothing for a notification or an empty line", async () => {
  const written: any[] = [];
  const calls: [string, object][] = [];
  const lines = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    "",
    "not json",
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "album_create", arguments: { title: "Trips" } } }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "nothing" }),
  ];
  await serveStdio(Readable.from(lines.map((l) => `${l}\n`)), (m) => written.push(m), {
    name: "albums",
    tools: toolsOf(describe(albums)),
    call: async (method, params) => (calls.push([method, params]), { ok: true, result: "made" }),
  });
  expect(written.map((w) => w.id)).toEqual([1, null, 2, 3]);
  expect(written[0].result.protocolVersion).toBe("2025-06-18");
  expect(written[1].error.code).toBe(-32700);
  expect(calls).toEqual([["album.create", { title: "Trips" }]]);
  expect(written[2].result).toEqual({ content: [{ type: "text", text: "made" }], isError: false });
  expect(written[3].error.code).toBe(-32601);
});
