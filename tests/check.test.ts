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
  const page = readFileSync(join(dir, "src/web/index.html"), "utf8");
  put(dir, "src/web/index.html", page.replace(' logo="/icon.svg"', ""));
  expect(ids(dir)).toEqual(["bar-logo"]);
  expect(check(dir).findings[0]!.says).toBe("Its bar shows a letter, not the app's icon.");
  // A picture put in the bar's logo slot is shown, so the bar shows no letter: what departs is how it is named.
  put(dir, "src/web/index.html", page.replace(' logo="/icon.svg">', '>\n      <img slot="logo" src="./photos.png" alt="">'));
  expect(ids(dir)).toEqual(["bar-logo"]);
  expect(check(dir).findings[0]!.says).toBe('Its bar takes its picture from a `slot="logo"` child, not from `logo="/icon.svg"`.');
  // A page with a bar of its own, and no shell at all.
  put(dir, "src/web/index.html", page.replace(/<tofu-shell[^>]*>/, '<header class="t-bar">Photos</header>').replace("</tofu-shell>", ""));
  expect(ids(dir)).toEqual(["bar"]);
});

test("a page that hears the theme change has no theme choice of its own; one that sets it, or offers it, has", () => {
  const dir = fresh();
  // The only way a page that draws on a canvas has to follow the theme.
  put(dir, "src/web/plot.ts", 'addEventListener("tofu-theme", () => redraw());\ndeclare function redraw(): void;\n');
  expect(ids(dir)).toEqual([]);
  put(dir, "src/web/plot.ts", 'import { setTheme } from "tofu";\nsetTheme("dark");\n');
  expect(ids(dir)).toEqual(["own-theme"]);
  put(dir, "src/web/plot.ts", "export {};\n");
  // A menu in the page itself. The page's root may still say which theme is on.
  const page = readFileSync(join(dir, "src/web/index.html"), "utf8");
  put(dir, "src/web/index.html", page.replace('<html lang="en">', '<html lang="en" data-theme="dark">'));
  expect(ids(dir)).toEqual([]);
  put(dir, "src/web/index.html", page.replace('<main class="t-page">', '<button class="t-menu-item" data-theme-choice="dark">Dark</button>\n      <main class="t-page">'));
  expect(ids(dir)).toEqual(["own-theme-menu"]);
});

test("a launcher, commands under the kit's names, a Startup-folder start and a version written out are found", () => {
  const dir = fresh();
  put(dir, "bin/photos.cmd", '@echo off\r\nbun "%~dp0..\\src\\main.ts" %*\r\n');
  put(dir, "bin/photos", '#!/bin/sh\nexec bun "$(dirname "$0")/../src/main.ts" "$@"\n');
  put(dir, "scripts/setup.ts", "export {};\n");
  put(dir, "scripts/trial.ts", "export {};\n");
  put(dir, "scripts/shortcut.ps1", "$startup = [Environment]::GetFolderPath('Startup')\n");
  put(
    dir,
    "src/runner.ts",
    [
      "import type { AppDef } from \"spacemonkey\";",
      "export function runner(def: AppDef): void {",
      "  def.commands = {",
      "    ...def.commands,",
      "    start: { about: \"Start it.\", run: async () => { const stop = { serve: 1 }; return stop.serve; } },",
      "    \"stop\": { about: \"Stop it.\", run: () => 0 },",
      "    doctor: { about: \"Is it well?\", run: () => 0 },",
      "  };",
      "}",
      "export const about = { version: \"1.4.0\" };",
      "",
    ].join("\n"),
  );
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["own-startup", "own-install", "own-command", "own-commands", "own-version"]);
  expect(found.findings[1]!.says).toBe("It has scripts of its own for installing or updating (`scripts/setup.ts`, `scripts/trial.ts`).");
  expect(found.findings[2]!.says).toBe("It has a launcher of its own (`bin/photos`, `bin/photos.cmd`).");
  // Only the table's own names: not `doctor`, which is the app's, nor `serve`, which is inside a command.
  expect(found.findings[3]!.says).toBe("It has commands of its own under the kit's names (`start`, `stop` in `src/runner.ts`): each takes the kit's place.");
  expect(found.findings[4]!.says).toBe("It writes a version out in its code (`src/runner.ts`).");
  // Commands of the app's own, and the program package.json names in bin, are the app's to have.
  const own = fresh();
  put(own, "bin/photos.ts", 'await import("../src/main.ts");\n');
  put(own, "src/extra.ts", 'export const commands = { doctor: { about: "Is it well?", run: () => 0 }, "web": { about: "", run: () => 0 } };\n');
  expect(ids(own)).toEqual([]);
});

test("a package.json with no version, or no standard script, is said", () => {
  const dir = fresh();
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  delete pkg.version;
  delete pkg.scripts.standard;
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  expect(ids(dir)).toEqual(["version", "standard-script"]);
});

test("each file a new app has is missed when it is gone", () => {
  const dir = fresh();
  for (const file of ["CLAUDE.md", "README.md", "CHANGELOG.md", ".gitignore", "src/web/icon-512.png", "src/web/manifest.webmanifest", "tests/methods.test.ts"]) rmSync(join(dir, file));
  put(dir, "AGENTS.md", "# Working on Photos\n");
  put(dir, "src/web/index.html", "<!doctype html><title>Photos</title>");
  put(dir, "src/web/app.ts", "document.title = 'Photos';");
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["rules-pointer", "project-table", "claude", "readme", "changelog", "gitignore", "icons", "icon-links", "bar", "settings", "api"]);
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

test("what is only said in a comment is not what the app does", () => {
  const dir = fresh();
  put(
    dir,
    "src/notes.ts",
    [
      "// `tailscale serve` adds the headers that say who is looking.",
      "/* Once: systemctl enable photos, and schtasks. */",
      'export const local = "http://127.0.0.1:4901"; // tailscale up',
      'export const bare = (s: string) => s.replace(/\\/*$/, ""); // systemd',
      "export const quote = /it's/; // tailscaled",
      "",
    ].join("\n"),
  );
  put(dir, "src/web/part.tsx", "export const part = <p>Don't</p>; // systemctl enable photos\n");
  put(dir, "scripts/notes.sh", '#!/bin/sh\n# systemctl --user restart photos\necho "# of photos: $#" # tailscale up\n');
  put(dir, "scripts/notes.ps1", "<# Register-ScheduledTask was here #>\n  # tailscale serve --bg 4901\nWrite-Host 'done' # schtasks\n");
  put(dir, "scripts/notes.cmd", "@rem schtasks /create /tn Photos\r\n:: tailscale up\r\necho done & rem tailscaled\r\n");
  const page = readFileSync(join(dir, "src/web/index.html"), "utf8");
  put(dir, "src/web/index.html", page.replace("<tofu-shell", "<!-- The bar is <tofu-shell>, which draws it. -->\n<tofu-shell"));
  expect(ids(dir)).toEqual([]);
  // The same words where they are run are found: after a pattern that looks like a comment's start, and in a
  // Windows script whatever their case.
  put(dir, "src/net.ts", 'const bare = (s: string) => s.replace(/\\/*$/, "");\nBun.spawn(["tailscale", "serve", "--bg", bare("4901")]);\n');
  expect(ids(dir)).toEqual(["own-network"]);
  rmSync(join(dir, "src/net.ts"));
  put(dir, "scripts/net.ps1", "Tailscale.exe Serve --bg 4901 # for the page\n");
  expect(ids(dir)).toEqual(["own-network"]);
});

test("a word that is only named is passed over on a line the app marks, and the mark is told", () => {
  const dir = fresh();
  // A product named in a sentence, as it is written, is not a command.
  put(dir, "src/said.ts", 'export const said = "Photos is never opened to the internet with Tailscale Funnel.";\n');
  expect(ids(dir)).toEqual([]);
  // A command the app only knows the name of looks the same as one it runs.
  put(dir, "src/known.ts", 'export const KNOWN = ["git", "systemctl", "docker"];\nexport const hint = "Run tailscale up on that computer first.";\n');
  expect(ids(dir)).toEqual(["own-network", "linux"]);
  put(
    dir,
    "src/known.ts",
    [
      "// spacemonkey check: not linux. The names of commands people type, to tell one from a sentence.",
      'export const KNOWN = ["git", "systemctl", "docker"];',
      'export const hint = "Run tailscale up on that computer first."; // spacemonkey check: not own-network, linux. A hint.',
      "",
    ].join("\n"),
  );
  const found = check(dir);
  expect(found.findings).toEqual([]);
  expect(found.marked).toEqual([
    { id: "own-network", file: "src/known.ts", line: 3 },
    { id: "linux", file: "src/known.ts", line: 2 },
  ]);
  expect(report(found)).toEndWith("Passed over, on lines the app marks as looked at: own-network (`src/known.ts:3`), linux (`src/known.ts:2`).");
  // A mark covers its own line and the next one, and only the finding it names.
  put(
    dir,
    "src/known.ts",
    [
      "// spacemonkey check: not linux.",
      'export const KNOWN = ["git", "docker"];',
      'Bun.spawn(["systemctl", "--user", "enable", "photos"]);',
      'Bun.spawn(["tailscale", "up"]); // spacemonkey check: not linux',
      "",
    ].join("\n"),
  );
  expect(ids(dir)).toEqual(["own-network", "linux"]);
});

test("an app that reads the kit's sections of config.toml for its address or its administrator is found", () => {
  const dir = fresh();
  put(dir, "src/where.ts", 'import { loadConfig } from "spacemonkey";\nexport const host = (home: string) => (loadConfig(home).values.network as { host?: string } | undefined)?.host;\n');
  expect(ids(dir)).toEqual(["own-address"]);
  put(dir, "src/where.ts", 'export const admin = (config: Record<string, { login?: string }>) => config["admin"]?.login;\n');
  expect(ids(dir)).toEqual(["own-address"]);
  // The ports are the kit's too, however they are reached.
  put(dir, "src/where.ts", 'import { loadConfig } from "spacemonkey";\nexport const port = (home: string) => (loadConfig(home).values.page as { port?: number } | undefined)?.port;\n');
  expect(ids(dir)).toEqual(["own-address"]);
  put(dir, "src/where.ts", 'export const port = (config: Record<string, { port?: number }>) => config["core"]?.port;\n');
  expect(ids(dir)).toEqual(["own-address"]);
  // A page of the app's own making is not the kit's section.
  put(dir, "src/where.ts", "export const next = (values: { page: number }) => values.page + 1;\n");
  expect(ids(dir)).toEqual([]);
  // Its own section is its own to read, and so is a network of its own making.
  put(dir, "src/where.ts", "export const colour = (config: Record<string, { colour?: string }>) => config.photos?.colour;\nexport const network = { admin: true };\n");
  expect(ids(dir)).toEqual([]);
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
