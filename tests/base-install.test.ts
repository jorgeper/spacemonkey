import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { def } from "../base/src/app.ts";
import { type Locations, releaseTags } from "../base/src/locations.ts";
import { networkMethods } from "../base/src/network.ts";
import { pageHeaders } from "../base/src/page-bridge.ts";
import * as providers from "../base/src/providers.ts";
import { launchDashboard } from "../base/src/preview.ts";
import { Installation, readRegistry } from "../base/src/registry.ts";
import { buildPackage, catalog } from "../base/src/releases.ts";
import * as sourceApi from "../base/src/source.ts";
import { githubName, type Source } from "../base/src/source.ts";
import { startupMethod, windowsTask } from "../base/src/startup.ts";
import { apiOf, call, Core, ensureToken, loadConfig, run, start } from "../src/index.ts";
import { ownerToken } from "../src/home.ts";
import { acquireLock, releaseLock } from "../src/lock.ts";
import { ada, AGENT, OWNER, tmpEmptyDir } from "./helpers.ts";

let root: string;
let home: string;
let folder: string;
const id = "notes-work";
const method = "app.install.trial";

beforeEach(() => {
  root = tmpEmptyDir();
  home = join(root, "base");
  folder = join(root, "notes checkout");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function git(...args: string[]) {
  const result = Bun.spawnSync(["git", "-c", "core.autocrlf=false", "-c", "core.hooksPath=disabled", ...args], {
    cwd: folder, timeout: 5000,
  });
  if (!result.success) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

// A tiny vendored dependency keeps this fixture independent of the network and Bun's cache.
function checkout() {
  mkdirSync(join(folder, "src", "web"), { recursive: true });
  mkdirSync(join(folder, "vendor", "spacemonkey"), { recursive: true });
  const manifest = {
    name: "notes", version: "1.0.0", dependencies: { spacemonkey: "file:./vendor/spacemonkey" },
    scripts: { postinstall: "bun src/main.ts" },
  };
  const files: Record<string, string> = {
    "package.json": JSON.stringify(manifest),
    "src/main.ts": `await Bun.write("ran", "unexpected");`,
    "src/app.ts": `export const def = { name: "notes", version: "1.0.0", backup: "state", port: 4900, methods: {}, web: import.meta.dir + "/web" };`,
    "src/web/index.html": "<!doctype html><title>Notes</title>",
    "vendor/spacemonkey/package.json": JSON.stringify({ name: "spacemonkey", version: "0.1.0" }),
    "vendor/spacemonkey/index.ts": `export { start } from "../../../test-kit/src/index.ts";`,
    "bun.lock": JSON.stringify({
      lockfileVersion: 2, configVersion: 1,
      workspaces: { "": { name: "notes", dependencies: manifest.dependencies } },
      packages: { spacemonkey: ["spacemonkey@file:vendor/spacemonkey", {}] },
    }),
  };
  git("init", "-q");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text + "\n");
  git("add", "--", ...Object.keys(files));
  const staged = git("diff", "--cached");
  expect(staged.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).sort())
    .toEqual(Object.values(files).map((line) => "+" + line).sort());
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.net", "commit", "--no-gpg-sign", "-qm", "Disposable Notes fixture");
  writeFileSync(join(folder, "package.json"), JSON.stringify({ ...manifest, version: "1.1.0" }));
  writeFileSync(join(folder, "src", "main.ts"), "uncommitted");
  writeFileSync(join(folder, ".env"), "NOTES_SETTING=private-value");
  return git("rev-parse", "HEAD");
}

function useTestFramework(installed: Installation) {
  // The offline fixture's vendor package uses the worktree runtime for every staged build.
  symlinkSync(resolve(import.meta.dir, ".."), join(installed.snapshot!.folder, "..", "test-kit"), "junction");
}

function nextBuild(extra: string) {
  const definition = `export const def = { name: "notes", version: "1.0.0", backup: "state", port: 4900, methods: {}, web: import.meta.dir + "/web", ${extra} };`;
  writeFileSync(join(folder, "src", "app.ts"), definition + "\n");
  git("add", "--", "src/app.ts");
  const staged = git("diff", "--cached");
  expect(staged.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"))).toEqual(["+" + definition]);
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.net", "commit", "--no-gpg-sign", "-qm", "Disposable Notes change");
  return git("rev-parse", "HEAD");
}

test("provider checks distinguish occupied Serve handlers, private routes and authenticated tunnel addresses", () => {
  const host = "notes.example.ts.net";
  const serve = { TCP: { "443": { HTTPS: true } }, Web: { [`${host}:443`]: {
    Handlers: { "/": { Proxy: "http://127.0.0.1:4901" } },
  } } };
  expect(providers.tailRoute(host, { Foreground: { task: serve } }, 4901)).toEqual({ state: "external", address: `https://${host}` });
  expect(providers.tailRoute(host, serve, 4902)).toEqual({ state: "ready", address: `https://${host}:8443` });
  expect(providers.tailRoute(host, { ...serve, AllowFunnel: { [`${host}:443`]: true } }, 4901)).toEqual({ state: "conflict" });
  expect(providers.tunnelAddress("Hosting port 4901 at https://app-4901.usw2.devtunnels.ms/\n", 4901)).toBe("https://app-4901.usw2.devtunnels.ms");
  expect(providers.tunnelAddress("https://app-4901.usw2.devtunnels.ms.example.net/", 4901)).toBeUndefined();
  const headers = new Headers({ "tailscale-user-login": "member", "x-forwarded-host": "other.example.net", forwarded: "other" });
  const received = pageHeaders("dev-tunnel", "https://notes.example.net", headers)!;
  expect(received.has("tailscale-user-login")).toBe(false);
  expect(received.has("forwarded")).toBe(false);
  expect(received.get("x-forwarded-host")).toBe("notes.example.net");
  headers.set("origin", "https://other.example.net");
  expect(pageHeaders("tailscale", "https://notes.example.net", headers)).toBeNull();
});

test("independent private routes reach only the selected page and stop forwarding while the app is stopped", async () => {
  checkout();
  const installed = nextBuild(`pageProxies: ["tailscale", "dev-tunnel"], identify: () => ({id:"fixture", role:"member"}), gate: () => undefined`);
  const session = networkMethods(id);
  const core = new Core({ ...def, methods: { ...def.methods, "app.network": session.network, "app.route": session.route } }, home);
  const tail = "https://notes.example.ts.net";
  const tunnel = "https://notes-4901.usw2.devtunnels.ms";
  const status = spyOn(providers, "providerStatus").mockImplementation(async key =>
    key === "tailscale" ? { state: "ready", address: tail } : { state: "ready" });
  const listeners = new Map<string, number>();
  const host = spyOn(providers, "host").mockImplementation(async (key, port) => {
    const address = key === "tailscale" ? tail : tunnel;
    listeners.set(address, port);
    const done = Promise.withResolvers<number>();
    return { address, exited: done.promise, async close() { listeners.delete(address); done.resolve(0); } };
  });
  try {
    const row = Installation.parse(await core.call(OWNER, method, { id, folder, ...ports() }));
    useTestFramework(row);
    const input = { id, installed, pagePort: row.pagePort, action: "share", provider: "tailscale", address: tail, confirm: true };
    await expect(core.call(OWNER, "app.route", input)).rejects.toMatchObject({ code: "unsupported" });
    await core.call(OWNER, "app.start", { id });
    await expect(core.call(AGENT, "app.route", input)).rejects.toMatchObject({ code: "forbidden" });
    await expect(core.call(OWNER, "app.route", { ...input, pagePort: row.corePort })).rejects.toMatchObject({ code: "changed" });
    await expect(core.call(OWNER, "app.route", { ...input, confirm: false })).rejects.toMatchObject({ code: "invalid" });
    expect(host).not.toHaveBeenCalled();
    await core.call(OWNER, "app.route", input);
    await core.call(OWNER, "app.route", { ...input, provider: "dev-tunnel", address: undefined });
    expect(await core.call(OWNER, "app.network", { id })).toMatchObject({
      tailscale: { state: "active", address: tail }, "dev-tunnel": { state: "active", address: tunnel },
    });
    for (const port of listeners.values()) expect([row.pagePort, row.corePort]).not.toContain(port);
    const page = (address: string, headers?: Record<string, string>) => fetch(`http://127.0.0.1:${listeners.get(address)}/`, { headers });
    expect((await page(tail)).status).toBe(403);
    expect(await (await page(tail, { "tailscale-user-login": "member" })).text()).toContain("Notes");
    expect(await (await page(tunnel)).text()).toContain("Notes");
    const Socket = WebSocket as typeof WebSocket & { new(url: string, options: Bun.WebSocketOptions): WebSocket };
    const ws = new Socket(`ws://127.0.0.1:${listeners.get(tunnel)}/events`, { headers: { origin: tunnel } });
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("Could not open app event stream through the tunnel."));
    });
    ws.close();
    await core.call(OWNER, "app.route", { ...input, action: "disconnect" });
    expect(Array.from(listeners.keys())).toEqual([tunnel]);
    await core.call(OWNER, "app.stop", { id });
    expect((await page(tunnel)).status).toBe(503);
    await session.close();
    expect(listeners.size).toBe(0);
  } finally {
    await session.close();
    host.mockRestore();
    status.mockRestore();
    try { await core.call(OWNER, "app.stop", { id }); } finally { core.stop(); }
  }
}, 30_000);

test("the management page controls just one trial and applies only the checkout commit confirmed", async () => {
  const original = checkout();
  const core = new Core(def, home);
  ensureToken(home, def.name);
  try {
    useTestFramework(Installation.parse(await core.call(OWNER, method, { id, folder, ...ports() })));
  } finally {
    core.stop();
  }
  const startup = startupMethod(async () => {});
  const page = await launchDashboard({ ...def, port: 0, methods: { ...def.methods, "app.startup": startup } }, home, { trial: id });
  const { origin, hash } = new URL(page.url);
  let cookie = "";
  const rpc = (method: string, params = {}) => fetch(`${origin}/rpc`, {
    method: "POST", headers: { origin, "content-type": "application/json", cookie },
    body: JSON.stringify({ method, params: { id, ...params } }),
  }).then(r => r.json() as Promise<{ result?: unknown; error?: { code: string } }>);
  try {
    expect((await rpc("app.start")).error?.code).toBe("signed_out");
    const signIn = await fetch(`${origin}/signin`, {
      method: "POST", headers: { origin, authorization: `Bearer ${hash.slice(1)}` },
    });
    cookie = signIn.headers.get("set-cookie")!.split(";")[0]!;
    expect((await rpc("base.info")).result).toMatchObject({ trial: id, preview: false });
    for (const command of ["app.list", "app.install.trial", "app.update", "source.inspect", "source.connect", "source.change"]) {
      expect((await rpc(command)).error?.code).toBe("forbidden");
    }
    const installed = { installed: original, confirm: true };
    expect((await rpc("app.uninstall", { ...installed, id: "other" })).error?.code).toBe("forbidden");
    expect((await rpc("app.uninstall", { installed: original })).error?.code).toBe("invalid");
    expect((await rpc("app.uninstall", { confirm: true })).error?.code).toBe("changed");
    const schedule = { ...installed, mode: "scheduled-task" };
    if (process.platform === "win32") {
      expect((await rpc("app.startup", { ...schedule, id: "other" })).error?.code).toBe("forbidden");
      expect((await rpc("app.startup", { ...schedule, confirm: false })).error?.code).toBe("invalid");
      expect((await rpc("app.startup", schedule)).result).toMatchObject({ startup: "scheduled-task" });
      expect((await rpc("app.uninstall", installed)).error?.code).toBe("invalid");
      expect((await rpc("app.startup", { ...installed, mode: "manual" })).result).toMatchObject({ startup: "manual" });
    } else expect((await rpc("app.startup", schedule)).error?.code).toBe("forbidden");
    for (const command of ["app.start", "app.status", "app.candidate", "app.locations", "app.logs", "app.source", "app.network", "app.releases", "app.verify"]) {
      expect((await rpc(command, { id: "other", repository: "example/notes", digest: "sha256:" + "0".repeat(64),
        version: "1.0.0", installed: original })).error?.code).toBe("forbidden");
    }
    expect((await rpc("app.health")).result).toMatchObject({ runtime: { state: "stopped" } });
    expect((await rpc("app.start")).result).toMatchObject({ runtime: { health: "healthy" } });
    const first = nextBuild(`about: "first candidate"`);
    expect((await rpc("app.locations")).result).toMatchObject({
      development: [{ version: "1.0.0", commit: first }], source: { declaredVersion: "1.1.0" },
    });
    const confirmed = { installed: original, folder, commit: first, confirm: true };
    expect((await rpc("app.candidate")).result).toEqual({ installed: original, folder, commit: first });
    expect((await rpc("app.apply", { ...confirmed, confirm: false })).error?.code).toBe("invalid");
    expect((await rpc("app.apply", { ...confirmed, folder: root })).error?.code).toBe("changed");
    const commit = nextBuild(`about: "second candidate"`);
    expect((await rpc("app.apply", confirmed)).error?.code).toBe("changed");
    expect((await rpc("app.status")).result).toMatchObject({ backups: [], runtime: { commit: original, health: "healthy" } });
    const updated = Installation.parse((await rpc("app.apply", { ...confirmed, commit })).result);
    expect(updated.runtime).toMatchObject({ commit, health: "healthy" });
    expect(updated.previous?.commit).toBe(original);
    expect((await rpc("app.uninstall", installed)).error?.code).toBe("changed");
    const backup = updated.backups![0]!.id;
    expect((await rpc("app.restore", { backup, confirm: true })).error?.code).toBe("incompatible_backup");
    expect((await rpc("app.rollback", { commit: original, confirm: true })).result).toMatchObject({
      runtime: { commit: original, health: "healthy" },
    });
    expect((await rpc("app.restore", { backup, confirm: true })).result).toMatchObject({ runtime: { health: "healthy" } });
    expect((await rpc("app.logs")).result).toContainEqual({ action: "rollback", result: "completed", at: expect.any(String) });
  } finally {
    await page.close();
    const owner = new Core(def, home);
    try { await owner.call(OWNER, "app.stop", { id }); } finally { owner.stop(); }
  }
}, 30_000);

test("a published package must match this app, platform and tagged Git blobs before replacing a trial", async () => {
  const commit = checkout();
  git("remote", "add", "origin", "https://github.com/example/notes.git");
  git("update-ref", "refs/tags/v1.0.0", commit);
  const platform = process.platform === "darwin" ? "macos" : "windows";
  const target = `${platform}-${process.arch === "arm64" ? "arm64" : "x64"}` as const;
  const { digest, bytes } = await buildPackage(folder, "notes", "1.0.0", target);
  expect(bytes).not.toContain("private-value");
  const asset = { name: `notes-v1.0.0-${target}.sm.json`, state: "uploaded", digest };
  const release = { tag_name: "v1.0.0", published_at: "2026-01-01T00:00:00Z", draft: false, prerelease: false, assets: [asset] };
  expect(catalog([release, { ...release, draft: true }], "notes", target).builds.map(r => r.digest)).toEqual([digest]);
  expect(catalog([release], "notes", platform === "windows" ? "macos-x64" : "windows-x64").builds[0]?.digest).toBeNull();
  if (process.platform !== "win32" && process.platform !== "darwin") return;
  const original = nextBuild(`about: "trial"`);
  const core = new Core(def, home);
  const reads = spyOn(sourceApi, "github").mockResolvedValue(JSON.stringify([release]));
  try {
    useTestFramework(Installation.parse(await core.call(OWNER, method, { id, folder, ...ports() })));
    await core.call(OWNER, "app.start", { id });
    const input = { id, repository: "example/notes", version: "1.0.0", installed: original, digest, commit, confirm: true };
    await expect(core.call(AGENT, "app.release", input)).rejects.toMatchObject({ code: "forbidden" });
    await expect(core.call(OWNER, "app.release", { ...input, repository: "example/other" })).rejects.toMatchObject({ code: "changed" });
    expect(reads).not.toHaveBeenCalled();
    expect(await core.call(OWNER, "app.verify", input)).toBe(commit);
    git("update-ref", "refs/tags/v1.0.0", original);
    await expect(core.call(OWNER, "app.release", input)).rejects.toMatchObject({ code: "invalid" });
    expect(await core.call(OWNER, "app.status", { id })).toMatchObject({ backups: [], runtime: { commit: original } });
    git("update-ref", "refs/tags/v1.0.0", commit);
    expect(await core.call(OWNER, "app.release", input)).toMatchObject({
      snapshot: { kind: "release", commit }, runtime: { health: "healthy" }, previous: { kind: "trial", commit: original },
    });
    expect(await core.call(OWNER, "app.rollback", { id, commit: original, confirm: true })).toMatchObject({
      snapshot: { kind: "trial", commit: original }, previous: { kind: "release", commit },
    });
  } finally {
    reads.mockRestore();
    try { await core.call(OWNER, "app.stop", { id }); } finally { core.stop(); }
  }
}, 30_000);

test("trial updates preserve data, recover a failed build and uninstall only the installed code", async () => {
  const original = checkout();
  const core = new Core(def, home);
  const installed = Installation.parse(await core.call(OWNER, method, { id, folder, ...ports() }));
  useTestFramework(installed);
  const action = async (name: string, extra = {}) =>
    Installation.parse(await core.call(OWNER, `app.${name}`, { id, confirm: true, ...extra }));
  const update = () => action("update", { folder });
  let removed = false;
  try {
    for (const name of ["uninstall", "rollback", "update"]) {
      const params = { id, folder, commit: original };
      await expect(core.call(OWNER, `app.${name}`, params)).rejects.toMatchObject({ code: "invalid" });
      await expect(core.call(AGENT, `app.${name}`, { ...params, confirm: true })).rejects.toMatchObject({ code: "forbidden" });
    }
    await action("start");
    const state = join(installed.home!, "state", "content.txt");
    writeFileSync(state, "before");
    const token = ownerToken(installed.home!, installed.name);
    const commit = nextBuild(`about: "second build"`);
    const updated = await update();
    expect(updated.runtime).toMatchObject({ health: "healthy", commit });
    expect(updated.previous?.commit).toBe(original);
    expect(updated.backups![0]).toMatchObject({ reason: "before-update", commit: original });
    const repeated = await update();
    expect(repeated.backups).toHaveLength(1);
    expect(repeated.history).toHaveLength(2);
    writeFileSync(state, "after");
    nextBuild(`migrations: ["CREATE TABLE changes(id INTEGER)"]`);
    await expect(update()).rejects.toMatchObject({ code: "migration_required" });
    nextBuild(`about: (console.log("not a report"), "noisy")`);
    await expect(update()).rejects.toMatchObject({ code: "unsupported" });
    nextBuild(`started: () => { throw new Error("cannot start"); }`);
    await expect(update()).rejects.toMatchObject({ code: "recovered" });
    expect((await action("health")).runtime).toMatchObject({ commit, health: "healthy" });
    rmSync(folder, { recursive: true });
    const reverted = await action("rollback", { commit: original });
    expect(reverted.history).toMatchObject([
      { action: "rollback", kind: "trial", commit: original },
      { action: "update", kind: "trial", commit },
      { action: "install", kind: "trial", commit: original },
    ]);
    expect(reverted.runtime).toMatchObject({ commit: original, health: "healthy" });
    expect(reverted.backups![0]?.reason).toBe("before-rollback");
    expect(reverted.pagePort).toBe(installed.pagePort);
    expect(readFileSync(state, "utf8")).toBe("after");
    expect(ownerToken(installed.home!, installed.name) === token).toBe(true);
    await action("stop");
    const stopped = await action("rollback", { commit });
    expect(stopped.snapshot?.commit).toBe(commit);
    expect(stopped.runtime?.state).toBe("stopped");
    await action("uninstall");
    removed = true;
    expect(await readRegistry(home)).toEqual([]);
    expect(existsSync(installed.snapshot!.folder)).toBe(false);
    expect(readFileSync(state, "utf8")).toBe("after");
    expect(existsSync(join(updated.backups![0]!.folder!, "backup.json"))).toBe(true);
  } finally {
    try { if (!removed) await action("stop"); } finally { core.stop(); }
  }
}, 45_000);

test("opt-in startup launches the installed trial without Base, and manual mode disarms it", async () => {
  checkout();
  const scheduled: string[] = [];
  const startup = startupMethod(async (root, mode) => {
    if (process.platform === "win32") await windowsTask(root, "validate");
    scheduled.push(mode);
  });
  const core = new Core({ ...def, methods: { ...def.methods, "app.startup": startup } }, home);
  const installed = Installation.parse(await core.call(OWNER, method, { id, folder, ...ports() }));
  useTestFramework(installed);
  const options = { id, mode: "scheduled-task" };
  const cwd = installed.snapshot!.folder;
  const login = [process.execPath, "--no-install", join(cwd, "..", "login.js")];
  try {
    await expect(core.call(OWNER, "app.startup", options)).rejects.toMatchObject({ code: "invalid" });
    await expect(core.call(AGENT, "app.startup", { ...options, confirm: true })).rejects.toMatchObject({ code: "forbidden" });
    expect(scheduled).toEqual([]);
    await core.call(OWNER, "app.startup", { ...options, confirm: true });
    expect((await readRegistry(home))[0]?.startup).toBe("scheduled-task");
    const child = Bun.spawn(login, { cwd, stderr: "ignore", stdout: "ignore" });
    try {
      const ready = join(cwd, "..", "started.json");
      for (let i = 0; i < 100 && !existsSync(ready) && child.exitCode === null; i++) await Bun.sleep(50);
      expect(existsSync(ready)).toBe(true);
      expect(await core.call(OWNER, "app.health", { id })).toMatchObject({ runtime: { health: "healthy" } });
      await core.call(OWNER, "app.stop", { id });
      expect(await child.exited).toBe(0);
    } finally {
      if (child.exitCode === null) child.kill();
      await child.exited;
    }
    await core.call(OWNER, "app.startup", { id, mode: "manual", confirm: true });
    expect(Bun.spawnSync(login, { cwd, timeout: 3000 }).success).toBe(true);
    expect((await readRegistry(home))[0]?.startup).toBe("manual");
    expect(scheduled).toEqual(["scheduled-task", "manual"]);
  } finally {
    core.stop();
  }
}, 30_000);

test("a managed trial outlives Base and restores only its own state after reconnecting", async () => {
  const commit = checkout();
  const core = new Core(def, home);
  const input = { id, folder, ...ports() };
  const action = async (name: string, extra = {}) => Installation.parse(await core.call(OWNER, `app.${name}`, { id, ...extra }));
  const installed = Installation.parse(await core.call(OWNER, method, input));
  const app = { name: installed.name, port: input.corePort };
  const target = { home: installed.home!, port: input.corePort };
  useTestFramework(installed);
  rmSync(folder, { recursive: true });
  try {
    for (const name of ["start", "stop", "restart", "health", "backup", "restore", "logs"]) {
      for (const caller of [ada, AGENT]) {
        await expect(core.call(caller, `app.${name}`, { id })).rejects.toMatchObject({ code: "forbidden" });
      }
    }
    await expect(action("backup")).rejects.toMatchObject({ code: "unsupported" });
    const lock = join(installed.home!, "state", "core.lock");
    acquireLock(lock);
    try {
      await expect(action("stop")).rejects.toMatchObject({ code: "busy" });
      expect(existsSync(lock)).toBe(true);
    } finally {
      releaseLock(lock);
    }
    const busy = Bun.listen({ hostname: "127.0.0.1", port: input.pagePort, socket: { data() {} } });
    try {
      await expect(action("start")).rejects.toMatchObject({ code: "start_failed" });
      expect((await action("health")).runtime?.state).toBe("stopped");
    } finally {
      busy.stop(true);
    }
    const launch = Bun.spawnSync([process.execPath, "-e", `
      import { Core } from "./src/index.ts";
      import { def } from "./base/src/app.ts";
      const base = new Core(def, process.env.TEST_HOME);
      await base.call({ kind: "owner" }, "app.start", { id: "notes-work" });
      base.stop();
    `], { cwd: resolve(import.meta.dir, ".."), env: { ...process.env, TEST_HOME: home }, timeout: 20_000 });
    expect(launch.success).toBe(true);
    const log = await core.call(OWNER, "app.logs", { id });
    expect(log).toMatchObject([
      { action: "start", result: "completed" },
      { action: "health", result: "stopped" },
      { action: "start", result: "start_failed" },
      { action: "stop", result: "busy" },
      { action: "backup", result: "unsupported" },
      { action: "install", result: "completed" },
    ]);
    expect((await action("health")).runtime).toMatchObject({ state: "running", version: "1.0.0", commit, health: "healthy" });
    const status = () => call(app, "status", {}, target);
    const original = await status();
    await action("start");
    expect(await status()).toEqual(original);
    const state = join(installed.home!, "state", "content.txt");
    const settings = join(installed.home!, "settings.txt");
    writeFileSync(state, "before");
    const saved = (await action("backup")).backups![0]!;
    expect(saved.commit).toBe(commit);
    writeFileSync(state, "after");
    writeFileSync(settings, "unchanged");
    await action("restart");
    await expect(action("restore", { backup: saved.id })).rejects.toMatchObject({ code: "invalid" });
    const beforeRestore = await status();
    const manifest = join(saved.folder!, "backup.json");
    const metadata = readFileSync(manifest, "utf8");
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(metadata), commit: "a".repeat(40) }));
    await expect(action("restore", { backup: saved.id, confirm: true })).rejects.toMatchObject({ code: "incompatible_backup" });
    writeFileSync(manifest, metadata);
    const database = join(saved.folder!, "state", "notes.db");
    const contents = readFileSync(database);
    writeFileSync(database, "damaged");
    await expect(action("restore", { backup: saved.id, confirm: true })).rejects.toMatchObject({ code: "incompatible_backup" });
    expect(await status()).toEqual(beforeRestore);
    expect(readFileSync(state, "utf8")).toBe("after");
    writeFileSync(database, contents);
    const restored = await action("restore", { backup: saved.id, confirm: true });
    expect(restored.runtime?.health).toBe("healthy");
    expect(readFileSync(state, "utf8")).toBe("before");
    expect(readFileSync(settings, "utf8")).toBe("unchanged");
    expect(await status()).toMatchObject({ name: "notes" });
    await action("stop");
    expect((await action("stop")).runtime?.state).toBe("stopped");
    expect((await action("restore", { backup: restored.backups![0]!.id, confirm: true })).runtime?.state).toBe("stopped");
    expect(readFileSync(state, "utf8")).toBe("after");
  } finally {
    try { await action("stop"); } finally { core.stop(); }
  }
}, 45_000);

function ports() {
  const options = { hostname: "127.0.0.1", port: 0, socket: { data() {} } };
  const core = Bun.listen(options);
  const page = Bun.listen(options);
  const pair = { corePort: core.port, pagePort: page.port };
  core.stop(true);
  page.stop(true);
  return pair;
}

test("release labels distinguish promoted commits from the newest stable version in the clone", () => {
  const installed = "a".repeat(40);
  const other = "b".repeat(40);
  const tags = [
    `v1.9.0-rc.1 ${installed} `, `v1.9.0 ${other} ${installed}`, `v1.10.0 ${other} `,
    `v2.0.0-rc.1 ${other} `, `unrelated ${installed} `, `vprivate ${installed} `,
  ].join("\n");
  expect(releaseTags(tags, installed)).toEqual({ latest: "v1.10.0", installedTags: ["v1.9.0-rc.1", "v1.9.0"] });
});

test("source distinguishes local tracking, edits, linked issues and installed code without contacting GitHub", async () => {
  const installed = checkout();
  const tree = join(root, "notes search");
  git("branch", "-M", "main");
  git("remote", "add", "origin", "git@github.com:example/notes.git");
  git("update-ref", "refs/remotes/origin/main", installed);
  git("branch", "--set-upstream-to=origin/main", "main");
  git("worktree", "add", "-q", "-b", "work/12-14-search", tree);
  const core = new Core(def, home);
  const source = async () => await core.call(OWNER, "app.source", { id }) as Source;
  try {
    await core.call(OWNER, method, { id, folder: tree, ...ports() });
    const head = nextBuild(`about: "search"`);
    const report = await source();
    expect(report).toMatchObject({ installed, root: folder, repository: "example/notes", base: "main" });
    expect(report.trees).toMatchObject([
      { main: true, changes: 3, installedFrom: false, path: folder },
      { main: false, changes: 0, installedFrom: true, path: tree },
    ]);
    expect(report.branches).toContainEqual(expect.objectContaining({
      name: "main", commit: head, upstream: "origin/main", comparison: { ahead: 1, behind: 0 },
    }));
    expect(report.branches).toContainEqual(expect.objectContaining({ name: "work/12-14-search", issues: [12, 14], merged: true }));
    expect(JSON.stringify(report)).not.toContain("private-value");
    for (const method of ["app.source", "app.github", "app.issues"]) {
      await expect(core.call(AGENT, method, { id, repository: "example/notes" })).rejects.toMatchObject({ code: "forbidden" });
    }
    git("remote", "set-url", "origin", "https://example.net/example/notes.git");
    expect((await source()).repository).toBeNull();
    await expect(core.call(OWNER, "app.issues", { id, repository: "example/notes" })).rejects.toMatchObject({ code: "changed" });
    git("worktree", "remove", tree);
    expect((await source()).trees).toHaveLength(1);
  } finally {
    core.stop();
  }
}, 15_000);

test("GitHub links require an exact supported origin without credentials, query strings or extra path components", () => {
  expect(githubName("https://github.com/example/notes.git")).toBe("example/notes");
  expect(githubName("ssh://git@github.com/example/notes.git")).toBe("example/notes");
  for (const url of ["https://user@github.com/example/notes", "https://github.com.example.net/example/notes",
    "https://github.com/example/notes?key=abc", "git@github.com:example/notes/more", "https://github.com/example/.."]) {
    expect(githubName(url)).toBeNull();
  }
});

test("source-only changes are scoped, reviewed and never discard ignored files or unmerged work", async () => {
  const commit = checkout();
  git("branch", "-M", "main");
  const core = new Core(def, home);
  ensureToken(home, def.name);
  try {
    await expect(core.call(AGENT, "source.connect", { id, folder })).rejects.toMatchObject({ code: "forbidden" });
    const connected = await core.call(OWNER, "source.connect", { id, folder });
    expect(connected).toMatchObject({ sourceOnly: true, snapshot: null, home: null });
    expect(await core.call(OWNER, "app.locations", { id })).toMatchObject({ development: [{ label: "Main clone", path: folder }] });
    expect(await core.call(OWNER, "app.source", { id })).toMatchObject({ trees: [{ installedFrom: false }] });
    expect(await core.call(OWNER, "app.diagnostics", {})).toEqual([]);
  } finally { core.stop(); }
  const page = await launchDashboard({ ...def, port: 0 }, home, { development: id });
  const { origin, hash } = new URL(page.url);
  try {
    const login = await fetch(`${origin}/signin`, {
      method: "POST", headers: { origin, authorization: `Bearer ${hash.slice(1)}` },
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const rpc = async (method: string, params: object) => (await fetch(`${origin}/rpc`, {
      method: "POST", headers: { origin, "content-type": "application/json", cookie }, body: JSON.stringify({ method, params }),
    })).json() as Promise<{ result?: unknown; error?: { code: string } }>;
    const change = (action: string, extra = {}) => rpc("source.change", {
      request: { id, action, commit, root: folder, confirm: true, ...extra },
    });
    for (const method of ["app.start", "app.list", "source.connect", "app.update", "app.startup", "app.uninstall"]) {
      expect((await rpc(method, { id })).error?.code).toBe("forbidden");
    }
    const slug = "15-notes";
    const path = join(`${folder}-work`, slug);
    const target = { branch: `work/${slug}`, tip: commit, path };
    expect((await change("create", { slug, id: "another" })).error?.code).toBe("forbidden");
    expect((await change("create", { slug: "../somewhere" })).error?.code).toBe("invalid");
    expect((await change("create", { slug, commit: "a".repeat(40) })).error?.code).toBe("changed");
    expect(await change("create", { slug })).toMatchObject({ result: true });
    expect((await rpc("app.logs", { id })).result).toContainEqual({ action: "create", result: "completed", at: expect.any(String) });
    expect((await rpc("app.logs", { id: "other" })).error?.code).toBe("forbidden");
    expect(existsSync(join(path, "src", "app.ts"))).toBe(true);
    expect((await change("delete", target)).error?.code).toBe("busy");
    git("config", "status.showUntrackedFiles", "no");
    writeFileSync(join(folder, ".git", "info", "exclude"), "ignored\n");
    writeFileSync(join(path, "ignored"), "keep me");
    expect((await change("remove", target)).error?.code).toBe("busy");
    expect(readFileSync(join(path, "ignored"), "utf8")).toBe("keep me");
    rmSync(join(path, "ignored"));
    expect(await change("remove", target)).toMatchObject({ result: true });
    expect(existsSync(path)).toBe(false);
    expect(await change("delete", target)).toMatchObject({ result: true });
    expect(git("branch", "--list", target.branch)).toBe("");
    git("switch", "-q", "-c", "work/unmerged");
    const tip = nextBuild(`about: "unmerged change"`);
    git("switch", "-q", "main");
    expect((await change("delete", { branch: "work/unmerged", tip })).error?.code).toBe("invalid");
    expect(git("rev-parse", "work/unmerged")).toBe(tip);
  } finally { await page.close(); }
}, 30_000);

test("pull fast-forwards only a clean main clone to the reviewed tracking commit", async () => {
  const commit = checkout();
  git("branch", "-M", "main");
  git("switch", "-q", "-c", "incoming");
  const target = nextBuild(`about: "incoming"`);
  git("switch", "-q", "main");
  git("remote", "add", "origin", "https://github.com/example/notes.git");
  git("update-ref", "refs/remotes/origin/main", target);
  git("branch", "--set-upstream-to=origin/main", "main");
  const core = new Core(def, home);
  const request = { id, commit, target, action: "pull", root: folder, repository: "example/notes", confirm: true };
  const pull = (extra = {}) => core.call(OWNER, "source.change", { request: { ...request, ...extra } });
  try {
    await core.call(OWNER, "source.connect", { id, folder });
    await expect(pull()).rejects.toMatchObject({ code: "invalid" });
    expect(git("rev-parse", "HEAD")).toBe(commit);
    for (const file of ["src/main.ts", "package.json"]) writeFileSync(join(folder, file), git("show", `HEAD:${file}`) + "\n");
    rmSync(join(folder, ".env"));
    await expect(pull({ target: commit })).rejects.toMatchObject({ code: "changed" });
    await expect(pull({ repository: "example/other" })).rejects.toMatchObject({ code: "changed" });
    expect(await pull()).toBe(true);
    expect(git("rev-parse", "HEAD")).toBe(target);
  } finally { core.stop(); }
}, 15_000);

test("locations keep the main clone, source worktree and installed copy distinct after worktree removal", async () => {
  const commit = checkout();
  const tree = join(root, "work folder");
  git("worktree", "add", "-q", "-b", "work/notes", tree);
  const core = new Core(def, home);
  const locations = async () => await core.call(OWNER, "app.locations", { id }) as Locations;
  try {
    const installed = Installation.parse(await core.call(OWNER, method, { id, folder: tree, ...ports() }));
    const head = nextBuild(`about: "another build"`);
    const report = await locations();
    expect(report.development).toMatchObject([
      { label: "Main clone", path: folder, state: "present", commit: head },
      { label: "Worktree / install source", path: tree, branch: "work/notes", state: "present", commit },
    ]);
    expect(report.snapshot).toMatchObject({ kind: "trial", commit, folder: installed.snapshot!.folder });
    expect(report.releases).toEqual({ latest: null, installedTags: [] });
    expect(report.files).toEqual(expect.arrayContaining([
      { label: "Configuration", path: join(installed.home!, "config.toml"), state: "present" },
      { label: "State", path: join(installed.home!, "state"), state: "present" },
      { label: "Backups", path: installed.backupFolder, state: "missing" },
    ]));
    expect(JSON.stringify(report)).not.toContain("private-value");
    git("worktree", "remove", tree);
    const after = await locations();
    expect(after.development).toMatchObject([
      { label: "Main clone", path: folder, commit: head },
      { label: "Install source", path: tree, state: "missing" },
    ]);
    expect(after.files).toEqual(report.files);
  } finally {
    core.stop();
  }
});

test("a trial installs committed files with a fresh private home and survives removal of its checkout", async () => {
  const commit = checkout();
  const output: string[] = [];
  const io = { out: (s: string) => output.push(s), err: (s: string) => { throw new Error(s); } };
  await run(def, ["setup"], io, { home });
  const server = await start(def, home, { port: 0 });
  try {
    const { corePort, pagePort } = ports();
    const args = ["app", "install", "trial", id, folder, String(corePort), String(pagePort), "--json"];
    expect(await run(def, args, io, { home, port: server.port })).toBe(0);
    const row = Installation.parse(JSON.parse(output.at(-1)!));
    expect(row).toMatchObject({
      id, name: "notes", source: { declaredVersion: "1.1.0" }, snapshot: { commit, kind: "trial", version: "1.0.0" },
      runtime: { state: "stopped", health: null }, startup: "manual", network: "local", origin: null, corePort, pagePort,
    });
    expect(await readRegistry(home)).toEqual([row]);
    expect(existsSync(join(folder, "node_modules"))).toBe(false);
    expect(readFileSync(join(folder, "src", "main.ts"), "utf8")).toBe("uncommitted");
    rmSync(folder, { recursive: true });
    const snapshot = row.snapshot!.folder;
    expect(readFileSync(join(snapshot, "src", "main.ts"), "utf8")).toContain("unexpected");
    expect(existsSync(join(snapshot, "node_modules", "spacemonkey", "package.json"))).toBe(true);
    for (const file of [".env", ".git", "ran"]) expect(existsSync(join(snapshot, file))).toBe(false);
    expect(loadConfig(row.home!).values).toEqual({ core: { port: corePort }, page: { port: pagePort } });
    const token = ownerToken(row.home!, "notes");
    expect(token).toHaveLength(43);
    const reports = output.join("") + JSON.stringify(await readRegistry(home));
    expect(reports).not.toContain(token!);
    expect(reports).not.toContain("private-value");
  } finally {
    server.stop();
  }
});

test("only the owner can install; occupied ports, locks and existing folders are left alone", async () => {
  const core = new Core(def, home);
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const input = { id, folder, ...ports() };
  const root = join(home, "state", `app-${id}`);
  try {
    expect(apiOf(def).methods[method]?.tool).toBeUndefined();
    for (const caller of [ada, AGENT]) await expect(core.call(caller, method, input)).rejects.toMatchObject({ code: "forbidden" });
    checkout();
    await expect(core.call(OWNER, method, { ...input, corePort: listener.port })).rejects.toMatchObject({ code: "taken" });
    await expect(core.call(OWNER, method, { ...input, pagePort: input.corePort })).rejects.toMatchObject({ code: "taken" });
    const lock = join(home, "state", "installations.lock");
    acquireLock(lock);
    try {
      await expect(core.call(OWNER, method, input)).rejects.toMatchObject({ code: "busy" });
    } finally {
      releaseLock(lock);
    }
    expect(existsSync(root)).toBe(false);
    mkdirSync(root);
    writeFileSync(join(root, "keep"), "mine");
    await expect(core.call(OWNER, method, input)).rejects.toMatchObject({ code: "taken" });
    expect(readFileSync(join(root, "keep"), "utf8")).toBe("mine");
    expect(await readRegistry(home)).toEqual([]);
  } finally {
    listener.stop(true);
    core.stop();
  }
});

test("failed staging leaves an existing route intact and no partial installation", async () => {
  const core = new Core(def, home);
  const input = { id, folder, ...ports() };
  const file = join(home, "state", "installations.json");
  const original = JSON.stringify({ version: 1, installations: [{
    id: "photos", name: "photos", origin: "https://photos.example.net", pagePort: input.corePort,
  }] });
  writeFileSync(file, original);
  try {
    mkdirSync(folder);
    writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "notes", version: "1.0.0", dependencies: { spacemonkey: "^1" } }));
    await expect(core.call(OWNER, method, { ...input, id: "photos" })).rejects.toMatchObject({ code: "taken" });
    await expect(core.call(OWNER, method, input)).rejects.toMatchObject({ code: "taken" });
    await expect(core.call(OWNER, method, { ...input, ...ports() })).rejects.toMatchObject({ code: "invalid" });
    expect(readFileSync(file, "utf8")).toBe(original);
    expect(existsSync(join(home, "state", `app-${id}`))).toBe(false);
  } finally {
    core.stop();
  }
});
