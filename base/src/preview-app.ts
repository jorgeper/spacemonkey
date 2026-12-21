import { mkdir, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { ensureHome, ensureToken, RpcError } from "../../src/index.ts";
import { scaffold } from "../../src/new.ts";
import { inspectSource, Version } from "./inspect.ts";
import { lifecycle, operate } from "./lifecycle.ts";
import { Installation, Port, withRegistry } from "./registry.ts";
import { git } from "./snapshot.ts";

const Ready = z.object({ corePort: Port, pagePort: Port, version: Version });
const kit = resolve(import.meta.dir, "..", "..");

async function launch(folder: string, home: string, row: Installation) {
  const ready = Promise.withResolvers<unknown>();
  const child = Bun.spawn([
    process.execPath, "--no-install", join(import.meta.dir, "preview-host.ts"), home,
    String(row.corePort ?? 0), String(row.pagePort ?? 0),
  ], {
    cwd: folder, stdin: "ignore", stdout: "ignore", stderr: "ignore",
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP },
    ipc: (message) => ready.resolve(message),
  });
  const timeout = setTimeout(() => ready.resolve(null), 15_000);
  const result = Ready.safeParse(await Promise.race([ready.promise, child.exited]));
  clearTimeout(timeout);
  if (!result.success) {
    if (child.exitCode === null) child.kill();
    await child.exited;
    throw new RpcError("start_failed", "The app could not start. Check that both ports are free and try again.");
  }
  return { child, ...result.data };
}

export async function previewApp(base: string) {
  const id = "notes";
  let generatorCommit: string | undefined;
  try {
    generatorCommit = (await git(kit, ["--git-dir=.git", "rev-parse", "--verify", "HEAD^{commit}"])).toString().trim();
  } catch (error) {
    // A packaged generator need not have Git or a checkout.
    if (!(error instanceof RpcError || (error instanceof Error && "code" in error && error.code === "ENOENT"))) throw error;
  }
  const folder = scaffold(id, join(base, "generated"), kit);
  const home = join(base, "data");
  const deps = join(folder, "node_modules");
  await mkdir(deps);
  for (const name of ["spacemonkey", "tofu", "zod"]) {
    const source = name === "spacemonkey" ? kit : join(kit, "node_modules", name);
    await symlink(source, join(deps, name), "junction");
  }
  ensureHome(home);
  ensureToken(home, id);
  const source = await inspectSource(folder);
  const backupFolder = join(base, "backups", id);
  await withRegistry(base, async (rows, save) => {
    rows.push(Installation.parse({
      id, name: source.name, home, network: "local", startup: "manual", backupFolder, backups: [],
      snapshot: { folder, version: source.declaredVersion, kind: "preview", generatorCommit },
    }));
    await save();
  });

  let running: Awaited<ReturnType<typeof launch>> | undefined;
  async function stop() {
    if (!running) return;
    const { child } = running;
    if (child.exitCode === null) child.send("stop");
    const timer = setTimeout(() => child.kill(), 5000);
    await child.exited;
    clearTimeout(timer);
    running = undefined;
  }

  let closed = false;
  let active: Promise<Installation> | undefined;
  const methods = lifecycle(async (_, action, requested, backupId) => {
    if (requested !== id) throw new RpcError("not_found", "No such preview.");
    if (closed || active) throw new RpcError("busy", "Another operation is in progress.");
    active = withRegistry(base, async (rows, save) => {
      const row = rows.find((entry) => entry.id === id);
      if (!row || row.snapshot?.kind !== "preview" || row.home !== home || row.backupFolder !== backupFolder) {
        throw new RpcError("invalid_registry", "Missing preview record.");
      }
      return operate(row, save, {
        current: async () => running?.child.exitCode === null ? running : null,
        start: async () => { running = await launch(folder, home, row); },
        stop, canBackup: true,
      }, action, backupId);
    });
    try {
      return await active;
    } finally {
      active = undefined;
    }
  }, ["operator"]);
  return {
    methods,
    async close() {
      closed = true;
      try { await active; } finally { await stop(); }
    },
  };
}
