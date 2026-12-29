// Run by `apart.ts` as a program of its own, outside the terminal's job: starts the one program it was told
// to and writes down its process id. It is run from a copy, so it imports nothing but what bun has.
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Answer, Asked } from "./apart.ts";

const folder = process.argv[2]!;
const { argv, cwd, logFile, until } = JSON.parse(readFileSync(join(folder, "asked.json"), "utf8")) as Asked;

function start(): Answer {
  // Whoever asked has given up by now, and may have started it another way: never twice.
  if (Date.now() >= until) return { why: "it took too long" };
  try {
    const fd = openSync(logFile, "a");
    try {
      const child = spawn(argv[0]!, argv.slice(1), { cwd, stdio: ["ignore", fd, fd], detached: true, windowsHide: true });
      child.on("error", () => {});
      child.unref();
      return child.pid === undefined ? { why: `${argv[0]} could not be run` } : { pid: child.pid };
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    return { why: e instanceof Error ? e.message : String(e) };
  }
}

// Under its own name only once it is whole: it is looked for while it is written.
const answer = join(folder, "answer.json");
writeFileSync(`${answer}.new`, JSON.stringify(start()));
renameSync(`${answer}.new`, answer);
