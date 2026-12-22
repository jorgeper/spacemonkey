import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AppDef, start as startApp } from "../../src/index.ts";

// Run the installed app with its own framework, not the one that happens to run Base.
const root = dirname(process.cwd());
const home = join(root, "home");
const run = process.argv[2]!;
const trial = await Bun.file(join(root, "trial.json")).json();
const kit = Bun.resolveSync("spacemonkey", process.cwd());
const { start }: { start: typeof startApp } = await import(pathToFileURL(kit).href);
const { def }: { def: AppDef } = await import(pathToFileURL(resolve("src", "app.ts")).href);
if (def.name !== trial.name || def.version !== trial.version || def.store !== undefined || !def.web) {
  throw new Error("Expected the installed app, version, default store and web page.");
}

const app = await start(def, home, { port: trial.corePort, pagePort: trial.pagePort });
const request = join(root, `stop-${run}`);
function stop() {
  app.stop();
  rmSync(request, { force: true });
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
const temp = join(root, `started-${run}`);
writeFileSync(temp, JSON.stringify({
  ...trial, run, pid: process.pid, canBackup: def.backup === "state",
  admin: def.permissions ? def.permissions.origin ?? "local" : null,
  proxies: def.identify ? def.pageProxies?.filter(p => p === "tailscale" || (p === "dev-tunnel" && def.gate)) : [],
}), { flag: "wx", mode: 0o600 });
renameSync(temp, join(root, "started.json"));
// Only this launch responds, even if Windows has since reused an old process ID.
setInterval(() => { if (existsSync(request)) stop(); }, 200);
