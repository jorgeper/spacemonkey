import { expect, spyOn, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { def } from "../base/src/app.ts";
import * as packages from "../base/src/package.ts";
import { rehearsalInstall } from "../base/src/rehearsal.ts";
import { Installation, readRegistry } from "../base/src/registry.ts";
import { appPaths, commitFiles, git, safePath } from "../base/src/snapshot.ts";
import * as source from "../base/src/source.ts";
import { Core, ensureHome } from "../src/index.ts";
import { AGENT, OWNER, tmpEmptyDir } from "./helpers.ts";

test.skipIf(!packages.machine)("Library installs generated releases without a checkout and retains notes across rollback and reinstall", async () => {
  const root = tmpEmptyDir();
  const home = join(root, "target");
  ensureHome(home);
  const core = new Core(def, home);
  const repository = "example/notes";
  const id = "notes";
  const assets: Buffer<ArrayBuffer>[] = [];
  const github = spyOn(source, "github");
  const asset = spyOn(packages, "asset");
  try {
    await rehearsalInstall(root);
    const folder = join(root, "checkout");
    const manifest = await Bun.file(join(folder, "package.json")).text();
    const releases: object[] = [];
    for (const [index, ref] of ["HEAD", "main"].entries()) {
      const version = `0.${index + 1}.0`;
      const commit = (await git(folder, ["rev-parse", ref])).toString().trim();
      const files = await commitFiles(folder, commit, appPaths, "src/main.ts");
      const bytes = await packages.bundle(id, version, { commit, files });
      assets.push(bytes);
      releases.push({ tag_name: `v${version}`, draft: false, prerelease: false, published_at: new Date().toISOString(),
        assets: [{ name: packages.bundleName(id, version), id: index + 1, state: "uploaded", digest: packages.hash(bytes), size: bytes.length }] });
    }
    rmSync(folder, { recursive: true });
    github.mockImplementation(async args => {
      if (args.includes("user/repos?per_page=100")) return repository;
      if (args.includes(`repos/${repository}/contents/package.json`)) return manifest;
      if (args.includes(`repos/${repository}/releases?per_page=50`)) return JSON.stringify(releases);
      throw new Error("Unexpected GitHub request");
    });
    asset.mockImplementation(async (_, n) => assets[n - 1]!);
    const install = { id, name: id, version: "0.1.0", repository, digest: packages.hash(assets[0]!), confirm: true };
    await expect(core.call(AGENT, "app.install", install)).rejects.toMatchObject({ code: "forbidden" });
    await expect(core.call(OWNER, "app.install", { ...install, repository: "other/notes" })).rejects.toMatchObject({ code: "changed" });
    expect(await core.call(OWNER, "library.list", {})).toEqual([repository]);
    expect(asset).not.toHaveBeenCalled();
    asset.mockImplementationOnce(async () => assets[1]!);
    await expect(core.call(OWNER, "app.install", install)).rejects.toMatchObject({ code: "invalid" });
    expect(existsSync(join(home, "state", "app-notes"))).toBe(false);
    const run = async (method: string, params = {}) => Installation.parse(await core.call(OWNER, `app.${method}`, { id, ...params }));
    const row = await run("install", install);
    expect(row.source).toBeNull();
    expect(row.runtime?.state).toBe("stopped");
    expect((await run("start")).runtime?.health).toBe("healthy");
    const origin = `http://127.0.0.1:${row.pagePort}`;
    const notes = async (method: string, params = {}) => (await fetch(`${origin}/rpc`, {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ method, params }),
    })).json();
    expect(await notes("note.add", { text: "keep" })).toMatchObject({ result: { text: "keep" } });
    const review = { id, repository, version: "0.2.0", digest: packages.hash(assets[1]!), installed: row.snapshot!.commit };
    const commit = await core.call(OWNER, "app.verify", review);
    const updated = await run("release", { ...review, commit, confirm: true });
    expect(updated.runtime).toMatchObject({ version: "0.2.0", health: "healthy" });
    expect(await notes("note.list")).toMatchObject({ result: [{ text: "keep" }] });
    await run("rollback", { commit: row.snapshot!.commit, confirm: true });
    await run("uninstall", { confirm: true });
    expect(await readRegistry(home)).toEqual([]);
    expect(await core.call(OWNER, "library.releases", { repository })).toMatchObject({ retained: [{ id, home: row.home }] });
    await expect(run("install", install)).rejects.toMatchObject({ code: "taken" });
    await expect(run("install", { ...install, ...review, reuse: true })).rejects.toMatchObject({ code: "changed" });
    const again = await run("install", { ...install, reuse: true });
    expect(again.backups).toHaveLength(2);
    expect((await run("start")).runtime?.health).toBe("healthy");
    expect(await notes("note.list")).toMatchObject({ result: [{ text: "keep" }] });
  } finally {
    github.mockRestore();
    asset.mockRestore();
    if ((await readRegistry(home)).length) await core.call(OWNER, "app.stop", { id });
    core.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 90_000);

test("package paths reject private files, Windows devices, streams and traversal", () => {
  for (const path of ["src/../escape", "src/.env", "node_modules/aux.js", "src/foo:stream", "src/..\\outside"]) {
    expect(safePath(path, true)).toBe(false);
  }
});
