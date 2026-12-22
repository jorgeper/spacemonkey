import { z } from "zod";
import { method, RpcError } from "../../src/index.ts";
import { type Action, Activity, recent, track } from "./activity.ts";
import { stateBackups } from "./backups.ts";
import { summary } from "./inventory.ts";
import { AdminOrigin, Installation, InstallationId } from "./registry.ts";

type Live = { corePort: number; pagePort: number; version: string; commit?: string; admin?: string | null };
type Process = {
  current(): Promise<Live | null>;
  start(): Promise<void>;
  stop(): Promise<void>;
  canBackup: boolean;
};

export async function observe(row: Installation, live: Live | null) {
  const observedAt = new Date().toISOString();
  if (!live) {
    row.runtime = { observedAt, state: "stopped", version: null, commit: null, health: null };
    return;
  }
  const { corePort, pagePort, version, commit } = live;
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
  const admin = live.admin === `http://127.0.0.1:${pagePort}` ? "local" : live.admin;
  row.runtime = { observedAt, state: "running", version, commit: commit ?? null, health: healthy ? "healthy" : "unhealthy",
    admin: AdminOrigin.safeParse(admin).data ?? null };
}

export async function operate(row: Installation, save: () => Promise<void>, app: Process, action: Action, backupId?: string) {
  const live = await app.current();
  try {
    if (action === "stop" || action === "restart") await app.stop();
    if (action === "restart" || (action === "start" && !live)) await app.start();
    if (action === "backup" || action === "restore") {
      if (!app.canBackup || !row.backups || !row.backupFolder || !row.home || !row.snapshot?.version) {
        throw new RpcError("unsupported", "Start a build that declares its complete backup is in the default state folder.");
      }
      const backups = stateBackups(row.backupFolder, row.home, row.id, row.name, row.snapshot.version, row.snapshot.commit ?? undefined);
      if (action === "backup") {
        await app.stop();
        try {
          row.backups.unshift(await backups.backup());
        } finally {
          if (live) await app.start();
        }
      } else {
        const selected = row.backups.find((item) => item.id === backupId);
        if (!selected) throw new RpcError("not_found", "No such backup.");
        row.backups.unshift(await backups.restore(selected, app.stop));
        if (live) await app.start();
      }
    }
  } finally {
    // A failed restart must not hide the stopped state or a just-created recovery copy.
    await observe(row, await app.current());
    await save();
  }
  return row;
}

type Manage = (home: string, action: Action, id: string, backupId?: string) => Promise<Installation>;

export function lifecycle(manage: Manage, who?: readonly string[]) {
  const target = z.object({ id: InstallationId });
  const saved = (row: Installation) => `${summary(row)}\nBackup: ${row.backups![0]!.id} at ${row.backups![0]!.folder}`;
  const operation = (action: Exclude<Action, "restore">, about: string) => method({
    about, who, changes: true, input: target, output: Installation,
    run: (ctx, input) => track(ctx, input.id, action, () => manage(ctx.home, action, input.id)),
    show: action === "backup" ? saved : summary,
  });
  return {
    "app.start": operation("start", "Start a managed app."),
    "app.stop": operation("stop", "Stop a managed app without losing data."),
    "app.restart": operation("restart", "Restart a managed app."),
    "app.health": operation("health", "Check a managed app's current health."),
    "app.backup": operation("backup", "Pause a managed app and back up its state."),
    "app.restore": method({
      about: "Restore a selected backup, keeping the data it replaces.", who, changes: true,
      input: target.extend({ backup: z.uuid(), confirm: z.literal(true) }), output: Installation,
      run: (ctx, input) => track(ctx, input.id, "restore", () => manage(ctx.home, "restore", input.id, input.backup)),
      show: (row: Installation) => `Restored. The replaced data was saved.\n${saved(row)}`,
    }),
    "app.logs": method({
      about: "Show the last 50 Base operations for an installation, newest first.", who, input: target, output: z.array(Activity),
      async run(ctx, input) {
        await ctx.call("app.status", input);
        return recent(ctx, input.id);
      },
      show: (events: Activity[]) => events.map((e) => `${e.at}  ${e.action}: ${e.result.replaceAll("_", " ")}`).join("\n") || "No activity yet.",
    }),
  };
}
