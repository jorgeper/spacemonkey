import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { realSys } from "../src/system.ts";
import { tmpEmptyDir } from "./helpers.ts";

const fixture = (name: string) => resolve(import.meta.dir, "fixtures", name);

/** Starts a program from a terminal, ends that terminal as a whole, and says what became of the program. */
async function startedThenClosed(how: "apart" | "beside", env: Record<string, string> = {}) {
  const folder = tmpEmptyDir();
  const sys = realSys(folder, "crates");
  const terminal = Bun.spawn([process.execPath, fixture("terminal.ts"), process.execPath, fixture("start-apart.ts"), folder, how], {
    env: { ...process.env, ...env }, stdin: "ignore", stdout: "pipe", stderr: "inherit", windowsHide: true,
  });
  let text = "";
  for await (const part of terminal.stdout) {
    text += Buffer.from(part).toString("utf8");
    if (text.includes("\n")) break;
  }
  const { pid, said } = JSON.parse(text) as { pid: number; said: string[] };
  const log = join(folder, "logs", "serve.log");
  for (let i = 0; i < 100 && !(existsSync(log) && readFileSync(log, "utf8").includes("\n")); i++) await sys.sleep(50);
  const before = sys.alive(pid);
  terminal.kill();
  await terminal.exited;
  for (let i = 0; i < 20 && sys.alive(pid); i++) await sys.sleep(50);
  const after = sys.alive(pid);
  if (after) sys.kill(pid);
  return { before, after, said, log: readFileSync(log, "utf8").trim(), left: readdirSync(join(folder, "logs")), folder };
}

test.skipIf(process.platform !== "win32")("an app goes on when the terminal it was started from is ended with all that is in it", async () => {
  const app = await startedThenClosed("apart");
  expect(app).toMatchObject({ before: true, after: true, said: [], left: ["serve.log"] });
  // Its log gets what it says, and it has the environment and the folder it was given.
  expect(app.log).toBe(`Zoë’s crates in ${app.folder}`);

  // What runs beside a core that ends with the terminal ends there too, and is not left behind.
  expect(await startedThenClosed("beside")).toMatchObject({ before: true, after: false, said: [] });
}, 60_000);

test.skipIf(process.platform !== "win32")("where an app cannot be started outside its terminal, it is started in it and that is said", async () => {
  // No PowerShell to ask Windows with.
  const app = await startedThenClosed("apart", { PATH: "", Path: "" });
  expect(app).toMatchObject({ before: true, after: false, left: ["serve.log"] });
  expect(app.said).toEqual([expect.stringContaining("Windows ends what was started here when this terminal closes")]);
}, 60_000);
