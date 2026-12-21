import { cp, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { paths, RpcError } from "../../src/index.ts";
import { Backup, InstallationId } from "./registry.ts";

const Manifest = Backup.omit({ folder: true }).required().extend({
  installation: InstallationId,
  formatVersion: z.literal(1),
});

// The caller closes the app first. Only the state folder moves, never settings or browser sessions.
export function stateBackups(root: string, home: string, installation: string, app: { name: string; declaredVersion: string }) {
  const state = join(home, "state");
  const database = basename(paths(home, app.name).db);
  const appVersion = app.declaredVersion;

  async function save(reason: "manual" | "before-restore") {
    const item = Manifest.parse({
      installation, id: crypto.randomUUID(), createdAt: new Date().toISOString(), appVersion, formatVersion: 1, reason,
    });
    const folder = join(root, item.id);
    await mkdir(root, { recursive: true, mode: 0o700 });
    await mkdir(folder, { mode: 0o700 });
    try {
      await writeFile(join(folder, "backup.json"), JSON.stringify(item) + "\n", { flag: "wx", mode: 0o600 });
      const destination = join(folder, "state");
      if (reason === "manual") await cp(state, destination, { recursive: true });
      else await rename(state, destination);
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
    const { installation: _, ...record } = item;
    return { ...record, folder };
  }

  async function check(record: z.infer<typeof Backup>) {
    const folder = join(root, record.id);
    const file = join(folder, "backup.json");
    const invalid = new RpcError("incompatible_backup", "This backup is incomplete or does not match this installation, app version or backup format.");
    try {
      if (record.folder !== folder || !(await lstat(folder)).isDirectory() ||
          !(await lstat(join(folder, "state"))).isDirectory()) throw invalid;
      const info = await lstat(file);
      const db = await lstat(join(folder, "state", database));
      if (!info.isFile() || info.size > 4096 || !db.isFile() || !db.size) throw invalid;
      const parsed = Manifest.safeParse(JSON.parse(await readFile(file, "utf8")));
      if (!parsed.success || parsed.data.installation !== installation || parsed.data.id !== record.id ||
          parsed.data.createdAt !== record.createdAt || parsed.data.reason !== record.reason || parsed.data.appVersion !== appVersion ||
          parsed.data.appVersion !== record.appVersion || parsed.data.formatVersion !== record.formatVersion) throw invalid;
    } catch (error) {
      if (error instanceof SyntaxError || (error instanceof Error && "code" in error)) throw invalid;
      throw error;
    }
  }

  async function restore(record: z.infer<typeof Backup>, stop: () => Promise<void>) {
    await check(record);
    const next = join(home, `restore-${crypto.randomUUID()}`);
    try {
      await cp(join(root, record.id, "state"), next, { recursive: true });
      await stop();
      const replaced = await save("before-restore");
      try {
        await rename(next, state);
      } catch (error) {
        await rename(join(replaced.folder, "state"), state);
        throw error;
      }
      return replaced;
    } finally {
      await rm(next, { recursive: true, force: true });
    }
  }

  return { backup: () => save("manual"), restore };
}
