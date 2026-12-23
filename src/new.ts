import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, report } from "./check.ts";
import { APP_NAME } from "./home.ts";
import { colorFor, firstIcons } from "./icons.ts";

const here = join(import.meta.dir,"..");

/**
 * The port a new app is given, from its name: the same on every computer, and seldom another app's. Installing
 * moves an app whose port is taken on a computer (`[core] port` in its config.toml there).
 */
export function portFor(name: string): number {
  let h = 2166136261;
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return 4100 + 2 * (h % 2450);
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
}

/**
 * Writes a new app named `name` into `dir`, which must not exist yet: the template's files with the name put
 * in, its first icons, and a package.json that pins this very version of the kit. Returns the folder. `kit` says where the
 * app gets the kit from, when not from its tagged release (a folder on this machine, to try a change).
 */
export function scaffold(name: string, dir: string, kit?: string): string {
  if (!APP_NAME.test(name)) throw new Error("An app's name is lower-case letters, digits and -, starting with a letter.");
  if (existsSync(dir)) throw new Error(`${dir} is already there.`);
  const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8")) as { version: string; repository: string; dependencies: { tofu: string } };
  const title = name
    .split("-")
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
  mkdirSync(dir, { recursive: true });
  cpSync(join(here, "template"), dir, { recursive: true });
  renameSync(join(dir, "gitignore"), join(dir, ".gitignore"));
  // Git on Windows may have checked the template out with its own line endings: a new app gets plain ones.
  for (const file of files(dir)) {
    writeFileSync(file, readFileSync(file, "utf8").replaceAll("\r\n", "\n").replaceAll("__name__", name).replaceAll("__Name__", title).replaceAll("__port__", String(portFor(name))).replaceAll("__color__", colorFor(name)));
  }
  for (const [file, bytes] of Object.entries(firstIcons(name))) writeFileSync(join(dir, "src", "web", file), bytes);
  const manifest = {
    name,
    version: "0.1.0",
    private: true,
    type: "module",
    bin: { [name]: "src/main.ts" },
    scripts: {
      start: "bun src/main.ts serve",
      dev: "bun --watch src/main.ts serve --as you",
      test: "bun test",
      typecheck: "tsc --noEmit",
      standard: "spacemonkey check",
    },
    dependencies: { spacemonkey: kit ?? `${pkg.repository}#v${pkg.version}`, tofu: pkg.dependencies.tofu, zod: "^4" },
    devDependencies: { "@types/bun": "^1.4.4", typescript: "^7.0.2" },
  };
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

type Io = { out: (s: string) => void; err: (s: string) => void };

const USE = "Use it as: spacemonkey new <name> [folder]\n           spacemonkey check [folder] [--json]";

/** `spacemonkey check [folder] [--json]`: where the app in `folder` departs from the standard. 1 when it does. */
function checkCommand(args: readonly string[], io: Io): number {
  const json = args.includes("--json");
  const words = args.filter((a) => a !== "--json");
  if (words.length > 1 || words.some((w) => w.startsWith("-"))) {
    io.err(USE);
    return 2;
  }
  try {
    const found = check(words[0] ?? ".");
    io.out(json ? JSON.stringify(found, null, 2) : report(found));
    return found.findings.length === 0 ? 0 : 1;
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 2;
  }
}

/** `spacemonkey new <name> [folder] [--kit <where>]`, and `spacemonkey check [folder] [--json]`. */
export function main(args: readonly string[], io: Io): number {
  if (args[0] === "check") return checkCommand(args.slice(1), io);
  const at = args.indexOf("--kit");
  const kit = at === -1 ? undefined : args[at + 1];
  const [command, name, folder] = at === -1 ? args : args.toSpliced(at, 2);
  if (command !== "new" || name === undefined || (at !== -1 && kit === undefined)) {
    io.err(USE);
    return 2;
  }
  try {
    const dir = scaffold(name, folder ?? name, kit);
    io.out(`${name} is in ${dir}, with icons made from its name until it has its own. Next:\n  cd ${dir} && git init -b main && bun install\n  bun test && bun run standard     (its tests, and where it departs from the standard: nowhere, yet)\n  bun src/main.ts install          (once committed: installs it on this computer, with the command \`${name}\`)`);
    return 0;
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
