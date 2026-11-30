import { expect, test } from "bun:test";
import { join } from "node:path";
import { FakeClock } from "../src/clock.ts";
import { openStore } from "../src/store.ts";
import { Tokens } from "../src/tokens.ts";
import { tmpEmptyDir } from "./helpers.ts";

test("each migration is run once, in order, and a new one is run on the next start", () => {
  const file = join(tmpEmptyDir(), "state", "a.db");
  const first = ["CREATE TABLE a (x INTEGER) STRICT", "INSERT INTO a VALUES (1)"];
  openStore(file, first).close();
  const db = openStore(file, [...first, "INSERT INTO a VALUES (2)"]);
  expect(db.query("SELECT x FROM a ORDER BY x").all()).toEqual([{ x: 1 }, { x: 2 }]);
  db.close();
});

test("a migration that fails changes nothing and is tried again", () => {
  const file = join(tmpEmptyDir(), "a.db");
  expect(() => openStore(file, ["CREATE TABLE a (x INTEGER) STRICT", "INSERT INTO nothing VALUES (1)"])).toThrow();
  const db = openStore(file, ["CREATE TABLE a (x INTEGER) STRICT", "INSERT INTO a VALUES (7)"]);
  expect(db.query("SELECT x FROM a").all()).toEqual([{ x: 7 }]);
  db.close();
});

test("a store written by a newer version is refused", () => {
  const file = join(tmpEmptyDir(), "a.db");
  openStore(file, ["CREATE TABLE a (x INTEGER) STRICT", "CREATE TABLE b (x INTEGER) STRICT"]).close();
  expect(() => openStore(file, ["CREATE TABLE a (x INTEGER) STRICT"])).toThrow("newer version");
});

test("a token is shown once, kept only as its hash, and stops working when revoked", () => {
  const db = openStore(":memory:");
  const clock = new FakeClock(1000);
  const tokens = new Tokens(db, clock);
  const { token } = tokens.create("laptop");
  expect(token).toStartWith("sm_");
  expect(JSON.stringify(db.query("SELECT name, hex(hash) AS hash FROM spacemonkey_tokens").all())).not.toContain(token);
  expect(tokens.list()).toEqual([{ name: "laptop", created: 1000, used: null }]);
  clock.advance(5);
  expect(tokens.nameOf(token)).toBe("laptop");
  expect(tokens.nameOf(`${token}x`)).toBeNull();
  expect(tokens.list()[0]!.used).toBe(1005);
  expect(() => tokens.create("laptop")).toThrow(expect.objectContaining({ code: "taken" }));
  expect(() => tokens.create("Not A Name")).toThrow(expect.objectContaining({ code: "invalid" }));
  tokens.revoke("laptop");
  expect(tokens.nameOf(token)).toBeNull();
  expect(() => tokens.revoke("laptop")).toThrow(expect.objectContaining({ code: "not_found" }));
});
