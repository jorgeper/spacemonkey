import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const here = new URL("../", import.meta.url).pathname;

/** The shared look a new app's page is given, pinned like everything an app depends on. */
const LOOK = "github:jorgeper/tofu#v0.3.0";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
}

/**
 * Writes a new app named `name` into `dir`, which must not exist yet: the template's files with the name put
 * in, and a package.json that pins this very version of the kit. Returns the folder. `kit` says where the
 * app gets the kit from, when not from its tagged release (a folder on this machine, to try a change).
 */
export function scaffold(name: string, dir: string, kit?: string): string {
  if (!NAME.test(name)) throw new Error("An app's name is lower-case letters, digits and -, starting with a letter.");
  if (existsSync(dir)) throw new Error(`${dir} is already there.`);
  const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8")) as { version: string; repository: string };
  const title = name
    .split("-")
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
  mkdirSync(dir, { recursive: true });
  cpSync(join(here, "template"), dir, { recursive: true });
  renameSync(join(dir, "gitignore"), join(dir, ".gitignore"));
  for (const file of files(dir)) {
    writeFileSync(file, readFileSync(file, "utf8").replaceAll("__name__", name).replaceAll("__Name__", title));
  }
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
    },
    dependencies: { spacemonkey: kit ?? `${pkg.repository}#v${pkg.version}`, tofu: LOOK, zod: "^4" },
    devDependencies: { "@types/bun": "^1.4.4", typescript: "^7.0.2" },
  };
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

/** `spacemonkey new <name> [folder] [--kit <where>]`. */
export function main(args: readonly string[], io: { out: (s: string) => void; err: (s: string) => void }): number {
  const at = args.indexOf("--kit");
  const kit = at === -1 ? undefined : args[at + 1];
  const [command, name, folder] = at === -1 ? args : args.toSpliced(at, 2);
  if (command !== "new" || name === undefined || (at !== -1 && kit === undefined)) {
    io.err("Use it as: spacemonkey new <name> [folder]");
    return 2;
  }
  try {
    const dir = scaffold(name, folder ?? name, kit);
    io.out(`${name} is in ${dir}. Next:\n  cd ${dir} && bun install && bun link\n  ${name} setup\n  ${name} serve --as you`);
    return 0;
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
