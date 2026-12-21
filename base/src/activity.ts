import { z } from "zod";
import { type Ctx, RpcError } from "../../src/index.ts";
import type { Installation } from "./registry.ts";

export const activityStore = `
  CREATE TABLE activity (installation TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL) STRICT;
  CREATE INDEX by_installation ON activity(installation);
`;

const Action = z.enum(["start", "stop", "restart", "health", "backup", "restore"]);
export type Action = z.infer<typeof Action>;
const Failure = z.enum(["start_failed", "stop_failed", "incompatible_backup", "invalid_state", "unsupported", "busy", "failed",
  "migration_required", "insufficient_space", "recovered", "recovery_required", "startup_failed", "changed"]);
export const Activity = z.object({
  at: z.iso.datetime(), action: Action.or(z.enum(["startup", "update", "rollback", "uninstall"])),
  result: Failure.or(z.enum(["healthy", "unhealthy", "stopped", "completed"])),
});
export type Activity = z.infer<typeof Activity>;

// Store a bounded history of Base operations, never the app's output, arguments or error text.
function record(ctx: Ctx, id: string, action: Activity["action"], result: Activity["result"]) {
  try {
    ctx.db.transaction(() => {
      ctx.db.run("INSERT INTO activity VALUES (?, ?, ?, ?)", [id, new Date(ctx.clock.now()).toISOString(), action, result]);
      ctx.db.run(`DELETE FROM activity WHERE rowid IN
        (SELECT rowid FROM activity WHERE installation = ? ORDER BY rowid DESC LIMIT -1 OFFSET 50)`, [id]);
    })();
  } catch (error) {
    // An unavailable log must not invite retrying a restore that already completed.
    if (!(error instanceof Error && "code" in error)) throw error;
    ctx.log("Could not record Base activity", { action });
  }
}

export async function track(ctx: Ctx, id: string, action: Activity["action"], perform: () => Promise<Installation>) {
  let row: Installation;
  try {
    row = await perform();
  } catch (error) {
    if (error instanceof RpcError && error.code === "not_found") throw error;
    const failure = error instanceof RpcError ? Failure.safeParse(error.code).data : undefined;
    record(ctx, id, action, failure ?? "failed");
    throw error;
  }
  record(ctx, id, action, action === "health" ? row.runtime?.health ?? "stopped" : "completed");
  return row;
}

export function recent(ctx: Ctx, id: string) {
  return ctx.db.query<Activity, [string]>(
    "SELECT at, action, result FROM activity WHERE installation = ? ORDER BY rowid DESC LIMIT 50",
  ).all(id);
}
