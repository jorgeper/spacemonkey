import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { AppDef } from "../src/core.ts";
import { RpcError } from "../src/errors.ts";
import { ensureHome, ensureToken } from "../src/home.ts";
import { proxyIdentity } from "../src/identity.ts";
import { type Caller, method } from "../src/methods.ts";

export function tmpEmptyDir(): string {
  return mkdtempSync(join(tmpdir(), "spacemonkey-test-"));
}

/** Makes a temp home folder with `ensureHome` run, and config.toml written with `toml` (no file when empty). */
export function tmpHome(toml = ""): string {
  const home = tmpEmptyDir();
  ensureHome(home);
  if (toml !== "") writeFileSync(join(home, "config.toml"), toml);
  return home;
}

/** A home set up for `albums`, and the owner's token. */
export function albumsHome(toml = ""): { home: string; token: string } {
  const home = tmpHome(toml);
  return { home, token: ensureToken(home, "albums") };
}

export const OWNER: Caller = { kind: "owner" };
export const AGENT: Caller = { kind: "agent", name: "helper" };
export const ada: Caller = { kind: "person", person: { id: "ada@example.net", role: "member", name: "Ada" } };
export const guest: Caller = { kind: "person", person: { id: "guy@example.net", role: "guest" } };

/** A made-up app: albums anyone signed in may list, members and agents may make, and only the owner may delete. */
export const albums: AppDef = {
  name: "albums",
  version: "1.2.3",
  about: "Albums of photos.",
  port: 0,
  migrations: ["CREATE TABLE album (id INTEGER PRIMARY KEY, title TEXT NOT NULL UNIQUE, year INTEGER) STRICT"],
  web: new URL("./fixtures/web", import.meta.url).pathname,
  identify: proxyIdentity({ id: "x-user", name: "x-name" }, (id) => (id.startsWith("guest") ? "guest" : id === "root" ? "owner" : "member")),
  routes: (req, { caller }) => (new URL(req.url).pathname === "/whoami" ? new Response(caller?.kind === "person" ? caller.person.id : "nobody") : undefined),
  methods: {
    "album.list": method({
      about: "The albums.",
      who: ["*"],
      run: ({ db }) => db.query("SELECT id, title, year FROM album ORDER BY id").all(),
      show: (rows: { title: string }[]) => rows.map((r) => r.title).join("\n"),
    }),
    "album.create": method({
      about: "Make an album.",
      who: ["member", "agent"],
      changes: true,
      input: z.object({
        title: z.string().min(1).describe("The album's title."),
        year: z.number().int().optional().describe("The year it is from."),
        tags: z.array(z.string()).optional(),
        shared: z.boolean().optional(),
      }),
      run({ db, emit, caller }, { title, year }) {
        if (db.query("SELECT 1 FROM album WHERE title = ?").get(title) !== null) throw new RpcError("taken", `There is already an album called ${title}.`);
        const album = db.query("INSERT INTO album (title, year) VALUES (?, ?) RETURNING id, title, year").get(title, year ?? null);
        emit({ type: "album", album });
        if (caller.kind === "person") emit({ type: "yours", title }, { person: caller.person.id });
        return album;
      },
    }),
    "album.delete": method({
      about: "Delete an album.",
      changes: true,
      input: z.object({ id: z.number().int() }),
      run({ db, emit }, { id }) {
        emit({ type: "album_gone", id });
        if (db.run("DELETE FROM album WHERE id = ?", [id]).changes === 0) throw new RpcError("not_found", `There is no album ${id}.`);
        return { id };
      },
    }),
    "album.break": method({
      about: "Always fails.",
      who: ["member"],
      run: () => {
        throw new Error("the disk is on fire, password=hunter2");
      },
    }),
  },
};
