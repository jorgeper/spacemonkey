import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { RpcError } from "../../src/index.ts";
import { inspectSource } from "./inspect.ts";

const maxSize = 64 * 1024 * 1024;
const privateName = /^(?:\.env.*|\.npmrc|\.git|node_modules|id_.*|credentials.*|secrets.*|.*\.(?:pem|key|p12|pfx|tfvars|kdbx))$/i;

export function safePath(path: string, dependencies = false) {
  return path.split("/").every(part => part && part.length <= 255 && !/[\\:*?"<>|\x00-\x1f\ufffd]|[. ]$/.test(part) &&
    (!privateName.test(part) || (dependencies && part === "node_modules")) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

export async function git(folder: string, args: string[], input?: Buffer) {
  const child = Bun.spawn([
    "git", "--no-optional-locks", "--no-lazy-fetch", "--no-replace-objects", "-C", folder, ...args,
  ], {
    stdin: input ?? "ignore", stdout: "pipe", stderr: "ignore", timeout: 30_000,
    env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" },
  });
  const output = Buffer.from(await new Response(child.stdout).arrayBuffer());
  if (await child.exited !== 0) throw new RpcError("invalid", "Cannot read the local Git commit.");
  return output;
}

export async function checkoutHead(folder: string) {
  const head = await git(folder, ["--git-dir=.git", "rev-parse", "--show-prefix", "--verify", "HEAD^{commit}"]);
  const commit = /^\n([a-f0-9]{40}|[a-f0-9]{64})\n$/.exec(head.toString())?.[1];
  if (!commit) {
    throw new RpcError("invalid", "Choose the root of an app checkout with a local commit.");
  }
  return commit;
}

export const appPaths = ["package.json", "bun.lock", "tsconfig.json", "src", "patches", "vendor"];

// Read the commit's blobs directly. No worktree files, checkout filters, hooks or links.
export async function snapshot(folder: string, target: string, expected?: string) {
  const commit = await checkoutHead(folder);
  if (expected && expected !== commit) throw new RpcError("changed", "The checkout changed. Check for an update again.");
  await copyCommit(folder, target, commit, appPaths, "src/main.ts");
  const app = await inspectSource(target);
  return { commit, app };
}

export async function commitFiles(folder: string, commit: string, paths: string[], entry: string) {
  const tree = await git(folder, [
    "ls-tree", "-rzl", commit, "--", ...paths,
  ]);
  let size = 0;
  const files = tree.toString().split("\0").filter(Boolean).map((line) => {
    const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t(.+)$/.exec(line);
    const path = match?.[3];
    if (!path || !safePath(path)) {
      throw new RpcError("invalid", "The snapshot contains a link, private file or unsupported file name.");
    }
    const bytes = Number(match[2]);
    size += bytes;
    return { path, bytes, hash: match[1]! };
  });
  if (size > maxSize || files.length > 4096) throw new RpcError("invalid", "A trial supports up to 64 MiB and 4096 files.");
  for (const path of ["package.json", "bun.lock", entry]) {
    if (!files.some((f) => f.path === path)) throw new RpcError("invalid", `Commit ${path} before installing a trial.`);
  }
  const input = Buffer.from(files.map((f) => f.hash + "\n").join(""));
  const blobs = await git(folder, ["cat-file", "--batch"], input);
  let offset = 0;
  return files.map(({ path, bytes, hash }) => {
    const header = `${hash} blob ${bytes}\n`;
    if (blobs.toString("ascii", offset, offset + header.length) !== header || blobs[offset + header.length + bytes] !== 10) {
      throw new RpcError("invalid", "The commit could not be read in full.");
    }
    offset += header.length;
    const data = blobs.subarray(offset, offset + bytes);
    offset += bytes + 1;
    return { path, data };
  });
}

export async function writeFiles(target: string, files: { path: string; data: Buffer }[]) {
  for (const { path, data } of files) {
    const file = join(target, path);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, data, { flag: "wx", mode: 0o600 });
  }
}

export async function copyCommit(folder: string, target: string, commit: string, paths: string[], entry: string) {
  await writeFiles(target, await commitFiles(folder, commit, paths, entry));
}

export async function installDependencies(target: string) {
  const lock = await readFile(join(target, "bun.lock"), "utf8");
  // A trial must still work after its checkout has been removed.
  if (/@(?:link:|workspace:|file:(?!vendor\/))|(?:^|[\\/])\.\.[\\/]/m.test(lock)) {
    throw new RpcError("invalid", "Use locked dependencies independent of the checkout.");
  }
  const child = Bun.spawn([
    process.execPath, "install", "--offline", "--frozen-lockfile", "--production", "--ignore-scripts", "--backend=copyfile",
  ], { cwd: target, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 60_000 });
  if (await child.exited !== 0) {
    throw new RpcError("dependencies", "Cannot install from the frozen lockfile and local Bun cache.");
  }
}
