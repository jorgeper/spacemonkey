import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { holder, ps, launchAgentPlist, setStartup, startupState, stopApp, taskScript } from "../src/background.ts";
import { run } from "../src/cli.ts";
import type { AppDef } from "../src/core.ts";
import { installer, loadConfig, paths, setConfig, setOwnConfig } from "../src/home.ts";
import { commandBefore, readInstalled, writeCommand } from "../src/install.ts";
import { method } from "../src/methods.ts";
import { portFor, scaffold } from "../src/new.ts";
import { complaint, realSys, samePath, type Sys, within, withoutLogin } from "../src/system.ts";
import { tmpEmptyDir, tmpHome } from "./helpers.ts";

test("a setting is written in config.toml without touching the lines around it", () => {
  const home = tmpHome('# mine\n[page]\norigins = ["https://crates.example.net"]\n\n[other]\nkept = true\n');
  setConfig(home, "page", "port", 4801);
  setConfig(home, "network", "mode", "tailscale");
  setConfig(home, "network", "host", "crates.example.ts.net");
  setConfig(home, "network", "mode", "local");
  setConfig(home, "network", "host", null);
  expect(readFileSync(join(home, "config.toml"), "utf8")).toBe('# mine\n[page]\norigins = ["https://crates.example.net"]\nport = 4801\n\n[other]\nkept = true\n\n[network]\nmode = "local"\n');
  expect(loadConfig(home).values).toEqual({ page: { origins: ["https://crates.example.net"], port: 4801 }, other: { kept: true }, network: { mode: "local" } });
  // A file that cannot be read is left alone.
  const broken = tmpHome("[page\nport = 1\n");
  expect(() => setConfig(broken, "page", "port", 2)).toThrow("by hand");
  expect(readFileSync(join(broken, "config.toml"), "utf8")).toBe("[page\nport = 1\n");
});

test("an app writes its own section of config.toml, and no other", () => {
  const toml = (home: string) => readFileSync(join(home, "config.toml"), "utf8");
  const photos = { name: "photos" };
  const home = tmpHome('# mine\n[page]\nport = 4801\n\n[photos] # where\nfolders = [\n  "one", # the first\n  "two",\n]\nold = true\n\n[photos.sync]\nevery = 5\n');
  setOwnConfig(photos, home, { folders: ["three"], depth: 3, old: null, gone: null });
  expect(toml(home)).toBe('# mine\n[page]\nport = 4801\n\n[photos] # where\nfolders = ["three"]\ndepth = 3\n\n[photos.sync]\nevery = 5\n');

  // In a home with no file yet; taking out what is not there makes none.
  const fresh = tmpHome();
  setOwnConfig(photos, fresh, { folders: null });
  expect(existsSync(join(fresh, "config.toml"))).toBe(false);
  setOwnConfig(photos, fresh, { title: 'Ada\'s "best"\n[network]', shared: false });
  expect(loadConfig(fresh).values).toEqual({ photos: { title: 'Ada\'s "best"\n[network]', shared: false } });

  // A file with Windows line endings keeps them, on the lines around and on the new ones.
  const windows = tmpHome('# mine\r\n[photos] # where\r\nfolders = [\r\n  "one",\r\n]\r\n\r\n[page]\r\nport = 4801');
  setOwnConfig(photos, windows, { folders: ["two"], depth: 3 });
  setOwnConfig({ name: "albums" }, windows, { depth: 1 });
  expect(toml(windows)).toBe('# mine\r\n[photos] # where\r\nfolders = ["two"]\r\ndepth = 3\r\n\r\n[page]\r\nport = 4801\r\n\r\n[albums]\r\ndepth = 1\r\n');

  // The kit's sections are not to be had by an app's name or by a setting's.
  const before = toml(home);
  for (const name of ["core", "page", "network", "admin", "installer", "install"]) expect(() => setOwnConfig({ name }, home, { port: 1 })).toThrow("the kit's own section");
  expect(() => setOwnConfig({ name: "photos]\n[network" }, home, { mode: "local" })).toThrow("not an app's name");
  expect(() => setOwnConfig(photos, home, { 'x = 1\n[network]\nmode': "local" })).toThrow("must be named with");
  expect(toml(home)).toBe(before);
});

test("an app's own section is left as it was when it cannot be written, or would be wrong", () => {
  const toml = (home: string) => readFileSync(join(home, "config.toml"), "utf8");
  const photos = {
    name: "photos",
    // Two settings that need each other.
    configProblem: (config: Record<string, unknown>) => {
      const { from, to } = (config.photos ?? {}) as { from?: unknown; to?: unknown };
      return (from === undefined) === (to === undefined) ? null : "`from` and `to`\n  go together";
    },
  };
  const home = tmpHome("[photos]\ndepth = 1\n");
  expect(() => setOwnConfig(photos, home, { from: 1 })).toThrow(`\`[photos]\` in ${join(home, "config.toml")} was not changed: \`from\` and \`to\` go together`);
  expect(toml(home)).toBe("[photos]\ndepth = 1\n");
  setOwnConfig(photos, home, { from: 1, to: 2 });
  expect(loadConfig(home).values).toEqual({ photos: { depth: 1, from: 1, to: 2 } });

  // A file that cannot be read, and ones a line cannot be put in: the section written inline, and a text
  // that only looks like the section.
  for (const [text, why] of [
    ["[photos\n", "cannot be read"],
    ["photos = { depth = 1 }\n", "by hand"],
    ['[page]\nnote = """\n[photos]\n"""\n', "by hand"],
  ] as const) {
    const odd = tmpHome(text);
    expect(() => setOwnConfig(photos, odd, { depth: 2 })).toThrow(why);
    expect(toml(odd)).toBe(text);
  }
});

test("a folder is told from what is inside it, by whatever link, and from what only starts with its name", () => {
  const dir = join(tmpEmptyDir(), "app");
  mkdirSync(join(dir, "src", "web"), { recursive: true });
  mkdirSync(join(dir, "..x"));
  expect(within(dir, dir)).toBe(true);
  expect(within(dir, join(dir, "src", "web"))).toBe(true);
  expect(within(dir, join(dir, "..x"))).toBe(true);
  expect(within(dir, join(dir, "not", "there", "yet"))).toBe(true);
  expect(within(dir, join(dir, ".."))).toBe(false);
  expect(within(dir, `${dir}.previous`)).toBe(false);
  expect(within(dir, join(dir, "..", "state"))).toBe(false);
  // The same folder under another name is the same folder. Where this account may not make a link, there is none to try.
  const link = join(tmpEmptyDir(), "elsewhere");
  const made = (() => {
    try {
      symlinkSync(dir, link, "junction");
      return true;
    } catch {
      return false;
    }
  })();
  if (made) expect(within(dir, join(link, "src"))).toBe(true);
});

test("a login written into an address is never shown or kept", () => {
  expect(withoutLogin("https://ada:s3cret@example.net/ada/crates.git")).toBe("https://example.net/ada/crates.git");
  expect(withoutLogin("https://example.net/ada/crates.git")).toBe("https://example.net/ada/crates.git");
  expect(complaint({ code: 128, stdout: "", stderr: "fatal: unable to access 'https://ada:s3cret@example.net/crates.git/'\nmore" })).toBe("fatal: unable to access 'https://example.net/crates.git/'");
});

test("a new app's port comes from its name", () => {
  expect(portFor("photos")).toBe(portFor("photos"));
  expect(portFor("photos")).not.toBe(portFor("albums"));
  for (const name of ["photos", "albums", "notes", "a", "photo-box"]) {
    expect(portFor(name) % 2).toBe(0);
    expect(portFor(name)).toBeGreaterThanOrEqual(4100);
    expect(portFor(name)).toBeLessThan(9000);
  }
  const dir = scaffold("photo-box", join(tmpEmptyDir(), "photo-box"));
  expect(readFileSync(join(dir, "src/app.ts"), "utf8")).toContain(`port: ${portFor("photo-box")},`);
});

test("the task that starts an app at sign-in runs the installed copy, with no window", () => {
  const sys = { ...realSys(tmpEmptyDir(), "crates"), bun: "C:\\Tools\\bun.exe" };
  const script = taskScript({ name: "crates", port: 4800, methods: {} }, "C:\\Users\\ada\\.crates", sys);
  // No `.env` is read from the folder it is started in: the app's secrets are in its home.
  expect(script).toContain(`--headless "C:\\Tools\\bun.exe" --no-env-file "C:\\Users\\ada\\.crates\\app\\src\\main.ts" serve`);
  expect(script).toContain("-TaskPath '\\Space Monkey\\' -TaskName 'crates'");
  expect(script).toContain("-AtLogOn");
});

test("on macOS the file that starts an app at sign-in runs the installed copy, once", () => {
  const sys = { ...realSys(tmpEmptyDir(), "crates"), platform: "darwin", bun: "/opt/homebrew/bin/bun" };
  const home = join(tmpEmptyDir(), "a & b");
  const plist = launchAgentPlist({ name: "crates", port: 4800, methods: {} }, home, sys, "/opt/homebrew/bin:/usr/bin");
  const app = join(home, "app").replace("&", "&amp;");
  const argv = [...plist.split("<array>")[1]!.split("</array>")[0]!.matchAll(/<string>(.*)<\/string>/g)].map((m) => m[1]);
  expect(argv).toEqual(["/opt/homebrew/bin/bun", "--no-env-file", join(app, "src", "main.ts"), "serve"]);
  expect(plist).toContain("<key>Label</key><string>spacemonkey.crates</string>");
  expect(plist).toContain("<key>PATH</key><string>/opt/homebrew/bin:/usr/bin</string>");
  expect(plist).toContain("<key>RunAtLoad</key><true/>");
  // It would come back after `stop`.
  expect(plist).not.toContain("KeepAlive");
});

test("on macOS starting at sign-in is a file, written and taken away with the running app left as it is", async () => {
  const user = tmpEmptyDir();
  const kept = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, PATH: process.env.PATH };
  Object.assign(process.env, { HOME: user, USERPROFILE: user });
  try {
    const home = join(user, ".crates");
    const app: AppDef = { name: "crates", port: 4800, methods: {} };
    const file = join(user, "Library", "LaunchAgents", "spacemonkey.crates.plist");
    const ran: string[] = [];
    let disabled = "";
    const sys: Sys = {
      ...realSys(home, "crates"),
      platform: "darwin",
      run: (argv) => {
        ran.push(argv[1]!);
        return { code: 0, stdout: argv[1] === "print-disabled" ? `disabled services = {\n${disabled}}\n` : "", stderr: "" };
      },
    };
    expect(startupState(app, home, sys)).toBe(false);
    expect(() => setStartup(app, home, sys, true)).toThrow("not installed");
    mkdirSync(join(home, "app"), { recursive: true });
    // Refused by macOS, it is not left on.
    expect(() => setStartup(app, home, { ...sys, run: () => ({ code: 125, stdout: "", stderr: "Domain does not support specified action\n" }) }, true)).toThrow("Domain does not support");
    expect(existsSync(file)).toBe(false);
    setStartup(app, home, sys, true);
    expect(startupState(app, home, sys)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain(`<key>PATH</key><string>${dirname(sys.bun)}${delimiter}`.replaceAll("&", "&amp;"));
    // Setting the network writes it again with the PATH as it is now, where a tool installed since is found.
    // This home has no code to start, which is where the command then stops.
    const tools = tmpEmptyDir();
    process.env.PATH = `${tools}${delimiter}${kept.PATH}`;
    const io = { out: () => {}, err: () => {} };
    expect(readFileSync(file, "utf8")).not.toContain(tools);
    expect(await run(app, ["network", "local"], io, { home }, sys)).toBe(1);
    expect(readFileSync(file, "utf8")).toContain(tools);
    // Turned off outside the app, in either way macOS says it. Another app's line is not this one's.
    for (const [line, on] of [['"spacemonkey.crates" => disabled', false], ['"spacemonkey.crates" => true', false], ['"spacemonkey.crates" => enabled', true], ['"spacemonkey.crates-two" => disabled', true]] as const) {
      disabled = `\t${line}\n`;
      expect(startupState(app, home, sys)).toBe(on);
    }
    setStartup(app, home, sys, false);
    expect(existsSync(file)).toBe(false);
    // Off, it is not turned on by that.
    expect(await run(app, ["network", "local"], io, { home }, sys)).toBe(1);
    expect(existsSync(file)).toBe(false);
    expect(startupState(app, home, sys)).toBe(false);
    // Nothing is loaded or unloaded: either would start or end the app now.
    expect(new Set(ran)).toEqual(new Set(["enable", "print-disabled"]));
    expect(() => setStartup(app, home, { ...sys, platform: "linux" }, true)).toThrow("Windows and macOS only");
  } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("the app's command takes the place of what `bun link` left, and is never written into the app's code", () => {
  const [bin, source] = [tmpEmptyDir(), join(tmpEmptyDir(), "main.ts")];
  writeFileSync(source, "// the app\n");
  // A second name for the same file, which any account may make: written to, it changes the file as a link does.
  linkSync(source, join(bin, "crates"));
  const sys: Sys = { ...realSys(tmpEmptyDir(), "crates"), platform: "darwin", binDir: bin };
  writeCommand({ name: "crates", port: 4800, methods: {} }, tmpEmptyDir(), sys);
  expect(readFileSync(source, "utf8")).toBe("// the app\n");
  expect(readFileSync(join(bin, "crates"), "utf8")).toStartWith("#!/bin/sh\nexec ");
  expect(readdirSync(bin)).toEqual(["crates"]);
});

// ---- A real install: a small app in a Git repository, installed into a home of its own and run from there ----

const kit = pathToFileURL(join(import.meta.dir, "..", "src", "index.ts")).href;
const git = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "user.name=Ada", "-c", "user.email=ada@example.net", "-c", "core.autocrlf=false", ...args], { cwd });
  if (!r.success) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

/** The app's code as its repository holds it: `tables` changes to its tables, and `extra` put in its definition. */
function write(dir: string, port: number, tables: number, extra = ""): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "crates", version: "1.0.0", type: "module", bin: { crates: "src/main.ts" } }));
  writeFileSync(
    join(dir, "src", "main.ts"),
    `import { app, method } from ${JSON.stringify(kit)};
const migrations = ["CREATE TABLE crate (id INTEGER PRIMARY KEY, label TEXT NOT NULL) STRICT", "ALTER TABLE crate ADD COLUMN weight INTEGER"].slice(0, ${tables});
await app({ name: "crates", version: "1.0.0", port: ${port}, migrations, ${extra}
  methods: {
    "crate.add": method({ about: "Add a crate.", changes: true, run: ({ db }) => db.run("INSERT INTO crate (label) VALUES ('one')").changes }),
    "crate.count": method({ about: "How many crates.", run: ({ db }) => db.query("SELECT count(*) AS n FROM crate").get() }),
  },
});
`,
  );
}

let stopLast: (() => Promise<unknown>) | undefined;
afterAll(async () => void (await stopLast?.()));

/** Two free ports next to each other, as an app has: the first of them. */
function twoPorts(): number {
  for (let p = 21000 + Math.floor(Math.random() * 20000) * 2; ; p += 2) {
    const sys = realSys(tmpEmptyDir(), "crates");
    if (sys.portFree(p) && sys.portFree(p + 1)) return p;
  }
}

test(
  "install copies the code, starts it, keeps the copy before and goes back to it, data and all",
  async () => {
    const port = twoPorts();
    const repo = join(tmpEmptyDir(), "crates");
    write(repo, port, 1);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "first");
    const first = git(repo, "rev-parse", "HEAD");

    const home = join(tmpEmptyDir(), "home");
    const sys: Sys = realSys(home, "crates");
    const said: string[] = [];
    const io = { out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
    const def = (root: string): AppDef => ({ name: "crates", version: "1.0.0", port, root, methods: { "crate.add": method({ about: "", run: () => 0 }), "crate.count": method({ about: "", run: () => 0 }) } });
    const cli = (root: string, ...args: string[]) => run(def(root), args, io, { home }, sys);
    stopLast = () => cli(repo, "stop");

    // What it would do is said without doing any of it.
    expect(await cli(repo, "install", "--plan")).toBe(0);
    expect(JSON.parse(said.at(-1)!)).toMatchObject({ build: { kind: "main", commit: first }, first: true, installed: null, database: "same", backup: false });
    expect(JSON.parse(said.at(-1)!)).toMatchObject({ home, usualHome: false, installer: { id: installer(), written: false }, ports: { core: port, page: port + 1 } });
    // Only the app in its usual folder starts at sign-in: here the plan says it will not, and why, even when asked.
    expect(await run(def(repo), ["install", "--plan", "--startup"], io, { home }, { ...sys, platform: "win32" })).toBe(0);
    expect(JSON.parse(said.at(-1)!)).toMatchObject({ startup: false, whyNoStartup: `Only the crates in its usual folder starts at sign-in, not one in ${home}.` });
    expect(existsSync(home)).toBe(false);
    // In the usual home of an app nobody has, it would. A plan makes nothing there.
    const usual = join(homedir(), ".crates-nobody-has");
    expect(await run({ ...def(repo), name: "crates-nobody-has" }, ["install", "--plan"], io, { home: usual }, { ...sys, platform: "win32" })).toBe(0);
    expect(JSON.parse(said.at(-1)!)).toMatchObject({ home: usual, usualHome: true, first: true, startup: true, whyNoStartup: null });
    expect(existsSync(usual)).toBe(false);

    // From the main checkout it is `main` that is installed: as committed, not as the folder happens to be.
    writeFileSync(join(repo, "notes.txt"), "not committed");
    expect(await cli(repo, "install", "--backup")).toBe(0);
    expect(said).toContain("There is no data here yet, so none is saved.");
    expect(existsSync(join(home, "app", "notes.txt"))).toBe(false);
    expect(JSON.parse(readFileSync(join(home, "app", "build.json"), "utf8"))).toMatchObject({ kind: "main", commit: first });
    expect(loadConfig(home).values).toMatchObject({ core: { port }, page: { port: port + 1 } });
    expect(await cli(repo, "about")).toBe(0);
    expect(said.at(-1)).toContain(`main at ${first.slice(0, 7)}`);
    await cli(repo, "crate", "add");
    // The running core is found by its lock, and shown to be a core by when it started and what it runs.
    expect(holder(home, { name: "crates" })).toBe(Number(readFileSync(paths(home, "crates").lock, "utf8").split("\n")[0]));

    // A worktree is installed as its files are, changes not committed and all; a change to the tables saves the data first.
    const tree = join(repo, "..", "7-weights");
    git(repo, "worktree", "add", "-q", "-b", "work/7-weights", tree, "main");
    write(tree, port, 2);
    expect(await cli(tree, "install", "--plan")).toBe(0);
    expect(JSON.parse(said.at(-1)!)).toMatchObject({ build: { kind: "worktree", name: "7-weights", dirty: true }, installed: { kind: "main" }, first: false, running: true, database: "changes", backup: true, installer: { id: installer(), written: true } });
    expect(await cli(tree, "install")).toBe(0);
    expect(said.join("\n")).toContain("the data as it is now is saved in");
    const now = readInstalled(home, "crates")!;
    expect(now).toMatchObject({ build: { kind: "worktree", name: "7-weights", commit: first, dirty: true }, previous: { kind: "main", commit: first } });
    expect(existsSync(join(now.backup!, "state", "crates.db"))).toBe(true);
    expect(existsSync(join(home, "app.previous", "build.json"))).toBe(true);
    await cli(tree, "crate", "add");
    await cli(tree, "crate", "count", "--json");
    expect(JSON.parse(said.at(-1)!)).toEqual({ n: 2 });

    // A copy, or the data's own folder, that the system will not let go of once the app is stopped: it is
    // asked for again and again, as Windows wants just after a program ends, and then given up.
    const p = paths(home, "crates");
    const asked: string[] = [];
    const stuck = (folders: string[], more: Partial<Sys> = {}): Sys => ({
      ...sys,
      sleep: (ms) => sys.sleep(Math.min(ms, 5)),
      rename(from, to) {
        if (folders.some((folder) => samePath(from, folder))) {
          asked.push(from);
          throw Object.assign(new Error("in use"), { code: "EBUSY" });
        }
        sys.rename(from, to);
      },
      ...more,
    });
    const kinds = () => [p.app, p.previous].map((dir) => JSON.parse(readFileSync(join(dir, "build.json"), "utf8")).kind);

    // Going back with the data saved at the install, when the data's folder cannot be moved aside: the two
    // copies had changed places already and go back, the data is as it was, and the app runs again.
    expect(await run(def(tree), ["rollback"], io, { home }, stuck([join(home, "state")]))).toBe(1);
    expect(asked).toHaveLength(41);
    expect(said.at(-1)).toContain(`${join(home, "state")} could not be moved (EBUSY)`);
    expect(said.at(-2)).toMatch(/was not gone back to, so crates is still on Worktree 7-weights.* and running\.$/);
    expect(kinds()).toEqual(["worktree", "main"]);
    expect(readdirSync(p.backups).filter((name) => name.endsWith("-replaced"))).toEqual([]);
    await cli(tree, "crate", "count", "--json");
    expect(JSON.parse(said.at(-1)!)).toEqual({ n: 2 });
    asked.length = 0;

    // Going back is the copy before and the data saved with it; what was added since is kept aside.
    expect(await cli(tree, "rollback")).toBe(0);
    expect(readInstalled(home, "crates")).toMatchObject({ build: { kind: "main" }, previous: { kind: "worktree" }, backup: null });
    await cli(repo, "crate", "count", "--json");
    expect(JSON.parse(said.at(-1)!)).toEqual({ n: 1 });

    // Typed in a folder the command moves, on a system that does not let go of a folder someone stands in,
    // nothing is begun: the app would be stopped for nothing. The core that runs is not touched.
    const untouched = holder(home, { name: "crates" });
    const standing = (folder: string): Sys => ({ ...sys, platform: "win32", cwd: () => folder });
    for (const folder of [p.app, join(p.app, "src"), p.previous, p.next, join(home, "state")]) {
      expect(await run(def(repo), ["rollback"], io, { home }, standing(folder))).toBe(1);
      expect(said.at(-1)).toContain("Run `crates rollback` from another folder");
      expect(await run(def(tree), ["install"], io, { home }, standing(folder))).toBe(1);
      expect(said.at(-1)).toContain("Run `crates install` from another folder");
    }
    // A plan moves nothing, and is given wherever it is asked for.
    expect(await run(def(tree), ["install", "--plan"], io, { home }, standing(p.app))).toBe(0);
    expect(holder(home, { name: "crates" })).toBe(untouched);

    // A copy that cannot be moved, for a reason nobody could see beforehand: what was moved before it goes
    // back, nothing is left half in place, and the app runs again on the build it was on.
    const copies = () => (existsSync(p.backups) ? readdirSync(p.backups).length : 0);
    const kept = copies();
    expect(await run(def(repo), ["rollback"], io, { home }, stuck([p.previous]))).toBe(1);
    expect(asked).toHaveLength(41);
    expect(said.at(-1)).toContain(`${p.previous} could not be moved (EBUSY)`);
    expect(said.at(-2)).toMatch(/was not gone back to, so crates is still on main at \w+ and running\.$/);
    expect(kinds()).toEqual(["main", "worktree"]);
    expect(existsSync(p.next)).toBe(false);
    // An install is taken back the same way, with the ports it had and without the copy it had made ready.
    expect(await run(def(tree), ["install"], io, { home }, stuck([p.next]))).toBe(1);
    expect(said.at(-1)).toContain(`${p.next} could not be moved (EBUSY)`);
    expect(said.at(-2)).toMatch(/was not installed, so crates is still on main at \w+ and running\.$/);
    expect(kinds()).toEqual(["main", "worktree"]);
    expect(existsSync(p.next)).toBe(false);
    expect(existsSync(p.previous + ".old")).toBe(false);
    expect(readInstalled(home, "crates")).toMatchObject({ build: { kind: "main" }, previous: { kind: "worktree" } });
    // The data was never touched, so the copies of it made for these three tries are not left lying.
    expect(copies()).toBe(kept);
    expect(holder(home, { name: "crates" })).not.toBe(untouched);
    await cli(repo, "crate", "count", "--json");
    expect(JSON.parse(said.at(-1)!)).toEqual({ n: 1 });

    // What is said is never more than is so. An app that does not start again is not said to be running, and
    // a copy that could not be put back is named.
    const noStart: Partial<Sys> = { spawnDetached: () => { throw new Error("No program can be started just now."); } };
    expect(await run(def(repo), ["rollback"], io, { home }, stuck([p.previous], noStart))).toBe(1);
    expect(said.at(-2)).toContain("so crates is still on main");
    expect(said.at(-2)).toContain("but it did not start again: start it with `crates start`. No program can be started just now.");
    expect(said.at(-2)).not.toContain("and running");
    expect(holder(home, { name: "crates" })).toBeNull();
    // An app that was stopped is left stopped, and nothing is said of its running.
    expect(await run(def(repo), ["rollback"], io, { home }, stuck([p.previous]))).toBe(1);
    expect(said.at(-2)).toMatch(/so crates is still on main at \w+\.$/);
    expect(holder(home, { name: "crates" })).toBeNull();
    // Where the system does let go of a folder someone stands in, the command is not refused for standing
    // there: it goes on, here as far as the copy that is stuck.
    expect(await run(def(repo), ["rollback"], io, { home }, stuck([p.previous], { platform: "linux", cwd: () => p.app }))).toBe(1);
    expect(said.at(-1)).toContain(`${p.previous} could not be moved (EBUSY)`);
    expect(await run(def(repo), ["rollback"], io, { home }, stuck([p.previous, p.next]))).toBe(1);
    expect(said.at(-2)).toContain(`Not everything could be put back as it was: ${p.app}, which is now ${p.next} (`);
    expect(existsSync(p.app)).toBe(false);
    renameSync(p.next, p.app);
    expect(kinds()).toEqual(["main", "worktree"]);
    expect(await cli(repo, "start")).toBe(0);

    // A build that cannot start is taken back out, and what ran before runs again.
    write(tree, port, 1, `started: () => { throw new Error("This build is broken."); },`);
    expect(await cli(tree, "install")).toBe(1);
    expect(said.join("\n")).toContain("This build is broken.");
    expect(readInstalled(home, "crates")).toMatchObject({ build: { kind: "main" } });
    expect(await cli(repo, "about")).toBe(0);
    expect(said.at(-1)).toContain(`main at ${first.slice(0, 7)}`);

    // Stop and start, from the command line.
    expect(await cli(repo, "stop")).toBe(0);
    expect(said.at(-1)).toBe("crates is stopped.");
    expect(await cli(repo, "about")).toBe(1);
    expect(await cli(repo, "start")).toBe(0);
    expect(said.at(-1)).toBe(`crates is running: main at ${first.slice(0, 7)}.`);

    // With a config.toml that cannot be read, a restart is refused before the app is stopped, and nothing is
    // asked of it. It can still be stopped, and is then not started until the file is put right.
    const settings = readFileSync(paths(home, "crates").config, "utf8");
    writeFileSync(paths(home, "crates").config, `${settings}[page\n`);
    const core = holder(home, { name: "crates" });
    expect(await cli(repo, "restart")).toBe(1);
    expect(said.at(-1)).toContain("cannot be read, so nothing was done");
    expect(holder(home, { name: "crates" })).toBe(core);
    expect(await cli(repo, "crate", "count")).toBe(1);
    expect(said.at(-1)).toContain("cannot be read, so nothing was done");
    expect(await cli(repo, "stop")).toBe(0);
    expect(said.at(-1)).toBe("crates is stopped.");
    expect(await cli(repo, "start")).toBe(1);
    expect(said.at(-1)).toContain("cannot be read, so nothing was done");
    expect(holder(home, { name: "crates" })).toBeNull();
    writeFileSync(paths(home, "crates").config, settings);
    expect(await cli(repo, "start")).toBe(0);
    expect(await cli(repo, "stop")).toBe(0);

    // Where nothing ran before, a build that cannot start leaves nothing a later install could go back to.
    const empty = join(tmpEmptyDir(), "home");
    expect(await run(def(tree), ["install"], io, { home: empty }, realSys(empty, "crates"))).toBe(1);
    expect(existsSync(join(empty, "app"))).toBe(false);
    expect(readInstalled(empty, "crates")).toBeNull();
    // Nor does one whose copy cannot be put in place: no build is named that the app would still be on.
    const never = join(tmpEmptyDir(), "home");
    const real = realSys(never, "crates");
    const held: Sys = { ...real, sleep: (ms) => real.sleep(Math.min(ms, 5)), rename: () => { throw Object.assign(new Error("in use"), { code: "EACCES" }); } };
    expect(await run(def(tree), ["install"], io, { home: never }, held)).toBe(1);
    expect(said.at(-1)).toContain("could not be moved (EACCES)");
    expect(said.at(-2)).toMatch(/was not installed\.$/);
    expect(existsSync(join(never, "app"))).toBe(false);
    expect(existsSync(join(never, "app.next"))).toBe(false);

    // Going back to a copy that does not start leaves the app on the build it was on, with its data.
    git(tree, "commit", "-qam", "broken");
    git(repo, "merge", "-q", "--ff-only", "work/7-weights");
    write(tree, port, 1);
    expect(await cli(tree, "install")).toBe(0);
    await cli(tree, "crate", "count", "--json");
    const count = said.at(-1);
    // The copy kept is the good `main` from before; break it where it lies, as a copy gone bad would be.
    writeFileSync(join(home, "app.previous", "src", "main.ts"), "throw new Error('gone bad');");
    expect(await cli(tree, "rollback")).toBe(1);
    expect(said.join("\n")).toContain("is still on Worktree 7-weights");
    expect(readInstalled(home, "crates")).toMatchObject({ build: { kind: "worktree" } });
    await cli(tree, "crate", "count", "--json");
    expect(said.at(-1)).toBe(count);
    expect(await cli(tree, "stop")).toBe(0);
  },
  180_000,
);

test(
  "the data is saved when only the kit's tables are added, and whenever it is asked for",
  async () => {
    const port = twoPorts();
    const repo = join(tmpEmptyDir(), "crates");
    write(repo, port, 1);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "first");
    const home = tmpHome();
    const said: string[] = [];
    const io = { out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
    const def: AppDef = { name: "crates", version: "1.0.0", port, root: repo, methods: {} };
    const cli = (...args: string[]) => run(def, args, io, { home }, realSys(home, "crates"));
    const plan = async (...args: string[]) => {
      expect(await cli("install", "--plan", ...args)).toBe(0);
      return JSON.parse(said.at(-1)!);
    };
    const p = paths(home, "crates");

    try {
      // The administrator's login, when there is one, is the id that would be written.
      setConfig(home, "admin", "login", "Ada@example.net");
      expect(await plan()).toMatchObject({ installer: { id: "ada@example.net", written: false } });

      // With no data there is nothing to save, asked for or not.
      expect(await plan("--backup")).toMatchObject({ database: "same", backup: false });

      // A store from an older kit: the app's changes have all been run, and the kit's later tables are not there.
      mkdirSync(join(home, "state"), { recursive: true });
      const old = new Database(p.db, { create: true });
      old.run("CREATE TABLE crate (id INTEGER PRIMARY KEY, label TEXT NOT NULL) STRICT");
      old.run("CREATE TABLE spacemonkey_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
      old.run("INSERT INTO spacemonkey_meta VALUES ('migrations', '1')");
      old.close();
      expect(await plan()).toMatchObject({ database: "changes", backup: true });
      expect(await plan("--no-backup")).toMatchObject({ database: "changes", backup: false });
      expect(await cli("install")).toBe(0);
      const saved = new Database(join(readInstalled(home, "crates")!.backup!, "state", "crates.db"), { readonly: true });
      expect(saved.query("SELECT name FROM sqlite_master WHERE name LIKE 'sm_%'").all()).toEqual([]);
      saved.close();

      // The same code again changes no table: nothing is saved, unless it is asked for. Then all of the
      // state folder is, a second store of the app's own with it, and going back puts it back.
      const second = join(home, "state", "second.store");
      writeFileSync(second, "before");
      expect(await plan()).toMatchObject({ database: "same", backup: false });
      expect(await plan("--backup")).toMatchObject({ database: "same", backup: true });
      // What was settled for the app is about builds that change the tables.
      setConfig(home, "install", "backup", true);
      expect(await plan()).toMatchObject({ database: "same", backup: false, backupRemembered: true });
      expect(await cli("install", "--backup")).toBe(0);
      expect(said.join("\n")).toContain("\nThe data as it is now is saved in");
      expect(readFileSync(join(readInstalled(home, "crates")!.backup!, "state", "second.store"), "utf8")).toBe("before");
      writeFileSync(second, "after");
      expect(await cli("rollback")).toBe(0);
      expect(readFileSync(second, "utf8")).toBe("before");

      // Going back to a build that only adds a table of the kit's saves the data first, as an install does.
      await cli("stop");
      const lacking = new Database(p.db);
      lacking.run("DROP TABLE sm_audit");
      lacking.close();
      expect(readInstalled(home, "crates")!.backup).toBeNull();
      expect(await cli("rollback")).toBe(0);
      const kept = new Database(join(readInstalled(home, "crates")!.backup!, "state", "crates.db"), { readonly: true });
      expect(kept.query("SELECT name FROM sqlite_master WHERE name = 'sm_audit'").all()).toEqual([]);
      kept.close();
    } finally {
      await cli("stop");
    }
  },
  180_000,
);

test("install says how it is used, and what it cannot install from where it is", async () => {
  const home = tmpHome();
  const said: string[] = [];
  const io = { out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  const def: AppDef = { name: "crates", port: 4800, root: tmpEmptyDir(), methods: {} };
  expect(await run(def, ["install", "sideways"], io, { home })).toBe(2);
  expect(await run(def, ["install", "--backup", "--no-backup"], io, { home })).toBe(2);
  expect(await run(def, ["install", "--remember"], io, { home })).toBe(2);
  expect(said.at(-1)).toContain("--remember goes with");
  expect(await run(def, ["install"], io, { home })).toBe(1);
  expect(said.at(-1)).toContain("not in a Git repository");
  expect(await run(def, ["rollback"], io, { home })).toBe(1);
  expect(said.at(-1)).toContain("no build before this one");
  expect(await run(def, ["start"], io, { home })).toBe(1);
  expect(said.at(-1)).toContain("not installed here");
});

test("a lock that names some other live program is never taken for the core, and that program is not stopped", async () => {
  const home = tmpHome();
  const lock = paths(home, "crates").lock;
  mkdirSync(join(lock, ".."), { recursive: true });
  const killed: number[] = [];
  const sys: Sys = { ...realSys(home, "crates"), kill: (pid) => void killed.push(pid), sleep: async () => {} };
  const crates: AppDef = { name: "crates", port: 4800, methods: {} };
  // A core ended without letting its lock go, and its number went to another program: this test's parent,
  // which started at some other time.
  writeFileSync(lock, `${process.ppid}\n1000000000`);
  expect(holder(home, { name: "crates" })).toBeNull();
  expect(await stopApp(crates, home, sys)).toBe(false);
  // A lock with no start time, as an early kit wrote it, naming a live program that is no core: stale too.
  writeFileSync(lock, String(process.ppid));
  expect(holder(home, { name: "crates" })).toBeNull();
  expect(await stopApp(crates, home, sys)).toBe(false);
  expect(killed).toEqual([]);
  // The same lock naming a live program that may be a core, by its command: neither shown to be this app's nor
  // shown not to be. Nothing is done on a guess: it is not stopped, and the app is not taken for stopped.
  const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)", "serve"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  try {
    writeFileSync(lock, String(other.pid));
    expect(() => holder(home, { ...crates, title: "Crates" })).toThrow("could not be told whether that is Crates running");
    await expect(stopApp(crates, home, sys)).rejects.toThrow("Nothing was changed");
    expect(killed).toEqual([]);
    expect(other.exitCode).toBeNull();
  } finally {
    other.kill();
  }
  expect(existsSync(paths(home, "crates").stop)).toBe(false);
  // Windows is asked about a process several times, a second or so each, and longer on a busy computer.
}, 60_000);

test("install says when another command of the same name is found first", () => {
  const sys = (binDir: string | null, found: string | null): Sys => ({ ...realSys(tmpEmptyDir(), "crates"), binDir, command: () => found });
  const bin = tmpEmptyDir();
  expect(commandBefore("crates", sys(bin, join(bin, "crates.cmd")))).toBeNull();
  const old = join(tmpEmptyDir(), "bin", "crates.cmd");
  expect(commandBefore("crates", sys(bin, old))).toBe(old);
  // No command was made, or none is found at all: nothing to say.
  expect(commandBefore("crates", sys(null, old))).toBeNull();
  expect(commandBefore("crates", sys(bin, null))).toBeNull();
  // The command is looked for as a shell does: the first folder of the PATH that has it, with an ending
  // Windows runs or, for a Unix shell, with none.
  const [early, late] = [tmpEmptyDir(), tmpEmptyDir()];
  writeFileSync(join(late, "crates.cmd"), "");
  writeFileSync(join(early, "crates"), "");
  mkdirSync(join(early, "crates.cmd"));
  const path = process.env.PATH;
  try {
    process.env.PATH = [early, late].join(process.platform === "win32" ? ";" : ":");
    expect(realSys(tmpEmptyDir(), "crates").command("crates")).toBe(join(early, "crates"));
    expect(realSys(tmpEmptyDir(), "crates").command("no-such-command")).toBeNull();
  } finally {
    process.env.PATH = path;
  }
});

test("a text is one PowerShell string, whichever quotes are in it", () => {
  expect(ps("Starts Notes when you sign in.")).toBe("'Starts Notes when you sign in.'");
  expect(ps("Ada's")).toBe("'Ada''s'");
  // PowerShell ends a string at a curly quote as it does at a straight one.
  for (const quote of ["\u2018", "\u2019", "\u201a", "\u201b"]) expect(ps(`Ada${quote}s`)).toBe(`'Ada${quote}${quote}s'`);
});
