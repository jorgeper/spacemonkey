import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import kit from "../package.json" with { type: "json" };
import { ICON_FILES } from "./icons.ts";

/**
 * Where an app's folder departs from what every Space Monkey app has, as RULES.md says it. It reads the
 * folder's files and runs none of them, so it can be pointed at any app, whatever kit that app pins. A
 * finding is something to look at, said in one sentence, with what puts it right.
 */
export type Finding = { id: string; says: string; fix: string };

/** A line the app marks as looked at, which a finding was passed over for: see `MARK`. */
export type Marked = { id: string; file: string; line: number };

export type Checked = {
  /** The name in the folder's package.json. */
  app: string;
  folder: string;
  /** The Space Monkey release the app pins (null when it is not pinned to one), and the one checking it. */
  kit: { pinned: string | null; current: string };
  /** The same for Tofu: `current` is the release this kit is itself pinned to. */
  look: { pinned: string | null; current: string | null };
  findings: Finding[];
  /** What would have been found, on lines the app marks as not being it. */
  marked: Marked[];
};

const tagOf = (pin: string | undefined, pkg: string): string | null => new RegExp(`^github:[\\w.-]+/${pkg}#v(\\d+\\.\\d+\\.\\d+)$`).exec(pin ?? "")?.[1] ?? null;

/** Whether release `a` is older than release `b`. */
function older(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return false;
}

/** A dependency as it may be shown: a login written into an address is left out. */
const shown = (pin: string): string => pin.replace(/\/\/[^/@\s]+@/, "//");

const SKIPPED = new Set(["node_modules", "dist", "build", "coverage", "tests", "test"]);
const CODE = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".sh", ".ps1", ".cmd", ".bat", ".service", ".plist"]);

/**
 * The app's own code and scripts, by path from its folder: not what it depends on, its tests or its
 * documents. What a page is written in counts as its code, under `src`.
 */
function ownCode(folder: string, dir = folder): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name.startsWith(".") || SKIPPED.has(name) ? [] : ownCode(folder, path);
    const file = relative(folder, path).replaceAll("\\", "/");
    return CODE.has(extname(name)) || (extname(name) === ".html" && file.startsWith("src/")) ? [file] : [];
  });
}

/**
 * A parser for each kind of code. It reads a file and runs none of it: with `macro: false` (which Bun takes, and
 * its types do not say) a file that has a macro is refused, not run.
 */
const parsers = new Map<string, Bun.Transpiler>();
function parser(ext: string): Bun.Transpiler {
  const loader = ext === ".ts" ? "ts" : ext === ".tsx" ? "tsx" : "jsx";
  if (!parsers.has(loader)) parsers.set(loader, new Bun.Transpiler({ loader, macro: false as never, deadCodeElimination: false }));
  return parsers.get(loader)!;
}

/** A shell or PowerShell script without its comments. A `#` inside quotes, or in the middle of a word, is no comment. */
function unhashed(body: string, powershell: boolean): string {
  const escape = powershell ? "`" : "\\";
  let out = "";
  let quote = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quote !== "") {
      out += c;
      if (c === escape && quote === '"') out += body[++i] ?? "";
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
    } else if (powershell && c === "<" && body[i + 1] === "#") {
      const end = body.indexOf("#>", i + 2);
      i = end < 0 ? body.length : end + 1;
    } else if (c === "#" && (i === 0 || /[\s;]/.test(body[i - 1]!))) {
      while (i < body.length && body[i] !== "\n") i++;
      out += "\n";
    } else if (c === escape) {
      out += c + (body[++i] ?? "");
    } else out += c;
  }
  return out;
}

/**
 * A file's text as the check reads it: without its comments, since what is only said there is not something
 * the app does. Code is parsed for that, and a file that does not parse is read as it is. A Windows script is
 * read in lower case, as Windows reads its commands.
 */
function asRead(file: string, body: string): string {
  const ext = extname(file);
  if (ext === ".html" || ext === ".plist") return body.replace(/<!--[\s\S]*?-->/g, "");
  if (ext === ".service") return body.replace(/^[ \t]*[#;].*$/gm, "");
  if (ext === ".cmd" || ext === ".bat") return body.replace(/^[ \t]*@?(?:rem\b|::).*$/gim, "").replace(/&[ \t]*@?rem\b.*$/gim, "").toLowerCase();
  if (ext === ".ps1") return unhashed(body, true).toLowerCase();
  if (ext === ".sh") return unhashed(body, false);
  try {
    return parser(ext).transformSync(body);
  } catch {
    return body;
  }
}

/**
 * How an app says that a line is not what it looks like: `spacemonkey check: not linux`, in a comment on that
 * line or on the one above it, with the finding's name (several, with commas) and then why. It is for a word
 * that is only named in the code, in a message or a list, which no pattern can tell from the word being run.
 */
const MARK = /spacemonkey check: not ([a-z][a-z-]*(?:,[ \t]*[a-z][a-z-]*)*)/;

/** The lines of `body` that are marked as not being finding `id`, counted from 1: each marked line and the one after it. */
function markedLines(body: string, id: string): Set<number> {
  const lines = new Set<number>();
  body.split("\n").forEach((line, i) => {
    if (MARK.exec(line)?.[1]!.split(/,[ \t]*/).includes(id)) lines.add(i + 1).add(i + 2);
  });
  return lines;
}

/**
 * The file as the check reads it, with what `pattern` matches on a marked line passed over, and told in
 * `marked`.
 */
function unmarked(file: string, body: string, id: string, pattern: RegExp, marked: Marked[]): string {
  const lines = markedLines(body, id);
  if (lines.size === 0) return asRead(file, body);
  const each = new RegExp(pattern.source, [...new Set(`${pattern.flags}gi`)].join(""));
  const kept = body.split("\n").map((line, i) => {
    if (!lines.has(i + 1)) return line;
    // The letters go and the rest stays, so the line is still the code it was.
    const without = line.replace(each, (word) => word.replace(/[a-z]/gi, "x"));
    if (without !== line) marked.push({ id, file, line: i + 1 });
    return without;
  });
  return asRead(file, kept.join("\n"));
}

/** Whether `pattern` is in the file as the check reads it, but for what an app marks. */
const does = (file: string, body: string, id: string, pattern: RegExp, marked: Marked[]): boolean => pattern.test(unmarked(file, body, id, pattern, marked));

/**
 * What an app does for itself that the kit does for every app: how it is recognised in the app's code, read
 * without its comments. Each is a word as a command is written, in lower case; an app that only names one,
 * in a message or a list, marks the line (see `MARK`).
 */
const OWN_MACHINERY: { id: string; pattern: RegExp; says: string; fix: string }[] = [
  {
    id: "own-startup",
    // A task, or something put in the folder Windows or macOS starts things from at sign-in.
    pattern:
      /Register-ScheduledTask|New-ScheduledTask|\bschtasks\b|\blaunchctl\b|\bLaunchAgents\b|\bshell:startup\b|GetFolderPath\(\s*["'`]Startup["'`]|SpecialFolder\]?::Startup\b|SpecialFolders\(\s*["'`]Startup["'`]|\bPrograms[\\/]+Startup\b|["'`]Programs["'`]\s*,\s*["'`]Startup["'`]/i,
    says: "has its own way of starting when you sign in",
    fix: "Remove it, and use `<app> startup on`.",
  },
  {
    id: "own-network",
    // Written out, or as the list of words a program is started with.
    pattern: /\btailscale(\.exe)?[\s"'`,]+(serve|funnel|up|cert)\b|\btailscaled\b|\bdevtunnel(\.exe)?[\s"'`,]+(host|create|port)\b/,
    says: "sets up Tailscale or a Dev Tunnel itself",
    fix: "Remove it, and use `<app> network tailscale` or `<app> network dev-tunnel`.",
  },
  {
    id: "own-address",
    // The network and the administrator; a port of the core or the page, read in one go or after the
    // sections are taken out of the config.
    pattern:
      /\b(config|values)\s*(\.|\[\s*["'`])(network|admin)\b|\b(config|values)\s*\??\s*(\.|\[\s*["'`])(core|page)\b["'`\]\s]*\??\s*(\.|\[\s*["'`])port\b|\{[^{}]*\bcore\b[^{}]*\}\s*=\s*[^;\n]*\b(config|values)\b/,
    says: "works out its address, its ports or its administrator itself, from the kit's sections of config.toml",
    fix: "Remove it, and ask `installation()` from `spacemonkey`; an app with `permissions` leaves `admin`, `origin` and `provider` out.",
  },
  {
    id: "own-refusal",
    // `_facts` is the kit's own word, asked of an app and never typed: named in an app's code, it is in a copy
    // of the list of commands that run without settings.
    pattern: /["'`]_facts["'`]/,
    says: "keeps a copy of the kit's list of commands that run without settings",
    fix: "Remove it and the refusal it is for, and say what is wrong in the app's section of config.toml in `configProblem`.",
  },
  {
    id: "own-config",
    // The file named where it is written to; what is written may name it, in a page or a message.
    pattern: /\b(?:(?:write|append)File(?:Sync)?|Bun\.write)\(\s*(?:(?:(?:[\w$]+\.)*(?:join|resolve)\([^()]*?)?["'`][^"'`\n]*\bconfig\.toml["'`]|paths\([^()]*\)\.config\b)/,
    says: "writes config.toml itself",
    fix: "Remove it, and write the app's own section with `setOwnConfig()` from `spacemonkey`; the kit writes its own.",
  },
  {
    id: "linux",
    pattern: /\bsystemctl\b|\bsystemd\b|\[Unit\]/,
    says: "has a Linux install",
    fix: "Remove it: an app runs on Windows, and on macOS later.",
  },
  {
    id: "own-theme",
    // Setting the theme, in code or by writing where it is kept, or a control in the page that carries one.
    // Hearing that it changed (the `tofu-theme` event) and reading which one is on are no choice: a page
    // that draws on a canvas has no other way to follow it. Nor is saying on the page's root which theme is
    // on: a view shown inside another program follows that program's.
    pattern:
      /\bthemePicker\s*\(|\bsetTheme\s*\(|\.setItem\(\s*["'`]tofu-theme["'`]|<[a-z][\w-]*\b[^>]*\sdata-theme-[\w-]+\s*=|<(?:button|option|input|a|li)\b[^>]*\sdata-theme\s*=|<(?:select|menu|fieldset)\b[^>]*\s(?:id|name)\s*=\s*["']?theme\b/i,
    says: "has a theme choice of its own",
    fix: "Remove it: the theme is in the kit's settings (`settings()` from `spacemonkey/settings`).",
  },
];

/**
 * A script that installs, sets up, tries, updates or publishes the app by itself, by its file's name: one
 * that begins with such a word, or is named `setup`, `trial` or `try` and nothing more.
 */
const OWN_INSTALL = /^(install|uninstall|update|upgrade|deploy|tailnet|tailscale|startup|autostart)\b|^(setup|trial|try)\.[a-z0-9]+$/i;

/** What a launcher in `bin` ends with. One with no ending is a script when it begins with `#!`. */
const LAUNCHER_ENDINGS = [".cmd", ".bat", ".ps1", ".sh"];

/**
 * The kit's commands that set an app up, install it and run it. An app's command of the same name takes the
 * kit's place, so `<app> start` would run the app's own runner and not the installed copy.
 */
export const KIT_COMMANDS = ["setup", "install", "rollback", "start", "stop", "restart", "startup", "network", "serve"];

/** Whether the `/` at `at` opens a regular expression: it does after an operator or an opening bracket, and divides after a value. */
const opensRegex = (code: string, at: number): boolean => /(^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof)\s*$/.test(code.slice(Math.max(0, at - 24), at));

/** Where the string, template or regular expression that opens at `at` ends: the place of its last character. */
function literalEnd(code: string, at: number): number {
  const open = code[at]!;
  for (let i = at + 1; i < code.length; i++) {
    const c = code[i]!;
    if (c === "\\") i++;
    else if (open === "`" && c === "$" && code[i + 1] === "{") i = closing(code, i + 1);
    else if (open === "/" && c === "[") while (i < code.length && code[i] !== "]") i += code[i] === "\\" ? 2 : 1;
    else if (c === open || (open !== "`" && c === "\n")) return i;
  }
  return code.length;
}

/** Where what begins at `at` ends when it is a string, a template, a regular expression or a comment; else `at`. */
function passed(code: string, at: number): number {
  const c = code[at]!;
  if (c === '"' || c === "'" || c === "`") return literalEnd(code, at);
  if (c !== "/") return at;
  if (code[at + 1] === "/") return code.indexOf("\n", at) === -1 ? code.length : code.indexOf("\n", at);
  if (code[at + 1] === "*") return code.indexOf("*/", at + 2) === -1 ? code.length : code.indexOf("*/", at + 2) + 1;
  return opensRegex(code, at) ? literalEnd(code, at) : at;
}

/** The place of the bracket that closes the one at `at`. A bracket inside a string, a template or a regular expression is not one. */
function closing(code: string, at: number): number {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    const end = passed(code, i);
    if (end !== i) i = end;
    else if ("{[(".includes(code[i]!)) depth++;
    else if ("}])".includes(code[i]!) && --depth === 0) return i;
  }
  return code.length;
}

/** Whether what follows a name in a table is a command: an object with a `run`, or a name for one made elsewhere. */
function isCommand(code: string, at: number): boolean {
  const rest = code.slice(at).trimStart();
  if (rest.startsWith("{")) return /\brun\b\s*[:(]/.test(rest.slice(0, closing(rest, 0) + 1));
  const named = /^[A-Za-z_$][\w$.]*/.exec(rest)?.[0];
  return named !== undefined && !["true", "false", "null", "undefined"].includes(named);
}

/**
 * The names of the commands an app gives itself in `code`: the entries of each `commands` table written in
 * it (`commands: { … }` or `commands = { … }`) that are commands, and each one added by its name
 * (`commands.start = …`). Only the table's own names: not what is inside a command, and not the names of
 * some other thing an app calls `commands`, whose entries are no commands.
 */
function commandNames(code: string): string[] {
  const names = [...code.matchAll(/\bcommands\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*["'`]([^"'`]+)["'`]\s*\])\s*=(?!=)/g)].map((added) => added[1] ?? added[2]!);
  for (const table of code.matchAll(/\bcommands\s*[:=]\s*\{/g)) {
    const open = table.index + table[0].length - 1;
    const end = closing(code, open);
    // One entry at a time: its name, then what it is, then on to the comma that ends it.
    for (let i = open + 1; i < end; i++) {
      const entry = /^\s*(?:(["'`])((?:(?!\1).)*)\1|\[\s*(["'`])((?:(?!\3).)*)\3\s*\]|([A-Za-z_$][\w$]*))\s*:/.exec(code.slice(i, end));
      if (entry !== null && isCommand(code, i + entry[0].length)) names.push(entry[2] ?? entry[4] ?? entry[5]!);
      for (i += entry?.[0].length ?? 0; i < end && code[i] !== ","; i++) i = "{[(".includes(code[i]!) ? closing(code, i) : passed(code, i);
    }
  }
  return names;
}

/** Checks the app in `folder`. Throws when the folder holds no Space Monkey app at all. */
export function check(folder: string): Checked {
  const root = resolve(folder);
  const has = (file: string) => existsSync(join(root, file));
  const read = (file: string) => (has(file) ? readFileSync(join(root, file), "utf8") : "");
  if (!has("package.json")) throw new Error(`There is no package.json in ${root}: it is not an app's folder.`);
  const pkg = JSON.parse(read("package.json")) as { name?: string; version?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; patchedDependencies?: Record<string, string> };
  const deps = pkg.dependencies ?? {};
  if (deps.spacemonkey === undefined) throw new Error(`${pkg.name ?? root} does not depend on spacemonkey: it is not a Space Monkey app.`);
  const app = pkg.name ?? basename(root);

  const findings: Finding[] = [];
  const find = (id: string, says: string, fix: string) => void findings.push({ id, says, fix });
  const marked: Marked[] = [];

  // What it is built on.
  const kitPin = tagOf(deps.spacemonkey, "spacemonkey");
  if (kitPin === null) find("kit-pin", `Space Monkey is taken from \`${shown(deps.spacemonkey)}\`, which is not a release.`, `Pin a release: \`github:<owner>/spacemonkey#v${kit.version}\`.`);
  else if (older(kitPin, kit.version)) find("kit-behind", `It pins Space Monkey ${kitPin}; the newest known here is ${kit.version}.`, `Move the pin to \`#v${kit.version}\`, read the changelog between the two, and run the checks.`);
  const lookNow = tagOf(kit.dependencies.tofu, "tofu");
  const lookPin = tagOf(deps.tofu, "tofu");
  if (deps.tofu === undefined) find("look-missing", "It does not depend on Tofu, so its page has a look of its own.", `Add \`"tofu": "${kit.dependencies.tofu}"\` and build the page from Tofu's parts.`);
  else if (lookPin === null) find("look-pin", `Tofu is taken from \`${shown(deps.tofu)}\`, which is not a release.`, `Pin the release the kit uses: \`${kit.dependencies.tofu}\`.`);
  // A newer Tofu than the kit's is how an app gets a part that was just added to it.
  else if (lookNow !== null && older(lookPin, lookNow)) find("look-behind", `It pins Tofu ${lookPin}; Space Monkey ${kit.version} uses ${lookNow}.`, `Pin \`${kit.dependencies.tofu}\` or a newer release, so Administration has the Tofu it was built on.`);
  const patched = Object.keys(pkg.patchedDependencies ?? {}).filter((name) => /^(spacemonkey|tofu)(@|$)/.test(name));
  if (patched.length > 0) find("patched", `It patches ${patched.map((p) => p.replace(/@.*/, "")).join(" and ")} in place.`, "Make the change in that package, release it, move the pin, and remove the patch.");

  if (typeof pkg.version !== "string" || pkg.version === "") find("version", "`package.json` has no version.", 'Add one (`"version": "0.1.0"`): it is the app\'s version, and a release is cut from it.');
  const standard = pkg.scripts?.standard;
  if (!(standard ?? "").includes("spacemonkey check")) find("standard-script", standard === undefined ? "It has no `standard` script." : "Its `standard` script does not run `spacemonkey check`.", 'Make it `"standard": "spacemonkey check"`, in the scripts of `package.json`.');

  // What the repo says about itself.
  const agents = read("AGENTS.md");
  if (agents === "") find("agents", "It has no `AGENTS.md`.", "Write one as a new app's: what it is, its rules, its checks, and the project table.");
  else {
    if (!agents.includes("node_modules/spacemonkey/RULES.md")) find("rules-pointer", "`AGENTS.md` does not point at the kit's rules.", "Add a rule that says to read `node_modules/spacemonkey/RULES.md` first.");
    if (!/^## How work is done here\s*$/m.test(agents)) find("project-table", "`AGENTS.md` has no `## How work is done here` table.", "Add the table as a new app has it: worktrees, the checks, trying a change, the version, the release.");
  }
  if (!has("CLAUDE.md")) find("claude", "It has no `CLAUDE.md`.", "Add one that holds the line `@AGENTS.md`.");
  if (!has("README.md")) find("readme", "It has no README.", "Write one: what the app is for, how it is installed and used.");
  const changelog = read("CHANGELOG.md");
  if (changelog === "") find("changelog", "It has no `CHANGELOG.md`.", "Add one with a `## Unreleased` heading; releases are cut from it.");
  else if (!/^## Unreleased\s*$/m.test(changelog)) find("changelog-unreleased", "`CHANGELOG.md` has no `## Unreleased` heading.", "Add it above the newest version.");
  if (!/^\.env/m.test(read(".gitignore"))) find("gitignore", "`.gitignore` does not keep `.env` files out.", "Add `.env*` to it before the next commit.");

  // Its page.
  const web = "src/web";
  if (!has(`${web}/index.html`)) find("page", `It has no page in \`${web}\`.`, `Put the page there, with \`web: import.meta.dir + "/web"\` in the app's definition.`);
  else {
    const page = read(`${web}/index.html`);
    const lacking = [...Object.keys(ICON_FILES), "manifest.webmanifest"].filter((file) => !has(`${web}/${file}`));
    if (lacking.length > 0) find("icons", `Its page lacks ${lacking.map((f) => `\`${f}\``).join(", ")}.`, `Add ${lacking.length === 1 ? "it" : "them"} to \`${web}\`, as a new app has them.`);
    const unlinked = ["manifest.webmanifest", "icon.svg", "apple-touch-icon.png"].filter((file) => !page.includes(file));
    if (unlinked.length > 0) find("icon-links", `\`index.html\` does not name ${unlinked.map((f) => `\`${f}\``).join(", ")}.`, "Link each in its head, as a new app's page does.");
    const markup = asRead(`${web}/index.html`, page);
    const bar = /<tofu-shell\b[^>]*>/.exec(markup)?.[0];
    if (bar === undefined) {
      // A page may make its shell in its code, where what it is given cannot be read: only one with none is said.
      const made = readdirSync(join(root, web), { recursive: true }).some((file) => /\.(tsx?|jsx?|mjs)$/.test(String(file)) && /<tofu-shell\b|createElement\(\s*["'`]tofu-shell["'`]/.test(read(`${web}/${String(file)}`)));
      if (!made) find("bar", "Its page has no `<tofu-shell>`: the bar is its own.", 'Put the page inside `<tofu-shell name="…" logo="/icon.svg">`, with the Settings button as its last action.');
    } else if (!/\slogo=/.test(bar)) {
      // Without a picture the bar draws the first letter of the name, whatever icon the app has. One put in
      // the bar's `logo` slot is shown, but is not the icon every app names the same way.
      if (/\sslot=["']?logo\b/.test(markup)) find("bar-logo", 'Its bar takes its picture from a `slot="logo"` child, not from `logo="/icon.svg"`.', 'Name the icon on the bar itself, and remove the child: `<tofu-shell name="…" logo="/icon.svg">`.');
      else find("bar-logo", "Its bar shows a letter, not the app's icon.", 'Give the bar its picture: `<tofu-shell name="…" logo="/icon.svg">`.');
    }
  }

  // What it does for itself.
  const code = ownCode(root);
  const text = new Map(code.map((file) => [file, read(file)]));
  // The program, not the page: what runs on the computer.
  const program = [...text].filter(([file]) => file.startsWith("src/") && !file.startsWith(`${web}/`));
  if (has(`${web}/index.html`) && ![...text].some(([file, body]) => file.startsWith(`${web}/`) && body.includes("spacemonkey/settings")))
    find("settings", "Its page does not use the kit's settings.", "Open `settings()` from `spacemonkey/settings` from a Settings button in the bar, with the app's own pages in `groups`.");
  for (const { id, pattern, says, fix } of OWN_MACHINERY) {
    const where = [...text].filter(([file, body]) => does(file, body, id, pattern, marked)).map(([file]) => file);
    if (where.length > 0) find(id, `It ${says} (${where.map((f) => `\`${f}\``).join(", ")}).`, fix);
  }
  const scripts = code.filter((file) => OWN_INSTALL.test(basename(file)) && !file.startsWith("src/"));
  if (scripts.length > 0) find("own-install", `It has scripts of its own for installing or updating (${scripts.map((f) => `\`${f}\``).join(", ")}).`, "Remove them, and use `<app> install`, `rollback` and `network`.");
  // A launcher in `bin`: a script for a shell. (A program written there in TypeScript is the app's own code.)
  const inBin = has("bin") && statSync(join(root, "bin")).isDirectory() ? readdirSync(join(root, "bin")).filter((name) => !name.startsWith(".") && statSync(join(root, "bin", name)).isFile()) : [];
  const launchers = inBin.filter((name) => (extname(name) === "" ? read(`bin/${name}`).startsWith("#!") : LAUNCHER_ENDINGS.includes(extname(name).toLowerCase())));
  if (launchers.length > 0) find("own-launcher", `It has a launcher of its own (${launchers.map((f) => `\`bin/${f}\``).join(", ")}).`, "Remove it: installing writes the app's command, which runs the installed copy.");
  const named = new RegExp(`\\b(${KIT_COMMANDS.join("|")})\\b`);
  const commands = program.flatMap(([file, body]) => commandNames(unmarked(file, body, "own-commands", named, marked)).filter((name) => KIT_COMMANDS.includes(name)).map((name) => ({ file, name })));
  if (commands.length > 0) {
    const [names, files] = [commands.map((c) => c.name), commands.map((c) => c.file)].map((all) => [...new Set(all)].map((one) => `\`${one}\``).join(", "));
    find("own-commands", `It has commands of its own under the kit's names (${names} in ${files}): each takes the kit's place.`, "Remove them: the kit sets up, installs, starts and stops every app the same way.");
  }
  const versions = program.filter(([file, body]) => does(file, body, "own-version", /\bversion\s*:\s*["'`]\d+\.\d+\.\d+/, marked)).map(([file]) => file);
  if (versions.length > 0) find("own-version", `It writes a version out in its code (${versions.map((f) => `\`${f}\``).join(", ")}).`, "Read the app's version from `package.json`, as a new app does (`version: pkg.version`).");
  // Where the definition is, by its type or by the call that runs it; the type is gone once the file is parsed.
  const defines = program.filter(([, body]) => /\bAppDef\b|\bapp\(\s*\{/.test(body));
  // A method's field of that name is described (`title: z.string()`), and is not the app's.
  if (defines.length > 0 && !defines.some(([file, body]) => /\btitle\s*(?::(?!\s*z\b)|[,}])/.test(asRead(file, body))))
    find("title", `Its definition gives no \`title\` (${defines.map(([file]) => `\`${file}\``).join(", ")}): the sign-in page and the commands call it by its command's name.`, 'Add the name as people read it (`title: "Photo Box"`), and leave `name` out of `settings()`.');
  const identifies = program.filter(([, body]) => /\bidentify\s*[:(=]/.test(body)).map(([file]) => file);
  if (identifies.length > 0) find("own-signin", `It says who is looking at the page itself (\`identify\` in ${identifies.map((f) => `\`${f}\``).join(", ")}).`, "Remove `identify`, and let the kit sign people in for the network the app is on.");

  // Its tests. They are not read as code above, so they are read here.
  const tests = ["tests", "test"].flatMap((dir) => (has(dir) ? readdirSync(join(root, dir), { recursive: true }).map((file) => `${dir}/${String(file)}`) : []));
  if (!tests.some((file) => /\.tsx?$/.test(file) && read(file).includes("checkApi"))) find("api", "No test holds it to the API it has given out.", "Add the `checkApi` test a new app has, and commit the `api.json` it writes.");

  return { app, folder: root, kit: { pinned: kitPin, current: kit.version }, look: { pinned: lookPin, current: lookNow }, findings, marked };
}

/** What a check found, for a person to read. */
export function report(found: Checked): string {
  const on = `Space Monkey ${found.kit.pinned ?? "from no release"}${found.look.pinned === null ? "" : `, Tofu ${found.look.pinned}`}`;
  // What the app marked is said with the rest, so a mark is never a quiet way round the standard.
  const marks = found.marked.length === 0 ? [] : ["", `Passed over, on lines the app marks as looked at: ${found.marked.map((m) => `${m.id} (\`${m.file}:${m.line}\`)`).join(", ")}.`];
  if (found.findings.length === 0) return [`${found.app} has everything a Space Monkey app has (${on}).`, ...marks].join("\n");
  const count = found.findings.length === 1 ? "one place" : `${found.findings.length} places`;
  return [`${found.app} departs from the standard in ${count} (${on}):`, ...found.findings.flatMap((f) => ["", `  ${f.id}: ${f.says}`, `    ${f.fix}`]), ...marks].join("\n");
}
