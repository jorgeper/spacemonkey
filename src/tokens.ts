import type { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import type { Clock } from "./clock.ts";
import { RpcError } from "./errors.ts";

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const hashOf = (token: string) => createHash("sha256").update(token).digest();

export type TokenRow = { name: string; created: number; used: number | null };

/**
 * Access tokens for agents: each has a name, and only its SHA-256 is kept, so a token is shown once, when it
 * is made. What a token may call is decided by each method's `who`, never by the token.
 */
export class Tokens {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  /** Makes a token under `name` and gives it: the only time it is shown. */
  create(name: string): { name: string; token: string } {
    if (!NAME.test(name)) throw new RpcError("invalid", "A token's name is lower-case letters, digits and -, starting with a letter, up to 32 characters.");
    if (this.db.query("SELECT 1 FROM spacemonkey_tokens WHERE name = ?").get(name) !== null) throw new RpcError("taken", `There is already a token named ${name}.`);
    const token = `sm_${randomBytes(32).toString("base64url")}`;
    this.db.run("INSERT INTO spacemonkey_tokens (name, hash, created) VALUES (?, ?, ?)", [name, hashOf(token), this.clock.now()]);
    return { name, token };
  }

  list(): TokenRow[] {
    return this.db.query<TokenRow, []>("SELECT name, created, used FROM spacemonkey_tokens ORDER BY name").all();
  }

  revoke(name: string): { name: string } {
    if (this.db.run("DELETE FROM spacemonkey_tokens WHERE name = ?", [name]).changes === 0) throw new RpcError("not_found", `There is no token named ${name}.`);
    return { name };
  }

  /** The name of the token `given` is, noting that it was used; null when it is none. */
  nameOf(given: string): string | null {
    const row = this.db.query<{ name: string }, [Buffer]>("SELECT name FROM spacemonkey_tokens WHERE hash = ?").get(hashOf(given));
    if (row === null) return null;
    this.db.run("UPDATE spacemonkey_tokens SET used = ? WHERE name = ?", [this.clock.now(), row.name]);
    return row.name;
  }
}
