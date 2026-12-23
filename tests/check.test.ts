// Where an app departs from the standard: a new app nowhere, and each departure said once, with its fix.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
  const page = readFileSync(join(dir, "src/web/index.html"), "utf8");
  expect(page).toContain('<tofu-shell name="Photos" logo="/icon.svg">');
  put(dir, "src/web/index.html", page.replace(' logo="/icon.svg"', ""));
  expect(ids(dir)).toEqual(["bar-logo"]);
  expect(check(dir).findings[0]!.says).toBe("Its bar shows a letter, not the app's icon.");
  // A picture put in the bar's logo slot is shown, so the bar shows no letter: what departs is how it is named.
  for (const slot of ['slot="logo"', "slot=logo"]) {
    put(dir, "src/web/index.html", page.replace(' logo="/icon.svg">', `>\n      <img ${slot} src="./photos.png" alt="">`));
    expect(ids(dir)).toEqual(["bar-logo"]);
    expect(check(dir).findings[0]!.says).toBe('Its bar takes its picture from a `slot="logo"` child, not from `logo="/icon.svg"`.');
  }
});

test("a page with no shell has a bar of its own, unless its code makes the shell", () => {
  const dir = fresh();
  const page = readFileSync(join(dir, "src/web/index.html"), "utf8");
  put(dir, "src/web/index.html", page.replace(/<tofu-shell[^>]*>/, '<header class="t-bar">Photos</header>').replace("</tofu-shell>", ""));
  expect(ids(dir)).toEqual(["bar"]);
  // What a shell made in code is given cannot be read, so nothing is said of it.
  put(dir, "src/web/frame.ts", 'document.body.append(document.createElement("tofu-shell"));\n');
  expect(ids(dir)).toEqual([]);
});

test("a page that hears the theme change, or reads which one is on, has no theme choice of its own", () => {
  const dir = fresh();
  // The only way a page that draws on a canvas has to follow the theme.
  put(dir, "src/web/plot.ts", 'addEventListener("tofu-theme", () => redraw());\nconst dark = localStorage.getItem("tofu-theme") === "dark" || document.documentElement.dataset.theme === "dark";\ndeclare function redraw(): void;\n');
  // The page's root, and a part of the page, may say which theme is on.
  const page = readFileSync(join(dir, "src/web/index.html"), "utf8");
  put(dir, "src/web/index.html", page.replace('<html lang="en">', '<html lang="en" data-theme="dark">').replace("<body>", '<body data-theme="dark">').replace('<main class="t-page">', '<main class="t-page" data-themed="yes">'));
  // A view shown inside another program takes that program's theme.
  put(dir, "src/web/inside.ts", "export const follow = (host: { theme?: string }) => {\n  if (host.theme) document.documentElement.dataset.theme = host.theme;\n};\n");
  expect(ids(dir)).toEqual([]);
});

test("a page that sets the theme, or offers a choice of it, has one of its own", () => {
  const sets = ['import { setTheme } from "tofu";\nsetTheme("dark");\n', 'localStorage.setItem("tofu-theme", "dark");\n'];
  for (const code of sets) {
    const dir = fresh();
    put(dir, "src/web/theme.ts", code);
    expect(check(dir).findings.map((f) => `${f.id}: ${f.says}`)).toEqual(["own-theme: It has a theme choice of its own (`src/web/theme.ts`)."]);
  }
  // A menu written in the page itself, and a script there.
  const offers = ['<button class="t-menu-item" data-theme-choice="dark">Dark</button>', '<select id="theme"><option>Dark</option></select>', '<script>setTheme("dark")</script>'];
  for (const markup of offers) {
    const dir = fresh();
    put(dir, "src/web/index.html", readFileSync(join(dir, "src/web/index.html"), "utf8").replace('<main class="t-page">', `${markup}\n      <main class="t-page">`));
    expect(check(dir).findings.map((f) => `${f.id}: ${f.says}`)).toEqual(["own-theme: It has a theme choice of its own (`src/web/index.html`)."]);
  }
});

test("a copy of the kit's list of commands that run without settings is found, and a configProblem is not", () => {
  const dir = fresh();
  put(dir, "src/config.ts", 'export const configProblem = (config: Record<string, unknown>) => (config.photos === undefined ? null : "`[photos]` takes nothing");\n');
  expect(ids(dir)).toEqual([]);
  put(dir, "src/config.ts", 'export const RUNS = ["help", "version", "setup", "stop", "startup", "_facts"];\n');
  expect(check(dir).findings.map((f) => `${f.id}: ${f.says}`)).toEqual(["own-refusal: It keeps a copy of the kit's list of commands that run without settings (`src/config.ts`)."]);
});

test("an app that writes config.toml itself is found, and one that uses the kit or only names the file is not", () => {
  const dir = fresh();
  const writes = [
    'writeFileSync(join(home, "config.toml"), "[photos]\\n")',
    "await Bun.write(`${home}/config.toml`, text)",
    'appendFileSync(\n  paths(home, "photos").config,\n  text,\n)',
  ];
  for (const write of writes) {
    put(dir, "src/keep.ts", `export const keep = async (home: string, text: string) => { ${write}; };\n`);
    expect(check(dir).findings.map((f) => `${f.id}: ${f.says}`)).toEqual(["own-config: It writes config.toml itself (`src/keep.ts`)."]);
  }
  put(dir, "src/keep.ts", 'export const keep = (home: string) => { setOwnConfig({ name: "photos" }, home, { depth: 1 }); writeFileSync(join(home, "note.txt"), "config.toml"); readFileSync(join(home, "config.toml")); };\n');
  expect(ids(dir)).toEqual([]);
});

test("a launcher in bin is found, and what is no launcher there is not", () => {
  const dir = fresh();
  put(dir, "bin/photos.cmd", '@echo off\r\nbun "%~dp0..\\src\\main.ts" %*\r\n');
  put(dir, "bin/photos", '#!/bin/sh\nexec bun "$(dirname "$0")/../src/main.ts" "$@"\n');
  // A program of the app's own, a note, and a file that only keeps the folder.
  put(dir, "bin/photos.ts", 'await import("../src/main.ts");\n');
  put(dir, "bin/README", "What is in here.\n");
  put(dir, "bin/.gitkeep", "");
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["own-launcher"]);
  expect(found.findings[0]!.says).toBe("It has a launcher of its own (`bin/photos`, `bin/photos.cmd`).");
});

test("a script named for setting up or trying the app is found, and one that only begins the same is not", () => {
  const dir = fresh();
  for (const file of ["scripts/setup.ts", "scripts/trial.ts", "scripts/try.ts", "scripts/setup-test-db.ts", "scripts/trial-balance.ts", "src/setup.ts"]) put(dir, file, "export {};\n");
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["own-install"]);
  expect(found.findings[0]!.says).toBe("It has scripts of its own for installing or updating (`scripts/setup.ts`, `scripts/trial.ts`, `scripts/try.ts`).");
});

test("a start at sign-in through the Startup folder is found, however the folder is named", () => {
  const ways = [
    ["scripts/shortcut.ps1", "$startup = [Environment]::GetFolderPath('Startup')\n"],
    ["scripts/shortcut.ps1", "$startup = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)\n"],
    ["scripts/shortcut.vbs.js", 'var startup = shell.SpecialFolders("Startup");\n'],
    ["src/boot.ts", 'import { join } from "node:path";\nexport const startup = join(process.env.APPDATA ?? "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");\n'],
    ["scripts/open.cmd", "explorer shell:startup\r\n"],
  ] as const;
  for (const [file, code] of ways) {
    const dir = fresh();
    put(dir, file, code);
    expect(ids(dir)).toEqual(["own-startup"]);
  }
});

test("commands an app gives itself under the kit's names are found, and only those", () => {
  const dir = fresh();
  put(
    dir,
    "src/runner.ts",
    [
      'import type { AppDef } from "spacemonkey";',
      "export function runner(def: AppDef, more: AppDef[\"commands\"]): void {",
      "  def.commands = {",
      "    ...more,",
      // A brace and a quote inside a regular expression, and a template that holds both, are not the table's.
      '    doctor: { about: "Is it well?", run: (args) => (/^\\{/.test(args[0] ?? "") || /"/g.test(`${args.length} { "`) ? 1 : 0) },',
      '    start: { about: "Start it.", run: async () => { const stop = { serve: 1 }; return stop.serve; } },',
      '    "stop": { about: "Stop it.", run: () => 0 },',
      '    ["restart"]: { about: "Again.", run: () => 0 },',
      "  };",
      '  def.commands.install = { about: "Install it.", run: () => 0 };',
      "}",
      // What the definition says after the table is not in it.
      'export const def = { name: "photos", version: "none", network: 1, serve: true };',
      "",
    ].join("\n"),
  );
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["own-commands"]);
  // Not `doctor`, which is the app's, nor `serve`, which is inside a command.
  expect(found.findings[0]!.says).toBe("It has commands of its own under the kit's names (`install`, `start`, `stop`, `restart` in `src/runner.ts`): each takes the kit's place.");

  // Commands of the app's own, and some other thing an app calls `commands`, whose entries are no commands.
  const own = fresh();
  put(own, "src/extra.ts", 'export const commands = { doctor: { about: "Is it well?", run: () => 0 }, "web": { about: "", run: () => 0 } };\n');
  put(own, "src/recorder.ts", 'export const commands = { start: "Begin recording", stop: { key: "s" } };\nexport const sent = { commands: { start: true, restart: 2 } };\n');
  expect(ids(own)).toEqual([]);
  // One that is a command, and is looked at: the line is marked, and the mark is told.
  put(own, "src/recorder.ts", "export const commands = {\n  // spacemonkey check: not own-commands. A recording is started, not the app.\n  start: { about: \"Begin recording.\", run: () => 0 },\n};\n");
  const marked = check(own);
  expect(marked.findings).toEqual([]);
  expect(marked.marked).toEqual([{ id: "own-commands", file: "src/recorder.ts", line: 3 }]);
});

test("the names the check holds an app's commands to are commands the kit has", async () => {
  const { KIT_COMMANDS } = await import("../src/check.ts");
  const { run } = await import("../src/cli.ts");
  const lines: string[] = [];
  await run({ name: "photos", port: 4800, methods: {} }, ["help"], { out: (s) => void lines.push(s), err: (s) => void lines.push(s) }, { home: tmpEmptyDir() });
  for (const name of KIT_COMMANDS) expect(lines.join("\n")).toMatch(new RegExp(`\\b${name}\\b`));
});

test("a version written out in the program is found", () => {
  const dir = fresh();
  put(dir, "src/about.ts", 'export const about = { name: "photos", version: "1.4.0" };\n');
  const found = check(dir);
  expect(found.findings.map((f) => f.id)).toEqual(["own-version"]);
  expect(found.findings[0]!.says).toBe("It writes a version out in its code (`src/about.ts`).");
});

test("a package.json with no version, or no standard script that runs the check, is said", () => {
  const dir = fresh();
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  delete pkg.version;
  delete pkg.scripts.standard;
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  expect(check(dir).findings.map((f) => `${f.id}: ${f.says}`)).toEqual(["version: `package.json` has no version.", "standard-script: It has no `standard` script."]);
  pkg.version = "0.1.0";
  pkg.scripts.standard = "bun test";
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  expect(check(dir).findings.map((f) => `${f.id}: ${f.says}`)).toEqual(["standard-script: Its `standard` script does not run `spacemonkey check`."]);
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

test("the names of the program's files, and of the page's code and style, are the app's to choose", () => {
  const dir = fresh();
  const rename = (from: string, to: string) => renameSync(join(dir, from), join(dir, to));
  const reword = (file: string, from: string, to: string) => {
    const text = readFileSync(join(dir, file), "utf8");
    expect(text).toContain(from);
    put(dir, file, text.replaceAll(from, to));
  };
  rename("src/methods.ts", "src/table.ts");
  rename("src/app.ts", "src/definition.ts");
  rename("src/main.ts", "src/photos.ts");
  rename("src/web/app.ts", "src/web/main.ts");
  rename("src/web/app.css", "src/web/style.css");
  reword("package.json", "src/main.ts", "src/photos.ts");
  reword("src/photos.ts", "./app.ts", "./definition.ts");
  reword("src/definition.ts", "./methods.ts", "./table.ts");
  reword("src/web/index.html", "./app.ts", "./main.ts");
  reword("src/web/index.html", "./app.css", "./style.css");
  expect(check(dir).findings).toEqual([]);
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

test("an app that reads the kit's sections of config.toml for its address, its ports or its administrator is found", () => {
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
  // Also when the sections are taken out of the config first.
  put(dir, "src/where.ts", "export function ports(config: Record<string, unknown>) {\n  const { core, page } = config as { core?: { port?: number }; page?: { port?: number } };\n  return [core?.port, page?.port];\n}\n");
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

test("a definition with no title is found, wherever the definition is", () => {
  const dir = fresh();
  const def = readFileSync(join(dir, "src/app.ts"), "utf8");
  expect(def).toContain('title: "Photos"');
  const without = def.replace(/^ *title: .*\n/m, "");
  put(dir, "src/app.ts", without);
  expect(ids(dir)).toEqual(["title"]);
  expect(check(dir).findings[0]!.says).toContain("`src/app.ts`");
  // Only said in a comment, it is not given.
  put(dir, "src/app.ts", without.replace('name: "photos",', 'name: "photos", // title: "Photos"'));
  expect(ids(dir)).toEqual(["title"]);
  // Nor is it by a method that takes one.
  put(dir, "src/app.ts", `${without}\nexport const input = { title: z.string() };\n`);
  expect(ids(dir)).toEqual(["title"]);
  // One made elsewhere and put in by its name is.
  put(dir, "src/app.ts", 'const title = "Photos";\n' + without.replace('name: "photos",', 'name: "photos", title,'));
  expect(ids(dir)).toEqual([]);
});
