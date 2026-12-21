import { cp, mkdir, rename, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { ensureHome, ensureToken, method, RpcError } from "../../src/index.ts";
import { scaffold } from "../../src/new.ts";
import { inspectSource, Version } from "./inspect.ts";
import { Installation, InstallationId, Port, withRegistry } from "./registry.ts";

const Ready = z.object({ corePort: Port, pagePort: Port, version: Version });
const target = z.object({ id: InstallationId });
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
  await withRegistry(base, async (rows, save) => {
    rows.push(Installation.parse({
      id, name: source.name, home, network: "local", startup: "manual", backups: [],
      snapshot: { folder, version: source.declaredVersion, kind: "preview" },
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

  async function observe(row: Installation) {
    const observedAt = new Date().toISOString();
    if (!running || running.child.exitCode !== null) {
      row.runtime = { observedAt, state: "stopped", version: null, commit: null, health: null };
      return;
    }
    const { corePort, pagePort, version } = running;
    row.corePort = corePort;
    row.pagePort = pagePort;
    let healthy = false;
    try {
      const response = await fetch(`http://127.0.0.1:${pagePort}/`, { redirect: "error", signal: AbortSignal.timeout(2000) });
      healthy = response.ok;
      await response.body?.cancel();
    } catch (error) {
      if (!(error instanceof Error && ("code" in error || error.name === "TimeoutError"))) throw error;
    }
    row.runtime = { observedAt, state: "running", version, commit: null, health: healthy ? "healthy" : "unhealthy" };
  }

  // Only copy a closed store. Tokens, config and browser sessions stay outside the backup.
  const state = join(home, "state");
  async function backup() {
    const item = { id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    await cp(state, join(base, item.id), { recursive: true, force: false, errorOnExist: true });
    return item;
  }

  async function restore(backupId: string) {
    const next = join(home, `restore-${crypto.randomUUID()}`);
    const replaced = { id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    await cp(join(base, backupId), next, { recursive: true });
    const previous = join(base, replaced.id);
    await rename(state, previous);
    try {
      await rename(next, state);
    } catch (error) {
      await rename(previous, state);
      await rm(next, { recursive: true, force: true });
      throw error;
    }
    return replaced;
  }

  type Action = "start" | "stop" | "restart" | "health" | "backup" | "restore";
  let closed = false;
  let active: Promise<Installation> | undefined;
  async function manage(action: Action, requested: string, backupId?: string) {
    if (requested !== id) throw new RpcError("not_found", "No such preview.");
    if (closed || active) throw new RpcError("busy", "Another operation is in progress.");
    active = withRegistry(base, async (rows, save) => {
      const row = rows.find((entry) => entry.id === id);
      if (!row || row.snapshot?.kind !== "preview" || !row.backups) throw new RpcError("invalid_registry", "Missing preview record.");
      const selected = row.backups.find((item) => item.id === backupId);
      if (action === "restore" && !selected) {
        throw new RpcError("not_found", "No such backup.");
      }
      const wasRunning = running?.child.exitCode === null;
      try {
        if (action !== "start" && action !== "health") await stop();
        if (action === "backup") row.backups.unshift(await backup());
        if (action === "restore" && selected) row.backups.unshift(await restore(selected.id));
        if (action === "start" || action === "restart" || (wasRunning && (action === "backup" || action === "restore"))) {
          if (running?.child.exitCode !== null) running = await launch(folder, home, row);
        }
      } finally {
        // A failed restart must not hide the stopped state or a just-created recovery copy.
        await observe(row);
        await save();
      }
      return row;
    });
    try {
      return await active;
    } finally {
      active = undefined;
    }
  }

  const operation = (action: Exclude<Action, "restore">, about: string) => method({
    about, who: ["operator"], changes: true, input: target, output: Installation,
    run: (_, input) => manage(action, input.id),
  });
  return {
    methods: {
      "app.start": operation("start", "Start the preview."),
      "app.stop": operation("stop", "Stop the preview without losing data."),
      "app.restart": operation("restart", "Restart the preview."),
      "app.health": operation("health", "Check the preview's current health."),
      "app.backup": operation("backup", "Pause the preview and back up its data."),
      "app.restore": method({
        about: "Restore a selected backup, keeping the data it replaces.", who: ["operator"], changes: true,
        input: target.extend({ backup: z.uuid(), confirm: z.literal(true) }), output: Installation,
        run: (_, input) => manage("restore", input.id, input.backup),
      }),
    },
    async close() {
      closed = true;
      try { await active; } finally { await stop(); }
    },
  };
}
