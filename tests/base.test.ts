import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { def } from "../base/src/app.ts";
import { readRegistry } from "../base/src/registry.ts";
import { repository, version } from "../package.json";
import { apiOf, Core, run, start } from "../src/index.ts";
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

function registry(home: string, ...installations: object[]) {
  const file = join(home, "state", "installations.json");
  writeFileSync(file, JSON.stringify({ version: 1, installations }), { mode: 0o600 });
  return file;
}

const notes = { id: "notes-work", name: "notes" };

test("only explicit records in this Base home count as installations", async () => {
  scaffold("notes", folder);
  await core.call(OWNER, "source.inspect", { folder });
  expect(await readRegistry(core.home)).toEqual([]);
  expect(existsSync(join(core.home, "state", "installations.json"))).toBe(false);
  const file = registry(core.home, notes, { ...notes, id: "notes-home", backups: [] });
  const before = readFileSync(file, "utf8");
  const other = new Core(def, join(root, "other"));
  try {
    expect(await readRegistry(other.home)).toEqual([]);
    expect(await readRegistry(core.home)).toMatchObject([
      { id: "notes-home", backups: [] },
      { id: "notes-work", snapshot: null, runtime: null, backups: null },
    ]);
    expect(readFileSync(file, "utf8")).toBe(before);
  } finally {
    other.stop();
  }
});

test("ambiguous, malformed and unsafe registries fail without echoing the record", async () => {
  const file = registry(core.home, notes, notes);
  await expect(readRegistry(core.home)).rejects.toMatchObject({ code: "invalid_registry" });
  for (const contents of [
    "{private-value", JSON.stringify({ version: 2, installations: [] }),
    ...[
      { origin: "https://user:private-value@example.net" }, { origin: "https://example.net/?token=private-value" },
      { origin: "http://example.net" }, { origin: "https://bad..name" }, { home: "relative" },
      { corePort: 65536 }, { token: "private-value" },
    ].map((extra) => JSON.stringify({ version: 1, installations: [{ ...notes, ...extra }] })),
  ]) {
    writeFileSync(file, contents);
    await expect(readRegistry(core.home)).rejects.toMatchObject({
      code: "invalid_registry", message: expect.not.stringContaining("private-value"),
    });
  }
});

function trial() {
  return {
    ...notes,
    source: { folder, declaredVersion: "1.2.0" },
    snapshot: { folder: join(root, "snapshot"), kind: "trial", version: "1.1.0", commit: "1234abc" },
    home: join(root, "persistent"),
    startup: "manual", corePort: 4900, pagePort: 4901,
    network: "tailscale", origin: "https://notes.example.net",
    runtime: { observedAt: "2026-01-01T12:00:00Z", state: "running", version: "1.0.0", commit: "abcdef0", health: "unhealthy" },
    backups: [{ id: "before-update", createdAt: "2026-01-01T11:00:00Z" }],
  };
}

test("the owner CLI distinguishes source, trial snapshot and last observation without touching the app", async () => {
  const home = join(root, "cli");
  const lines: string[] = [];
  const io = { out: (s: string) => lines.push(s), err: (s: string) => { throw new Error(s); } };
  expect(await run(def, ["setup"], io, { home })).toBe(0);
  const server = await start(def, home, { port: 0 });
  async function app(...args: string[]) {
    expect(await run(def, ["app", ...args], io, { home, port: server.port })).toBe(0);
    return lines.at(-1)!;
  }
  try {
    expect(JSON.parse(await app("list", "--json"))).toEqual([]);
    const record = trial();
    const file = registry(home, record);
    const before = readFileSync(file, "utf8");
    expect(JSON.parse(await app("list", "--json"))).toEqual([{ ...notes, snapshot: record.snapshot, runtime: record.runtime }]);
    expect(JSON.parse(await app("status", notes.id, "--json"))).toEqual(record);
    const text = await app("status", notes.id);
    for (const label of ["declares 1.2.0", "trial 1.1.0", "running at 2026-01-01", "Last running version: 1.0.0", "before-update"]) {
      expect(text).toContain(label);
    }
    expect(await app("diagnostics")).toContain("Last running commit differs");
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(existsSync(record.home)).toBe(false);
    expect(existsSync(record.snapshot.folder)).toBe(false);
    expect(existsSync(folder)).toBe(false);
  } finally {
    server.stop();
  }
});

test("diagnostics flag conflicting assignments and drift, not a shared checkout or an intentionally stopped release", async () => {
  const record = trial();
  const release = {
    ...record, id: "notes-home", snapshot: { ...record.snapshot, folder: join(root, "release"), kind: "release" },
    network: "local", origin: null, runtime: { state: "stopped", observedAt: record.runtime.observedAt }, backups: [],
  };
  registry(core.home, release);
  expect(await core.call(OWNER, "app.diagnostics", {})).toEqual([]);
  registry(core.home, release, {
    ...record, home: release.home + sep, corePort: release.pagePort, pagePort: 4902,
  }, {
    id: "photos", name: "photos", network: "dev-tunnel", origin: "https://NOTES.example.net:443/",
  });
  const findings = await core.call(OWNER, "app.diagnostics", {});
  expect(findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "conflict", message: expect.stringContaining("home conflicts") }),
    expect.objectContaining({ code: "conflict", message: expect.stringContaining("core port conflicts") }),
    expect.objectContaining({ code: "conflict", message: expect.stringContaining("HTTPS origin conflicts") }),
    expect.objectContaining({ id: notes.id, code: "mismatch", message: expect.stringContaining("version") }),
    expect.objectContaining({ id: notes.id, code: "unhealthy" }),
    expect.objectContaining({ id: "photos", code: "missing", message: expect.stringContaining("runtime") }),
  ]));
  expect(JSON.stringify(findings)).not.toContain("source conflicts");
  await expect(core.call(OWNER, "app.status", { id: "notes" })).rejects.toMatchObject({ code: "not_found" });
});

test("inventory stays owner-only and never logs or reports unsafe registry values", async () => {
  const logs: unknown[] = [];
  core.stop();
  core = new Core(def, core.home, (message, fields) => logs.push({ message, fields }));
  registry(core.home, { ...notes, origin: "https://user:private-value@example.net" });
  for (const method of ["app.list", "app.status", "app.diagnostics", "app.locations"]) {
    expect(apiOf(def).methods[method]?.tool).toBeUndefined();
    for (const caller of [ada, AGENT]) {
      await expect(core.call(caller, method, { id: notes.id })).rejects.toMatchObject({ code: "forbidden" });
    }
    await expect(core.call(OWNER, method, { id: notes.id })).rejects.toMatchObject({
      code: "invalid_registry", message: expect.not.stringContaining("private-value"),
    });
  }
  expect(JSON.stringify(logs)).not.toContain("private-value");
});
