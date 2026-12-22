import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import kit from "../package.json" with { type: "json" };

/**
 * The build an installed app runs, as installing wrote it in `build.json` beside the code: a release, `main`
 * at a commit, or a worktree by its name, `dirty` when it was copied with changes not committed. `source` is
 * code that was never installed: it is run where it is worked on.
 */
export type Build =
  | { kind: "release"; version: string; commit?: string; installed?: string }
  | { kind: "main"; commit: string; installed?: string }
  | { kind: "worktree"; name: string; commit: string; dirty: boolean; installed?: string }
  | { kind: "source" };

const commit = z.string().regex(/^[0-9a-f]{7,40}$/);
const installed = z.string().datetime().optional();
const recorded = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("release"), version: z.string().regex(/^\d+\.\d+\.\d+$/), commit: commit.optional(), installed }),
  z.object({ kind: z.literal("main"), commit, installed }),
  z.object({ kind: z.literal("worktree"), name: z.string().min(1).max(100), commit, dirty: z.boolean(), installed }),
]);

/** The file installing writes, in the folder of the code it installed. */
export const BUILD_FILE = "build.json";

/** The app's own folder: the nearest one with a `package.json`, going up from the program that was started. */
export function appRoot(from: string | undefined = process.argv[1]): string | null {
  if (!from) return null;
  for (let dir = resolve(dirname(from)); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/** What `build.json` in `root` says, or `source` when there is none, or it cannot be read. */
export function readBuild(root: string | null): Build {
  if (root === null) return { kind: "source" };
  try {
    return recorded.parse(JSON.parse(readFileSync(join(root, BUILD_FILE), "utf8")));
  } catch {
    return { kind: "source" };
  }
}

/** A build in a few words, for a person: "Release 1.4.0", "main at 3f2a9c1", "Worktree 22-reverse-video at 3f2a9c1, with uncommitted changes". */
export function buildWords(build: Build): string {
  const at = (c: string) => c.slice(0, 7);
  switch (build.kind) {
    case "release":
      return `Release ${build.version}`;
    case "main":
      return `main at ${at(build.commit)}`;
    case "worktree":
      return `Worktree ${build.name} at ${at(build.commit)}${build.dirty ? ", with uncommitted changes" : ""}`;
    case "source":
      return "Run from its source folder, not installed";
  }
}

/** The version of the kit this is. */
export const KIT_VERSION: string = kit.version;

/**
 * The version of the shared look the app in `root` uses: the tag its `package.json` pins, else the newest
 * version in the installed package's changelog. Null for an app without it.
 */
export function lookVersion(root: string | null): string | null {
  const from = root ?? import.meta.dir;
  try {
    const pin = (JSON.parse(readFileSync(join(from, "package.json"), "utf8")) as { dependencies?: Record<string, string> }).dependencies?.tofu;
    const tagged = /#v(\d+\.\d+\.\d+)$/.exec(pin ?? "")?.[1];
    if (tagged) return tagged;
  } catch {
    // No package.json to read: the installed package says.
  }
  try {
    const log = readFileSync(join(dirname(Bun.resolveSync("tofu/package.json", from)), "CHANGELOG.md"), "utf8");
    return /^## (\d+\.\d+\.\d+)/m.exec(log)?.[1] ?? null;
  } catch {
    return null;
  }
}
