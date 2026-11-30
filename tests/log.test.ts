import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonLogger } from "../src/log.ts";
import { tmpEmptyDir } from "./helpers.ts";

test("fields named like a secret are dropped, at any depth: token, password, passphrase, key", () => {
  const file = join(tmpEmptyDir(), "core.log");
  const log = jsonLogger(file);
  log("unlock", {
    passphrase: "hunter2 hunter2",
    newPassphrase: "hunter3 hunter3",
    key: "the data key",
    dataKey: "the data key",
    token: "the token",
    nested: { password: "pw", apiKey: "k", kept: 1 },
    person: 3,
  });
  const line = readFileSync(file, "utf8");
  for (const s of ["hunter2", "hunter3", "the data key", "the token", '"pw"', '"k"']) expect(line).not.toContain(s);
  expect(JSON.parse(line)).toMatchObject({ msg: "unlock", nested: { kept: 1 }, person: 3 });
});
