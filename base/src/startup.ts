import { createHash } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { method, RpcError } from "../../src/index.ts";
import { track } from "./activity.ts";
import { Commit, Installation, InstallationId } from "./registry.ts";
import { checkSelection, withTrial } from "./trial.ts";

const Mode = z.enum(["manual", "scheduled-task"]);
type Mode = z.infer<typeof Mode>;

export async function windowsTask(root: string, mode: Mode | "validate", station?: "local" | "tailscale" | "dev-tunnel") {
  if (process.platform !== "win32") throw new RpcError("unsupported", "Scheduled tasks require Windows.");
  const shell = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const name = "SpaceMonkey-" + createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 24);
  const child = Bun.spawn([shell, "-NoProfile", "-NonInteractive", "-File", join(import.meta.dir, "startup.ps1")], {
    env: { ...process.env, BASE_TASK: name, BASE_BUN: process.execPath, BASE_ROOT: root, BASE_MODE: mode,
      BASE_STATION: station, BASE_MAIN: join(import.meta.dir, "main.ts") },
    stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 15_000, windowsHide: true,
  });
  const code = await child.exited;
  if (code === 3) throw new RpcError("taken", "A different or disabled Windows task has this name. It was not changed.");
  if (code !== 0) throw new RpcError("startup_failed", "Windows could not configure startup. Check Task Scheduler and script permissions.");
}

async function prepareLogin(root: string) {
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, "login.ts")], target: "bun" });
  if (!build.success || build.outputs.length !== 1) throw new RpcError("startup_failed", "Cannot prepare the sign-in launcher.");
  const temp = join(root, `login-${crypto.randomUUID()}.tmp`);
  try {
    await writeFile(temp, new Uint8Array(await build.outputs[0]!.arrayBuffer()), { flag: "wx", mode: 0o600 });
    await rename(temp, join(root, "login.js"));
  } finally {
    await rm(temp, { force: true });
  }
}

export function startupMethod(schedule: (root: string, mode: Mode) => Promise<void> = windowsTask) {
  return method({
    about: "Choose manual startup or a Windows scheduled task at your next sign-in.",
    input: z.object({ id: InstallationId, mode: Mode, confirm: z.literal(true), installed: Commit.optional() }), changes: true, output: Installation,
    run: (ctx, { id, mode, installed }) => track(ctx, id, "startup", () => withTrial(ctx.home, id, async (row, save, app) => {
      checkSelection(ctx, installed, app);
      if (mode === "scheduled-task") await prepareLogin(app.root);
      const previous = row.startup;
      await schedule(app.root, mode);
      row.startup = mode;
      try {
        await save();
      } catch (error) {
        if (previous !== mode) await schedule(app.root, mode === "manual" ? "scheduled-task" : "manual");
        throw error;
      }
      return row;
    })),
    show: (row: Installation) => `${row.id}: ${row.startup === "manual" ? "manual startup" : "starts at Windows sign-in"}.`,
  });
}
