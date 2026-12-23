import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** The names of the tables in a store. */
export const tablesIn = (db: Database): string[] => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name);

/** One change to the store's tables: SQL, or a function given the store, for what SQL alone cannot say. */
export type Migration = string | ((db: Database) => void);

/**
 * Opens an app's SQLite store at `file` and brings it up to date: the kit's own tables (all named
 * `spacemonkey_…`), then each of the app's `migrations` that has not been run, in order, each in a
 * transaction with the count of those run. A migration is never changed once it has been run anywhere: a
 * change to the tables is a new one at the end. A store that was there before the app used the kit has had
 * none run: its first migration is then one that can meet the tables already made (`CREATE TABLE IF NOT
 * EXISTS`, or a function that looks before it changes anything).
 */
export function openStore(file: string, migrations: readonly Migration[] = []): Database {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA busy_timeout = 5000");
  db.run("CREATE TABLE IF NOT EXISTS spacemonkey_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
  db.run(
    "CREATE TABLE IF NOT EXISTS spacemonkey_tokens (name TEXT PRIMARY KEY, hash BLOB NOT NULL UNIQUE, created INTEGER NOT NULL, used INTEGER) STRICT",
  );
  const row = db.query<{ value: string }, []>("SELECT value FROM spacemonkey_meta WHERE key = 'migrations'").get();
  const done = row === null ? 0 : Number(row.value);
  if (done > migrations.length) {
    db.close();
    throw new Error(`The store has had ${done} migrations run and this version knows ${migrations.length}: it was written by a newer version.`);
  }
  migrations.slice(done).forEach((migration, i) => {
    db.transaction(() => {
      if (typeof migration === "string") db.run(migration);
      else migration(db);
      db.run("INSERT INTO spacemonkey_meta (key, value) VALUES ('migrations', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1", [String(done + i + 1)]);
    })();
  });
  return db;
}
