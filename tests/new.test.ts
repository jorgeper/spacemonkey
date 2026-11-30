import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { main, scaffold } from "../src/new.ts";
import { tmpEmptyDir } from "./helpers.ts";

const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");

test("a new app is the template with its name put in, pinned to this version of the kit", () => {
  const dir = scaffold("photo-box", join(tmpEmptyDir(), "photo-box"));
  const pkg = JSON.parse(read(dir, "package.json"));
  expect(pkg.name).toBe("photo-box");
  expect(pkg.bin).toEqual({ "photo-box": "src/main.ts" });
  expect(pkg.dependencies.spacemonkey).toMatch(/^github:[\w-]+\/spacemonkey#v\d+\.\d+\.\d+$/);
  expect(read(dir, "src/app.ts")).toContain('name: "photo-box"');
  expect(read(dir, "src/web/index.html")).toContain("<title>Photo Box</title>");
  expect(existsSync(join(dir, ".gitignore"))).toBe(true);
  expect(read(dir, ".gitignore")).toContain(".env*");
  for (const file of ["src/main.ts", "src/app.ts", "src/methods.ts", "src/web/app.ts", "src/web/app.css", "tests/methods.test.ts", "tsconfig.json"]) {
    expect(read(dir, file)).not.toMatch(/__[nN]ame__/);
  }
});

test("it never writes over a folder that is there, and refuses a name that cannot be a command", () => {
  const dir = tmpEmptyDir();
  expect(() => scaffold("photos", dir)).toThrow("already there");
  expect(() => scaffold("Photos", join(dir, "a"))).toThrow("lower-case");
  const said: string[] = [];
  const io = { out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  expect(main(["nothing"], io)).toBe(2);
  expect(main(["new", "photos", dir], io)).toBe(1);
  expect(main(["new", "photos", join(dir, "photos"), "--kit", "/somewhere/else"], io)).toBe(0);
  expect(JSON.parse(read(join(dir, "photos"), "package.json")).dependencies.spacemonkey).toBe("/somewhere/else");
});
