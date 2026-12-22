// Where an app departs from the standard: a new app nowhere, and each departure said once, with its fix.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import kit from "../package.json" with { type: "json" };
import { check, report } from "../src/check.ts";
import { main, scaffold } from "../src/new.ts";
import { tmpEmptyDir } from "./helpers.ts";

const fresh = (name = "photos") => scaffold(name, join(tmpEmptyDir(), name));
const ids = (dir: string) => check(dir).findings.map((f) => f.id);

/** Writes `text` at `file` in the app, making the folders on the way. */
function put(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

/** Changes the app's package.json. */
function repin(dir: string, change: (pkg: { dependencies: Record<string, string>; patchedDependencies?: Record<string, string> }) => void): void {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  change(pkg);
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
}

test("a new app departs from the standard nowhere", () => {
  const found = check(fresh());
  expect(found.findings).toEqual([]);
  expect(found.app).toBe("photos");
  expect(found.kit).toEqual({ pinned: kit.version, current: kit.version });
  expect(report(found)).toBe(`photos has everything a Space Monkey app has (Space Monkey ${kit.version}, Tofu ${found.look.current}).`);
});

test("what an app is built on is a release of each, the look the kit's own, and neither patched", () => {
  const dir = fresh();
  repin(dir, (pkg) => {
    pkg.dependencies.spacemonkey = "git+https://ada:hunter2@example.net/someone/spacemonkey.git#3f2a9c1";
    pkg.dependencies.tofu = "github:someone/tofu#v0.0.3";
    pkg.patchedDependencies = { "spacemonkey@0.8.0": "patches/spacemonkey.patch", "zod@4.0.0": "patches/zod.patch" };
  });
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["kit-pin", "look-behind", "patched"]);
  // A login written into the address is not repeated.
  expect(JSON.stringify(found)).not.toContain("hunter2");
  expect(found.findings[2]!.says).toBe("It patches spacemonkey in place.");

  repin(dir, (pkg) => {
    pkg.dependencies.spacemonkey = "github:someone/spacemonkey#v0.0.1";
    delete pkg.dependencies.tofu;
    delete pkg.patchedDependencies;
  });
  expect(ids(dir)).toEqual(["kit-behind", "look-missing"]);
});

test("an app may be on a newer Tofu than the kit's, for a part that was just added to it", () => {
  const dir = fresh();
  repin(dir, (pkg) => (pkg.dependencies.tofu = "github:someone/tofu#v99.0.0"));
  expect(ids(dir)).toEqual([]);
});

test("a bar that names no logo is said, since it would show a letter whatever icon the app has", () => {
  const dir = fresh();
  expect(readFileSync(join(dir, "src/web/index.html"), "utf8")).toContain('<tofu-shell name="Photos" logo="/icon.svg">');
  put(dir, "src/web/index.html", readFileSync(join(dir, "src/web/index.html"), "utf8").replace(' logo="/icon.svg"', ""));
  expect(ids(dir)).toEqual(["bar-logo"]);
});

test("each file a new app has is missed when it is gone", () => {
  const dir = fresh();
  for (const file of ["CLAUDE.md", "README.md", "CHANGELOG.md", ".gitignore", "src/web/icon-512.png", "src/web/manifest.webmanifest", "tests/methods.test.ts"]) rmSync(join(dir, file));
  put(dir, "AGENTS.md", "# Working on Photos\n");
  put(dir, "src/web/index.html", "<!doctype html><title>Photos</title>");
  put(dir, "src/web/app.ts", "document.title = 'Photos';");
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["rules-pointer", "project-table", "claude", "readme", "changelog", "gitignore", "icons", "icon-links", "settings", "api"]);
  expect(found.findings.find((f) => f.id === "icons")!.says).toBe("Its page lacks `icon-512.png`, `manifest.webmanifest`.");
  rmSync(join(dir, "AGENTS.md"));
  rmSync(join(dir, "src/web/index.html"));
  expect(ids(dir)).toContain("agents");
  expect(ids(dir)).toContain("page");
});

test("what the kit does for every app is found when an app does it for itself", () => {
  const dir = fresh();
  put(dir, "scripts/install.ps1", "Register-ScheduledTask -TaskName Photos\n");
  put(dir, "scripts/tailnet.sh", "tailscale serve --bg 4901\n");
  put(dir, "deploy/photos.service", "[Unit]\nDescription=Photos\n");
  put(dir, "src/web/theme.ts", 'localStorage.setItem("tofu-theme", "dark");\n');
  put(dir, "src/who.ts", "export const who = { identify: () => null };\n");
  // What it depends on, and its documents, are not its own code.
  put(dir, "node_modules/other/install.sh", "systemctl enable other\n");
  put(dir, "docs/notes.md", "Once it ran with `tailscale serve`.\n");
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["own-startup", "own-network", "linux", "own-theme", "own-install", "own-signin"]);
  expect(found.findings[4]!.says).toBe("It has scripts of its own for installing or updating (`scripts/install.ps1`, `scripts/tailnet.sh`).");
  expect(report(found)).toStartWith("photos departs from the standard in 6 places");
});

test("the command says it in words or as JSON, and ends with 1 when something departs", () => {
  const dir = fresh();
  const said: string[] = [];
  const io = { out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  expect(main(["check", dir], io)).toBe(0);
  rmSync(join(dir, "README.md"));
  expect(main(["check", dir, "--json"], io)).toBe(1);
  expect(JSON.parse(said[1]!).findings).toEqual([{ id: "readme", says: "It has no README.", fix: "Write one: what the app is for, how it is installed and used." }]);
  // A folder with no app in it is not an app that departs.
  expect(main(["check", tmpEmptyDir()], io)).toBe(2);
  expect(main(["check", dir, "more"], io)).toBe(2);
});
