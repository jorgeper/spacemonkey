import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { def } from "../base/src/app.ts";
import { revealCommand } from "../base/src/locations.ts";
import { launchDashboard, launchPreview, launchRehearsal } from "../base/src/preview.ts";
import { Installation } from "../base/src/registry.ts";
import { ensureHome, ensureToken } from "../src/index.ts";
import { tmpEmptyDir } from "./helpers.ts";

test("the rehearsal installs and updates generated Notes, then restores after rollback without its checkout", async () => {
  const page = await launchRehearsal(def);
  const { origin, hash } = new URL(page.url);
  const id = "notes";
  let home: string;
  let address: string;
  try {
    const login = await fetch(`${origin}/signin`, {
      method: "POST", headers: { origin, authorization: `Bearer ${hash.slice(1)}` },
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const rpc = (url: string, method: string, params: object) => fetch(`${url}/rpc`, {
      method: "POST", headers: { origin: url, "content-type": "application/json", cookie: url === origin ? cookie : "" },
      body: JSON.stringify({ method, params }),
    }).then(r => r.json() as Promise<{ result?: object; error?: { code: string } }>);
    const run = async (method: string, params = {}) => {
      const reply = await rpc(origin, `app.${method}`, { id, ...params });
      expect(reply.error).toBeUndefined();
      return Installation.parse(reply.result);
    };
    expect((await rpc(origin, "base.info", {})).result).toMatchObject({ rehearsal: "ready" });
    expect((await rpc(origin, "app.rehearse", { id })).error?.code).toBe("invalid");
    expect((await rpc(origin, "app.rehearse", { id, confirm: true, folder: "other" })).error?.code).toBe("invalid");
    const installed = await run("rehearse", { confirm: true });
    home = dirname(installed.source!.folder);
    expect(installed.snapshot).toMatchObject({ kind: "trial", version: "0.1.0" });
    expect(installed.runtime?.state).toBe("stopped");
    expect((await rpc(origin, "app.startup", { id, mode: "scheduled-task", confirm: true, installed: installed.snapshot!.commit })).error?.code).toBe("forbidden");
    expect((await rpc(origin, "base.info", {})).result).toMatchObject({ home, rehearsal: "installed" });
    expect((await rpc(origin, "app.rehearse", { id, confirm: true })).error?.code).toBe("taken");
    expect((await run("start")).runtime).toMatchObject({ health: "healthy", admin: "local" });
    expect((await rpc(origin, "app.network", { id })).result).toMatchObject({
      tailscale: { state: "local-only" }, "dev-tunnel": { state: "local-only" },
    });
    expect((await rpc(origin, "app.route", { id })).error?.code).toBe("forbidden");
    address = `http://127.0.0.1:${installed.pagePort}`;
    expect((await fetch(`${address}/admin`)).status).toBe(200);
    expect((await rpc(address, "admin.inspect", {})).result).toMatchObject({ service: "notes", version: "0.1.0" });
    const add = async (text: string) => expect((await rpc(address, "note.add", { text })).result).toMatchObject({ text });
    const list = async () => (await rpc(address, "note.list", {})).result;
    await add("first");
    const backup = (await run("backup")).backups![0]!.id;
    const candidate = (await rpc(origin, "app.candidate", { id })).result;
    expect(candidate).toMatchObject({ installed: installed.snapshot!.commit });
    const updated = await run("apply", { ...candidate, confirm: true });
    expect(updated.history?.map(build => build.version)).toEqual(["0.2.0", "0.1.0"]);
    expect(updated.runtime).toMatchObject({ version: "0.2.0", health: "healthy" });
    expect(await list()).toMatchObject([{ text: "first" }]);
    await add("second");
    renameSync(installed.source!.folder, join(home, "removed"));
    expect((await rpc(origin, "app.candidate", { id })).error?.code).toBe("unavailable");
    await run("rollback", { commit: installed.snapshot!.commit, confirm: true });
    expect(await list()).toMatchObject([{ text: "second" }, { text: "first" }]);
    await run("restore", { backup, confirm: true });
    expect(await list()).toMatchObject([{ text: "first" }]);
    const removed = await run("uninstall", { installed: installed.snapshot!.commit, confirm: true });
    expect(removed.snapshot).toBeNull();
    expect(existsSync(installed.home!)).toBe(true);
    expect(existsSync(installed.backupFolder!)).toBe(true);
    expect((await rpc(origin, "base.info", {})).result).toMatchObject({
      removed: { home: installed.home, backupFolder: installed.backupFolder },
    });
    expect((await rpc(origin, "app.rehearse", { id, confirm: true })).error?.code).toBe("not_found");
  } finally {
    await page.close();
  }
  expect(existsSync(home)).toBe(false);
  await expect(fetch(address)).rejects.toThrow();
}, 60_000);

test("the file manager opens folders but selects files without launching them", () => {
  const path = join("sample notes", "config.toml");
  expect(revealCommand("darwin", path, true)).toEqual(["/usr/bin/open", "-R", path]);
  expect(revealCommand("darwin", "sample notes", false)).toEqual(["/usr/bin/open", "sample notes"]);
  if (process.platform === "win32") {
    expect(revealCommand("win32", path, true)).toEqual([join(process.env.SystemRoot!, "explorer.exe"), "/select,", path]);
    expect(revealCommand("win32", "sample notes", false)).toEqual([join(process.env.SystemRoot!, "explorer.exe"), "sample notes"]);
  }
});

test("the signed-in dashboard reads the selected registry without granting trial controls or discarding its home", async () => {
  const home = tmpEmptyDir();
  ensureHome(home);
  ensureToken(home, def.name);
  const file = join(home, "state", "installations.json");
  const row = { id: "notes", name: "notes", snapshot: { kind: "release", version: "1.2.0", folder: join(home, "absent") } };
  const data = JSON.stringify({ version: 1, installations: [row] });
  writeFileSync(file, data);
  try {
    const page = await launchDashboard({ ...def, port: 0 }, home);
    try {
      const { origin, hash } = new URL(page.url);
      const login = await fetch(`${origin}/signin`, {
        method: "POST", headers: { origin, authorization: `Bearer ${hash.slice(1)}` },
      });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      const rpc = (method: string) => fetch(`${origin}/rpc`, {
        method: "POST", headers: { origin, "content-type": "application/json", cookie },
        body: JSON.stringify({ method, params: { id: row.id } }),
      }).then(r => r.json());
      expect(await rpc("base.info")).toMatchObject({ result: { home, preview: false } });
      expect(await rpc("app.locations")).toMatchObject({ result: {
        snapshot: row.snapshot, development: [], releases: null,
        files: expect.arrayContaining([{ label: "Installed code", path: row.snapshot.folder, state: "missing" }]),
      } });
      expect(await rpc("app.logs")).toMatchObject({ result: [] });
      for (const command of ["app.start", "app.startup", "app.uninstall", "source.inspect", "source.connect", "source.change", "app.update", "app.route", "app.release", "token.create"]) {
        expect(await rpc(command)).toMatchObject({ error: { code: "forbidden" } });
      }
    } finally {
      await page.close();
    }
    expect(readFileSync(file, "utf8")).toBe(data);
    expect(existsSync(row.snapshot.folder)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the Windows feedback preview manages only a disposable, generated app", async () => {
  const preview = await launchPreview(def);
  const { origin, hash } = new URL(preview.url);
  const signin = (from: string) => fetch(`${origin}/signin`, {
    method: "POST", headers: { origin: from, authorization: `Bearer ${hash.slice(1)}` },
  });
  let cookie = "";
  const rpc = (url: string, method: string, params: object = {}) => fetch(`${url}/rpc`, {
    method: "POST", headers: { origin: url, "content-type": "application/json", cookie: url === origin ? cookie : "" },
    body: JSON.stringify({ method, params }),
  }).then((r) => r.json() as Promise<{ ok: boolean; result?: unknown; error?: { code: string } }>);
  const command = async (action: string, params: object = {}) => {
    const reply = await rpc(origin, `app.${action}`, { id: "notes", ...params });
    expect(reply.ok).toBe(true);
    return Installation.parse(reply.result);
  };
  let home: string;
  try {
    expect((await fetch(origin)).status).toBe(200);
    expect((await rpc(origin, "app.list")).error?.code).toBe("signed_out");
    expect((await signin("https://example.net")).status).toBe(403);
    const login = await signin(origin);
    expect(login.status).toBe(204);
    cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    expect((await signin(origin)).status).toBe(403);
    for (const method of ["source.inspect", "app.install.trial", "token.create"]) {
      expect((await rpc(origin, method)).error?.code).toBe("forbidden");
    }
    const app = await command("health");
    home = app.home!;
    expect((await rpc(origin, "base.info")).result).toEqual({ home: dirname(home), preview: true });
    expect((await rpc(origin, "app.locations", { id: "notes" })).result).toMatchObject({
      source: null, development: [], snapshot: { kind: "preview" }, runtime: { state: "running" },
    });
    for (const path of [dirname(dirname(home)), join(home, "config.toml"), join(home, ".env")]) {
      expect((await rpc(origin, "app.reveal", { id: "notes", path })).error?.code).toBe("unavailable");
    }
    expect(app.runtime?.health).toBe("healthy");
    expect((await rpc(origin, "app.diagnostics")).result).toEqual([]);
    const page = `http://127.0.0.1:${app.pagePort}`;
    expect((await rpc(page, "note.add", { text: "Before" })).ok).toBe(true);
    const saved = await command("backup");
    const first = saved.backups![0]!;
    const backup = first.id;
    expect(first).toMatchObject({ appVersion: app.runtime!.version, formatVersion: 1, reason: "manual" });
    expect(first.folder).toBe(join(saved.backupFolder!, backup));
    const database = join(first.folder!, "state", "notes.db");
    expect(existsSync(database)).toBe(true);
    expect(readdirSync(first.folder!).sort()).toEqual(["backup.json", "state"]);
    expect(readdirSync(join(first.folder!, "state"))).not.toContain("installations.json");
    const manifest = join(first.folder!, "backup.json");
    const original = readFileSync(manifest, "utf8");
    expect((await rpc(page, "note.add", { text: "After" })).ok).toBe(true);
    expect((await command("restart")).pagePort).toBe(app.pagePort);
    expect((await rpc(page, "note.list")).result).toHaveLength(2);
    expect((await rpc(origin, "app.restore", { id: "notes", backup })).error?.code).toBe("invalid");
    for (const mismatch of [{ formatVersion: 2 }, { appVersion: "2.0.0" }, { installation: "other" }, { reason: "before-restore" }]) {
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), ...mismatch }));
      const refused = await rpc(origin, "app.restore", { id: "notes", backup, confirm: true });
      expect(refused.error?.code).toBe("incompatible_backup");
      expect((await rpc(page, "note.list")).result).toHaveLength(2);
    }
    writeFileSync(manifest, original);
    renameSync(database, database + ".missing");
    expect((await rpc(origin, "app.restore", { id: "notes", backup, confirm: true })).error?.code).toBe("incompatible_backup");
    expect((await rpc(page, "note.list")).result).toHaveLength(2);
    renameSync(database + ".missing", database);
    const restored = await command("restore", { backup, confirm: true });
    const log = (await rpc(origin, "app.logs", { id: "notes" })).result;
    expect(log).toContainEqual({ at: expect.any(String), action: "restore", result: "incompatible_backup" });
    expect(JSON.stringify(log)).not.toContain(backup);
    expect((await rpc(origin, "app.logs", { id: "other" })).error?.code).toBe("not_found");
    expect((await rpc(page, "note.list")).result).toMatchObject([{ text: "Before" }]);
    expect(restored.backups).toHaveLength(2);
    expect(restored.backups![0]).toMatchObject({ appVersion: first.appVersion, formatVersion: 1, reason: "before-restore" });
    await command("restore", { backup: restored.backups![0]!.id, confirm: true });
    expect((await rpc(page, "note.list")).result).toHaveLength(2);
    expect((await command("stop")).runtime?.state).toBe("stopped");
    expect((await command("stop")).runtime?.state).toBe("stopped");
    const busy = Bun.listen({ hostname: "127.0.0.1", port: app.pagePort!, socket: { data() {} } });
    try {
      expect((await rpc(origin, "app.start", { id: "notes" })).error?.code).toBe("start_failed");
      expect((await command("status")).runtime?.state).toBe("stopped");
    } finally {
      busy.stop(true);
    }
    expect((await command("start")).runtime?.health).toBe("healthy");
    expect((await rpc(page, "note.list")).result).toHaveLength(2);
  } finally {
    await preview.close();
  }
  expect(existsSync(home)).toBe(false);
}, 30_000);
