import { Database } from "bun:sqlite";
import { cp, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { paths, RpcError } from "../../src/index.ts";
import { Backup, InstallationId } from "./registry.ts";

const Manifest = Backup.omit({ folder: true }).required().extend({
  installation: InstallationId,
  commit: Backup.shape.commit,
  formatVersion: z.literal(1),
});

async function checkState(folder: string, database: string) {
  if (!(await lstat(folder)).isDirectory()) throw new RpcError("invalid_state", "Expected a local state folder.");
  const db = await lstat(join(folder, database));
  if (!db.isFile() || !db.size ||
      (await readdir(folder, { recursive: true, withFileTypes: true })).some((entry) => !entry.isFile() && !entry.isDirectory())) {
    throw new RpcError("invalid_state", "Expected the default database and ordinary files in the app's state folder.");
  }
}

// Check the staged copy, not a database that is still serving requests.
function checkDatabase(file: string) {
  const db = new Database(file, { readonly: true });
  try {
    if (db.query("PRAGMA quick_check").values()[0]?.[0] !== "ok" ||
        !db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'spacemonkey_meta'").get()) {
      throw new RpcError("incompatible_backup", "The backup does not contain a valid app database.");
    }
  } finally {
    db.close();
  }
}

// Only the closed state folder moves, never settings or browser sessions.
export function stateBackups(root: string, home: string, installation: string, name: string, appVersion: string, commit?: string) {
  const state = join(home, "state");
  const database = basename(paths(home, name).db);

  async function save(reason: z.infer<typeof Manifest>["reason"]) {
    const item = Manifest.parse({
      installation, id: crypto.randomUUID(), createdAt: new Date().toISOString(), appVersion, commit, formatVersion: 1, reason,
    });
    await checkState(state, database);
    const folder = join(root, item.id);
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (!(await lstat(root)).isDirectory()) throw new RpcError("invalid_state", "Expected a local backup folder.");
    await mkdir(folder, { mode: 0o700 });
    try {
      await writeFile(join(folder, "backup.json"), JSON.stringify(item) + "\n", { flag: "wx", mode: 0o600 });
      const destination = join(folder, "state");
      if (reason !== "before-restore") {
        await cp(state, destination, { recursive: true });
        checkDatabase(join(destination, database));
      } else await rename(state, destination);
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
    const invalid = new RpcError("incompatible_backup", "This backup is incomplete or does not match this installation, build or backup format.");
    try {
      if (record.folder !== folder || !(await lstat(root)).isDirectory() || !(await lstat(folder)).isDirectory()) throw invalid;
      const info = await lstat(file);
      if (!info.isFile() || info.size > 4096) throw invalid;
      await checkState(join(folder, "state"), database);
      const parsed = Manifest.safeParse(JSON.parse(await readFile(file, "utf8")));
      if (!parsed.success || parsed.data.installation !== installation || parsed.data.id !== record.id ||
          parsed.data.commit !== commit || parsed.data.commit !== record.commit ||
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
      try {
        checkDatabase(join(next, database));
      } catch (error) {
        if (error instanceof Error && "code" in error) throw new RpcError("incompatible_backup", "The backup database cannot be opened or is damaged.");
        throw error;
      }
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

  return { backup: (reason: "manual" | "before-update" | "before-rollback" = "manual") => save(reason), restore };
}
