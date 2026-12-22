import { existsSync } from "node:fs";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Ctx, paths, RpcError } from "../../src/index.ts";
import { envName } from "../../src/home.ts";
import { lockHolder } from "../../src/lock.ts";
import { lifecycle, operate } from "./lifecycle.ts";
import { type Installation, withRegistry } from "./registry.ts";

const Started = z.object({
  run: z.uuid(), pid: z.int().positive(), canBackup: z.boolean(), admin: z.string().nullish(),
  proxies: z.array(z.enum(["tailscale", "dev-tunnel"])).optional(),
});
const unmanaged = () => new RpcError("unmanaged", "Expected a local trial installed by this Base home with matching folders, build and ports.");

async function record(file: string) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > 4096) throw unmanaged();
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

export async function trialProcess(base: string, row: Installation) {
  const { id, name, snapshot, corePort, pagePort } = row;
  const root = join(await realpath(base), "state", `app-${id}`);
  const home = join(root, "home");
  const folder = join(root, "snapshot");
  if ((snapshot?.kind !== "trial" && snapshot?.kind !== "release") || !snapshot.commit || !snapshot.version || !corePort || !pagePort ||
      row.network !== "local" || row.origin || !["manual", "scheduled-task"].includes(row.startup ?? "") || snapshot.folder !== folder ||
      row.home !== home || row.backupFolder !== join(root, "backups")) throw unmanaged();
  for (const dir of [root, home, join(home, "state"), folder]) {
    if (!(await lstat(dir)).isDirectory()) throw unmanaged();
  }
  const { version, commit } = snapshot;
  const expected = z.object({
    id: z.literal(id), name: z.literal(name), version: z.literal(version), commit: z.literal(commit),
    corePort: z.literal(corePort), pagePort: z.literal(pagePort),
    kind: snapshot.kind === "release" ? z.literal("release") : z.literal("trial").optional(),
  });
  if (!expected.safeParse(await record(join(root, "trial.json"))).success) throw unmanaged();
  const started = join(root, "started.json");
  const lock = paths(home, name).lock;
  async function receipt() {
    if (!existsSync(started)) return null;
    const parsed = expected.extend(Started.shape).safeParse(await record(started));
    if (!parsed.success) throw unmanaged();
    return parsed.data;
  }
  async function current() {
    const holder = lockHolder(lock);
    if (!holder) return null;
    const last = await receipt();
    if (last?.pid !== holder.pid) throw new RpcError("busy", "The app home is in use by an unrecognized process.");
    return last;
  }

  async function start() {
    if (!existsSync(join(folder, "node_modules", "spacemonkey", "package.json"))) throw unmanaged();
    const run = crypto.randomUUID();
    const child = Bun.spawn([process.execPath, "--no-install", join(import.meta.dir, "trial-host.ts"), run], {
      cwd: folder, detached: true, windowsHide: true, stdin: "ignore", stdout: "ignore", stderr: "ignore",
      env: {
        SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP,
        [`${envName(name)}_HOME`]: home,
      },
    });
    const deadline = Date.now() + 15_000;
    try {
      while (child.exitCode === null && Date.now() < deadline) {
        const last = await receipt();
        if (last?.run === run && last.pid === child.pid && lockHolder(lock)?.pid === child.pid) {
          child.unref();
          return;
        }
        await Bun.sleep(50);
      }
      throw new RpcError("start_failed", "Could not start the trial. Check the installed app definition, dependencies and both ports.");
    } catch (error) {
      if (child.exitCode === null) child.kill();
      await child.exited;
      throw error;
    }
  }

  async function stop() {
    const live = await current();
    if (!live) return;
    await writeFile(join(root, `stop-${live.run}`), "", { mode: 0o600 });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (!lockHolder(lock)) return;
      await Bun.sleep(50);
    }
    throw new RpcError("stop_failed", "The app did not release its home. No process was forced to exit.");
  }

  return { root, home, folder, version, commit, current, start, stop, canBackup: (await receipt())?.canBackup === true };
}

export type TrialProcess = Awaited<ReturnType<typeof trialProcess>>;

export function checkSelection(ctx: Ctx, installed: string | undefined, app: TrialProcess) {
  if (installed === undefined && ctx.caller.kind === "owner") return;
  if (installed !== app.commit) throw new RpcError("changed", "The installed build changed. Review Installation again.");
}

export function withTrial(base: string, id: string,
  change: (row: Installation, save: () => Promise<void>, app: TrialProcess, rows: Installation[], retained: Installation[]) => Promise<Installation>) {
  return withRegistry(base, async (rows, save, retained) => {
    const row = rows.find((entry) => entry.id === id);
    if (!row) throw new RpcError("not_found", "No installation is recorded with that ID.");
    try {
      return await change(row, save, await trialProcess(base, row), rows, retained);
    } catch (error) {
      if (error instanceof RpcError) throw error;
      if (error instanceof SyntaxError || (error instanceof Error && "code" in error)) {
        throw new RpcError("trial_failed", "Cannot manage this trial. Check its private folders and permissions.");
      }
      throw error;
    }
  });
}

export const trials = lifecycle((base, action, id, backup) =>
  withTrial(base, id, (row, save, app) => operate(row, save, app, action, backup)));
