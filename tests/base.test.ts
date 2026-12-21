import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { def } from "../base/src/app.ts";
import { repository, version } from "../package.json";
import { Core, run, start } from "../src/index.ts";
import { scaffold } from "../src/new.ts";
import { ada, AGENT, OWNER, tmpEmptyDir } from "./helpers.ts";

let root: string;
let core: Core;
let folder: string;

beforeEach(() => {
  root = tmpEmptyDir();
  core = new Core(def, join(root, "home"));
  folder = join(root, "app checkout");
});
afterEach(() => {
  core.stop();
  rmSync(root, { recursive: true, force: true });
});

test("the owner can inspect a generated checkout through the Base CLI without installing it", async () => {
  scaffold("albums", folder);
  const before = readdirSync(folder);
  const home = join(root, "cli");
  const lines: string[] = [];
  const io = { out: (s: string) => lines.push(s), err: (s: string) => { throw new Error(s); } };
  expect(await run(def, ["setup"], io, { home })).toBe(0);
  const server = await start(def, home, { port: 0 });
  try {
    expect(await run(def, ["source", "inspect", folder, "--json"], io, { home, port: server.port })).toBe(0);
    expect(JSON.parse(lines.at(-1)!)).toEqual({
      name: "albums", declaredVersion: "0.1.0", frameworkTag: `v${version}`, hasFrameworkPatch: false,
    });
    expect(readdirSync(folder)).toEqual(before);
  } finally {
    server.stop();
  }
});

test("a framework patch is flagged without returning paths or untrusted dependency text", async () => {
  scaffold("photos", folder);
  const file = join(folder, "package.json");
  const contents = JSON.stringify({
    name: "photos", version: "1.2.0", dependencies: { spacemonkey: "file:private-folder" },
    patchedDependencies: { [`spacemonkey@${repository}#1234567`]: "private.patch" },
  });
  writeFileSync(file, contents);
  expect(await core.call(OWNER, "source.inspect", { folder })).toEqual({
    name: "photos", declaredVersion: "1.2.0", frameworkTag: null, hasFrameworkPatch: true,
  });
  expect(readFileSync(file, "utf8")).toBe(contents);
});

test("inspection rejects ambiguous paths, missing files, broken JSON and unrelated projects", async () => {
  const inspect = (path: string) => core.call(OWNER, "source.inspect", { folder: path });
  await expect(inspect(".")).rejects.toMatchObject({ code: "invalid" });
  if (process.platform === "win32") {
    await expect(inspect("\\checkout")).rejects.toMatchObject({ code: "invalid" });
  }
  await expect(inspect(folder)).rejects.toMatchObject({ code: "unreadable" });
  scaffold("notes", folder);
  const file = join(folder, "package.json");
  writeFileSync(file, "{");
  await expect(inspect(folder)).rejects.toMatchObject({ code: "invalid" });
  writeFileSync(file, JSON.stringify({ name: "notes", version: "1.0.0", dependencies: {} }));
  await expect(inspect(folder)).rejects.toMatchObject({ code: "invalid" });
});

test("people and agents cannot inspect the owner's filesystem", async () => {
  for (const caller of [ada, AGENT]) {
    await expect(core.call(caller, "source.inspect", { folder })).rejects.toMatchObject({ code: "forbidden" });
  }
});
