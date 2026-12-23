import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, run } from "../src/cli.ts";
import { call } from "../src/client.ts";
import { ownerToken, setEnv } from "../src/home.ts";
import { serveStdio, toolsOf } from "../src/mcp.ts";
import { inputSchema, method } from "../src/methods.ts";
import { type Running, start } from "../src/serve.ts";
import { type AppDef, type Core, describe } from "../src/core.ts";
import { albums, albumsHome, tmpEmptyDir } from "./helpers.ts";
import { Readable } from "node:stream";
import { z } from "zod";

const create = inputSchema(albums.methods["album.create"]!);

test("words fill the required fields, and each field is a flag", () => {
  expect(parseArgs(create, ["Trips"])).toEqual({ title: "Trips" });
  expect(parseArgs(create, ["--title", "Trips", "--year", "2026"])).toEqual({ title: "Trips", year: 2026 });
  expect(parseArgs(create, ["--year=2026", "Trips", "--shared"])).toEqual({ title: "Trips", year: 2026, shared: true });
  expect(parseArgs(create, ["Trips", "--no-shared", "--tags", "sea", "--tags", "sun"])).toEqual({ title: "Trips", shared: false, tags: ["sea", "sun"] });
  expect(parseArgs(create, ["--params", '{"title":"Trips","year":1}'])).toEqual({ title: "Trips", year: 1 });
});

test("a required yes or no is the word true or false, or its flag", () => {
  const set = inputSchema({ about: "Pause or go on.", input: z.object({ paused: z.boolean(), note: z.string() }), run: () => null });
  expect(parseArgs(set, ["true", "true"])).toEqual({ paused: true, note: "true" });
  expect(parseArgs(set, ["false", "Away"])).toEqual({ paused: false, note: "Away" });
  expect(parseArgs(set, ["--no-paused", "Away"])).toEqual({ paused: false, note: "Away" });
  expect(parseArgs(set, ["Away", "--paused"])).toEqual({ paused: true, note: "Away" });
  expect(() => parseArgs(set, ["maybe", "Away"])).toThrow(expect.objectContaining({ exit: 2, message: "<paused> is true or false." }));
});

test("a yes or no flag given a value takes true or false, and refuses any other word", () => {
  const set = inputSchema({ about: "Pause or go on.", input: z.object({ paused: z.boolean(), note: z.string() }), run: () => null });
  expect(parseArgs(set, ["Away", "--paused=true"])).toEqual({ paused: true, note: "Away" });
  expect(parseArgs(set, ["Away", "--paused=false"])).toEqual({ paused: false, note: "Away" });
  for (const word of ["no", "False", "flase", "yes", "0", ""]) {
    expect(() => parseArgs(set, ["Away", `--paused=${word}`])).toThrow(expect.objectContaining({ exit: 2, message: "<paused> is true or false." }));
  }
  // Without `=`, the flag takes no value: the next word is still a word.
  expect(parseArgs(set, ["--paused", "no"])).toEqual({ paused: true, note: "no" });
});

test("a command used wrongly says how, and exits 2", () => {
  for (const args of [["Trips", "More"], ["--nothing", "x"], ["Trips", "--year", "soon"], ["Trips", "--year"], ["--params", "[]"]]) {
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

test("status says the core's address, in words and as JSON", async () => {
  const address = `http://127.0.0.1:${app.port}`;
  expect(await cli("status")).toBe(0);
  expect(out.pop()!.split("\n")[1]).toBe(`Core: ${address}`);
  expect(await cli("status", "--json")).toBe(0);
  expect(JSON.parse(out.pop()!)).toMatchObject({ name: "albums", core: address });
  expect(app.core.coreAddress).toBe(address);
});

test("an app's own status says the core's address from the core `started` handed it", async () => {
  await app.stop();
  let kept: Core | undefined;
  const def: AppDef = {
    ...albums,
    started: (core) => void (kept = core),
    methods: { ...albums.methods, status: method({ about: "Where the albums are.", who: ["agent"], run: () => ({ core: kept!.coreAddress }) }) },
  };
  app = await start(def, home);
  expect(await run(def, ["status", "--json"], io, { home, port: app.port })).toBe(0);
  expect(JSON.parse(out.pop()!)).toEqual({ core: `http://127.0.0.1:${app.port}` });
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
  expect(err.pop()).toBe("albums is not running. Start it with `albums start`.");
  expect(await run(albums, ["album", "list"], io, { home: tmpEmptyDir() })).toBe(1);
  expect(err.pop()).toBe("albums is not set up here. Run `albums install`.");
});

// Unix mode bits carry no access information on Windows. Read the actual
// rules, including inherited ones, without reading the contents of any file.
function checkPrivateHome(home: string) {
  if (process.platform !== "win32") {
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, ".env")).mode & 0o777).toBe(0o600);
    return;
  }
  const verify = `
    $ErrorActionPreference = "Stop"
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach ($name in ".", ".env", "state", "logs") {
      $acl = Get-Acl -LiteralPath (Join-Path $env:TEST_HOME $name)
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $me -or
          $rules[0].AccessControlType -ne "Allow" -or $rules[0].FileSystemRights -ne "FullControl") { exit 1 }
    }`;
  const shell = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = Bun.spawnSync([shell, "-NoProfile", "-NonInteractive", "-Command", verify], {
    env: { ...process.env, TEST_HOME: home }, timeout: 5000,
  });
  expect(result.exitCode).toBe(0);
}

test("setup makes the home, private to its owner, with the owner's token, and keeps the token when run again", async () => {
  const fresh = join(tmpEmptyDir(), "home");
  expect(await run(albums, ["setup"], io, { home: fresh })).toBe(0);
  checkPrivateHome(fresh);
  const token = ownerToken(fresh, "albums");
  expect(token).toHaveLength(43);
  expect(await run(albums, ["setup"], io, { home: fresh })).toBe(0);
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

/**
 * `albums mcp` run as a program and asked over stdio to make one album, with `inVariable` as the token in its
 * variable when given: how it ended, its answer and what it said.
 */
async function mcpStdio(title: string, inVariable?: string): Promise<{ exit: number; answer: any; said: string }> {
  const { ALBUMS_MCP_TOKEN: _, ...env } = process.env;
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, "fixtures", "mcp-stdio.ts"), home, String(app.port)], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe",
    env: inVariable === undefined ? env : { ...env, ALBUMS_MCP_TOKEN: inVariable },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "album_create", arguments: { title } } })}\n`);
  child.stdin.end();
  const [answer, said, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exit, answer: answer.trim() === "" ? null : JSON.parse(answer), said: said.trim() };
}

test("`mcp` takes its token from the variable, and with none set from the `.env` in the app's home", async () => {
  const { token } = await call<{ token: string }>(albums, "token.create", { name: "helper" }, { home, port: app.port });

  // With no token in either place nothing is served: it says where one goes, and how one is made.
  const none = await mcpStdio("Trips");
  expect(none).toMatchObject({ exit: 1, answer: null });
  expect(none.said).toBe(`Give the access token in ALBUMS_MCP_TOKEN: in the environment, or in ${join(home, ".env")}. Make one with \`albums token create <name>\`.`);

  // In the `.env` in the home, beside the owner's token: the call is made with it, as the agent.
  setEnv(home, "ALBUMS_MCP_TOKEN", token);
  const fromHome = await mcpStdio("Trips");
  expect(fromHome).toMatchObject({ exit: 0, said: "", answer: { id: 1, result: { isError: false } } });
  expect(JSON.parse(fromHome.answer.result.content[0].text)).toEqual({ id: 1, title: "Trips", year: null });

  // The variable comes first when it is set: one the core does not know is not helped out by the file.
  const wrong = await mcpStdio("More", "not-a-token");
  expect(wrong.answer.result.isError).toBe(true);
  expect(wrong.answer.result.content[0].text).toContain("did not accept the token");
  expect(wrong.answer.result.content[0].text).not.toContain("not-a-token");
  const right = await mcpStdio("More", token);
  expect(right.answer.result.isError).toBe(false);
}, 30_000);

test("a method's show is given the input it was called with", async () => {
  const def = { ...albums, methods: { ...albums.methods, "album.create": { ...albums.methods["album.create"]!, show: (r: { id: number }, input: { title: string }) => `Made ${input.title} (${r.id}).` } } };
  expect(await run(def, ["album", "create", "Trips"], io, { home, port: app.port })).toBe(0);
  expect(out.pop()).toBe("Made Trips (1).");
});

test("--json prints the result as JSON, and what is printed can never be a terminal's instruction", async () => {
  expect(await cli("album", "create", "Red\x1b[2Jalert‮", "--json")).toBe(0);
  const line = out.pop()!;
  expect(line).not.toMatch(/[\x1b‮]/);
  expect(JSON.parse(line)).toMatchObject({ title: "Red\x1b[2Jalert‮" });
  expect(await cli("album", "list")).toBe(0);
  expect(out.pop()).toBe("Red�[2Jalert�");
  // After --, every word is a word: an album may be called --json.
  expect(await cli("album", "create", "--", "--json")).toBe(0);
  expect(JSON.parse(out.pop()!)).toMatchObject({ title: "--json" });
});

test("a list that is the last required field takes every word left", () => {
  const schema = { type: "object" as const, properties: { slug: { type: "string" }, title: { type: "string" }, members: { type: "array", items: { type: "string" } } }, required: ["slug", "title", "members"] };
  expect(parseArgs(schema, ["family", "The family", "ana", "bo"])).toEqual({ slug: "family", title: "The family", members: ["ana", "bo"] });
  expect(parseArgs(schema, ["family", "The family"])).toEqual({ slug: "family", title: "The family", members: [] });
  expect(parseArgs(schema, ["--", "-x", "-1 title", "--ana"])).toEqual({ slug: "-x", title: "-1 title", members: ["--ana"] });
});

test("an app's commands may be several words, and stand in for the kit's own, help and serve included", async () => {
  const said: string[] = [];
  const def = {
    ...albums,
    commands: {
      version: { about: "Its own version.", run: (_: string[], c: { out(s: string): void }) => (c.out("v-own"), 0) },
      "album delete": { about: "Asks first.", run: (args: string[], c: { out(s: string): void }) => (said.push(...args), c.out("asked"), 3) },
    },
  };
  expect(await run(def, ["version"], io, { home, port: app.port })).toBe(0);
  expect(out.pop()).toBe("v-own");
  expect(await run(def, ["album", "delete", "7", "--yes"], io, { home, port: app.port })).toBe(3);
  expect(said).toEqual(["7", "--yes"]);
  expect(await run(def, ["album", "list"], io, { home, port: app.port })).toBe(0);
  expect(await run(def, ["help"], io, { home, port: app.port })).toBe(0);
  expect(out.pop()).toContain("albums album delete");
  const own = { ...albums, commands: { help: { about: "Its own list.", run: (_: string[], c: { out(s: string): void }) => (c.out("mine"), 0) }, serve: { about: "Its own.", run: () => 4 } } };
  expect(await run(own, ["help"], io, { home, port: app.port })).toBe(0);
  expect(out.pop()).toBe("mine");
  expect(await run(own, ["serve", "--as", "ada"], io, { home })).toBe(4);
});

test("a command line can call as a person through the page, with a bearer the app's identify knows", async () => {
  const def = {
    ...albums,
    identify: (req: Request) => (req.headers.get("authorization") === "Bearer s3cret" ? { id: "ada", role: "member" } : null),
  };
  const { home: h } = albumsHome();
  const running = await start(def, h);
  const page = { address: `http://127.0.0.1:${running.pagePort}`, bearer: "s3cret" };
  try {
    expect(await run(def, ["me"], io, { page })).toBe(0);
    expect(out.pop()).toBe("ada (member)");
    expect(await run(def, ["album", "delete", "--id", "1"], io, { page })).toBe(1);
    expect(err.pop()).toBe("You may not do that.");
    expect(await run(def, ["me"], io, { page: { ...page, bearer: "wrong" } })).toBe(1);
    expect(err.pop()).toBe("You are not signed in.");
    const { events } = await import("../src/client.ts");
    const ws = await events(def, { page });
    const got = new Promise<unknown>((resolve) => (ws.onmessage = (m) => resolve(JSON.parse(String(m.data)))));
    await run(def, ["album", "create", "Trips"], io, { page });
    expect(await got).toMatchObject({ type: "album" });
    ws.close();
    await expect(events(def, { page: { ...page, bearer: "wrong" } })).rejects.toMatchObject({ code: "signed_out" });
  } finally {
    running.stop();
  }
});
