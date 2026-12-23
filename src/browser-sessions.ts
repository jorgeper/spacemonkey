import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { CliError } from "./errors.ts";
import type { AppDef } from "./core.ts";

const idleSeconds = 90 * 24 * 60 * 60;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
type Row = { id: string; owner: string; admin: number; browser: string; created: number; used: number };

// Only the page port needs these. Never put the cookie or a session key on a Caller.
export const browserRequests = new WeakMap<Request, { cookie: string; active: () => boolean }>();

function browser(req: Request): string {
  const ua = req.headers.get("user-agent") ?? "";
  const device = /iPhone|iPad|Android|Windows|Macintosh|Linux/.exec(ua)?.[0];
  const name = /Edg\//.test(ua) ? "Edge" : /Firefox|FxiOS/.test(ua) ? "Firefox"
    : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
  return device ? name + " on " + device : name;
}

/** Keep this in the private home, outside the data an app restores during rollback. */
export class BrowserSessions {
  private readonly db: Database;
  private closed = false;

  constructor(home: string, private readonly app: string, private readonly port: number, private readonly now = Date.now) {
    this.db = new Database(join(home, "browser-sessions.db"), { create: true, strict: true });
    this.db.run("PRAGMA busy_timeout = 5000");
    this.db.run(`CREATE TABLE IF NOT EXISTS browsers (
      id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, origin TEXT NOT NULL, owner TEXT NOT NULL,
      admin INTEGER NOT NULL, browser TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER NOT NULL
    ) STRICT`);
  }

  close() {
    this.closed = true;
    this.db.close();
  }

  private prefix(owner: string) {
    return (owner ? "__Host-" : "") + this.app + "_" + this.port + "=";
  }

  private cookie(token: string, owner: string) {
    return this.prefix(owner) + token + (owner ? "; Secure" : "") +
      "; HttpOnly; SameSite=Lax; Path=/; Max-Age=" + idleSeconds;
  }

  private cutoff() { return this.now() - idleSeconds * 1000; }

  /** Called only after the app consumes a valid sign-in link. An empty owner means loopback. */
  issue(req: Request, origin: string, owner: string, admin: boolean): string {
    const token = randomBytes(32).toString("hex");
    const now = this.now();
    this.db.transaction(() => {
      this.db.run("DELETE FROM browsers WHERE used <= ?", [this.cutoff()]);
      if (!owner) this.db.run("DELETE FROM browsers WHERE owner = ''");
      else this.db.run(`DELETE FROM browsers WHERE id IN
        (SELECT id FROM browsers WHERE owner <> '' ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET 7)`);
      this.db.run("INSERT INTO browsers VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [randomBytes(8).toString("hex"), digest(token), origin, owner, Number(admin), browser(req), now, now]);
    })();
    return this.cookie(token, owner);
  }

  /** The gate checks the origin and proxy login first. A new request always checks revocation. */
  read(req: Request, origin: string, owner: string) {
    const prefix = this.prefix(owner);
    const token = req.headers.get("cookie")?.split(/;\s*/).find(c => c.startsWith(prefix))?.slice(prefix.length);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const row = this.db.query<Pick<Row, "id" | "admin">, [string, string, string, number]>(
      "SELECT id, admin FROM browsers WHERE hash = ? AND origin = ? AND owner = ? AND used > ?",
    ).get(digest(token), origin, owner, this.cutoff());
    if (!row) return null;
    const id = row.id;
    if (!browserRequests.has(req)) {
      this.db.run("UPDATE browsers SET used = ? WHERE id = ?", [this.now(), id]);
      browserRequests.set(req, {
        cookie: this.cookie(token, owner),
        active: () => {
          if (this.closed) return false;
          try {
            return !!this.db.query("SELECT 1 FROM browsers WHERE id = ? AND used > ?").get(id, this.cutoff());
          } catch {
            // A locked or unavailable store must end the stream, not crash its timer.
            return false;
          }
        },
      });
    }
    return { id, owner, admin: !!row.admin };
  }

  list() {
    this.db.run("DELETE FROM browsers WHERE used <= ?", [this.cutoff()]);
    return this.db.query<Row, []>("SELECT id, owner, admin, browser, created, used FROM browsers ORDER BY used DESC").all();
  }

  revoke(id: string) {
    return (id === "--all" ? this.db.run("DELETE FROM browsers") :
      this.db.run("DELETE FROM browsers WHERE id = ?", [id])).changes;
  }
}

/** Manage sign-ins from the account that owns the home, even while the app is stopped. */
export function browserCommands(home: string, app: string, port: number): AppDef["commands"] {
  return {
    "web sessions": {
      about: "List signed-in browsers and when they were last used.",
      run(args, io) {
        if (args.length) throw new CliError("Use " + app + " web sessions.");
        const sessions = new BrowserSessions(home, app, port);
        try {
          const rows = sessions.list();
          if (!rows.length) io.out("No browser is signed in.");
          for (const row of rows) io.out([row.id, row.browser, row.owner || "local",
            row.admin ? "administrator" : "standard", "last used " + new Date(row.used).toISOString()].join("  "));
          return 0;
        } finally { sessions.close(); }
      },
    },
    "web revoke": {
      about: "Sign out one browser by its ID, or all with --all.",
      run(args, io) {
        if (args.length !== 1 || !/^(--all|[0-9a-f]{16})$/.test(args[0]!))
          throw new CliError("Use " + app + " web revoke <id> or --all.");
        const sessions = new BrowserSessions(home, app, port);
        try {
          const count = sessions.revoke(args[0]!);
          if (!count && args[0] !== "--all") throw new CliError("Unknown browser ID. Run " + app + " web sessions.");
          io.out("Browsers signed out: " + count);
          return 0;
        } finally { sessions.close(); }
      },
    },
  };
}
