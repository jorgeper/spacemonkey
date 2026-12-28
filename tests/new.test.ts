import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import kit from "../package.json" with { type: "json" };
import { colorFor, firstIcons, ICON_FILES } from "../src/icons.ts";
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
  for (const file of ["src/main.ts", "src/app.ts", "src/methods.ts", "src/web/app.ts", "src/web/app.css", "src/web/manifest.webmanifest", "tests/methods.test.ts", "tsconfig.json", "AGENTS.md", "README.md", "CHANGELOG.md"]) {
    expect(read(dir, file)).not.toMatch(/__\w+__/);
  }
});

test("a new app is whole: what its repo says about itself, its icons, and the look the kit uses", () => {
  const dir = scaffold("photo-box", join(tmpEmptyDir(), "photo-box"));
  const pkg = JSON.parse(read(dir, "package.json"));
  expect(pkg.dependencies.tofu).toBe(kit.dependencies.tofu);
  expect(pkg.scripts.standard).toBe("spacemonkey check");
  expect(read(dir, "AGENTS.md")).toContain("node_modules/spacemonkey/RULES.md");
  expect(read(dir, "AGENTS.md")).toContain("| Worktrees | `../../src-worktrees/photo-box/<slug>`");
  expect(read(dir, "CLAUDE.md")).toBe("@AGENTS.md\n");
  expect(read(dir, "CHANGELOG.md")).toContain("## Unreleased");
  expect(read(dir, "README.md")).toStartWith("# Photo Box\n");
  // The rules a new app points at are in the package it gets.
  expect(kit.files).toContain("RULES.md");
  expect(existsSync(join(import.meta.dir, "..", "RULES.md"))).toBe(true);
  // No other app's name is left in what it reads from the computer.
  expect(read(dir, "src/app.ts")).not.toMatch(/process\.env/);

  const manifest = JSON.parse(read(dir, "src/web/manifest.webmanifest"));
  expect(manifest.name).toBe("Photo Box");
  expect(manifest.background_color).toBe(colorFor("photo-box"));
  for (const icon of manifest.icons as { src: string; sizes: string }[]) {
    const png = readFileSync(join(dir, "src/web", icon.src));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // A PNG says its width and height right after its first chunk's name.
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
  }
  expect(readFileSync(join(dir, "src/web/apple-touch-icon.png")).readUInt32BE(16)).toBe(180);
  expect(read(dir, "src/web/icon.svg")).toContain(`fill="${colorFor("photo-box")}"`);
  for (const file of ["icon.svg", "apple-touch-icon.png", "manifest.webmanifest"]) expect(read(dir, "src/web/index.html")).toContain(file);
});

test("a new app's style writes out no colour and no size: each is one of Tofu's tokens", () => {
  const dir = scaffold("photo-box", join(tmpEmptyDir(), "photo-box"));
  const style = read(dir, "src/web/app.css").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(style).not.toMatch(/\d(?:px|r?em|ch|v[wh])\b|#[0-9a-f]{3,8}\s*;|\brgba?\(/i);
  const tokens = readFileSync(join(import.meta.dir, "..", "node_modules/tofu/src/tokens.css"), "utf8");
  const used = [...style.matchAll(/var\((--t-[\w-]+)/g)].map((m) => m[1]!);
  expect(used).not.toEqual([]);
  for (const token of used) expect(tokens).toContain(`${token}:`);
});

test("an app's first icons are its first letter, on a colour from its name", () => {
  expect(colorFor("photos")).toBe(colorFor("photos"));
  const icons = firstIcons("photos");
  expect(Object.keys(icons)).toEqual(Object.keys(ICON_FILES));
  // The letter P: its top row is four squares, and the picture's corner is the field.
  expect(icons["icon.svg"]).toContain("M4.5 3.5h1v1h-1zM5.5 3.5h1v1h-1zM6.5 3.5h1v1h-1zM7.5 3.5h1v1h-1zM4.5 4.5");
  expect(firstIcons("albums")["icon.svg"]).not.toBe(firstIcons("photos")["icon.svg"]);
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
