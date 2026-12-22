import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { type Clock, method, RpcError } from "../../src/index.ts";
import { track } from "./activity.ts";
import { inspectSource } from "./inspect.ts";
import { diagnostics } from "./inventory.ts";
import { checkPort, prepareHome } from "./local.ts";
import { mainCheckout } from "./locations.ts";
import { Folder, Installation, InstallationId, Port, withRegistry } from "./registry.ts";
import { installDependencies, snapshot } from "./snapshot.ts";

const Trial = z.object({
  id: InstallationId.describe("New installation ID."),
  folder: Folder.describe("Absolute path to a trusted checkout. Installs the local HEAD commit."),
  corePort: Port.describe("Free loopback port for the private core."),
  pagePort: Port.describe("Different free loopback port for the page."),
});

export async function checkoutSource(base: string, requested: string) {
  const folder = await realpath(requested);
  const home = await realpath(base);
  const inside = relative(folder, home);
  if (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(".." + sep)) {
    throw new RpcError("invalid", "Choose a checkout that does not contain Base's home.");
  }
  const { name, declaredVersion } = await inspectSource(folder);
  return { name, source: { folder, declaredVersion, main: await mainCheckout(folder) } };
}

async function installTrial(base: string, clock: Clock, input: z.infer<typeof Trial>, expected?: string) {
  const { id, corePort, pagePort } = input;
  const { name, source } = await checkoutSource(base, input.folder);
  const { folder } = source;
  const home = await realpath(base);
  const root = join(home, "state", `app-${id}`);
  const target = join(root, "snapshot");
  const persistent = join(root, "home");
  return withRegistry(home, async (rows, save) => {
    if (rows.some((row) => row.id === id)) throw new RpcError("taken", "That installation ID is already registered.");
    const parsed = Installation.safeParse({
      id, name, source,
      snapshot: { folder: target, kind: "trial" }, home: persistent, corePort, pagePort,
      startup: "manual", network: "local", backupFolder: join(root, "backups"), backups: [],
    });
    if (!parsed.success) throw new RpcError("invalid", "Choose local folders suitable for the installation registry.");
    const record = parsed.data;
    rows.push(record);
    const conflict = diagnostics(rows).find((finding) => finding.id === id && finding.code === "conflict");
    if (conflict) throw new RpcError("taken", conflict.message);
    checkPort(corePort);
    checkPort(pagePort);
    try {
      await mkdir(root, { mode: 0o700 });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        throw new RpcError("taken", "The installation folder already exists. Nothing was replaced.");
      }
      throw error;
    }
    try {
      const { commit, app } = await snapshot(folder, target, expected);
      if (app.name !== name) throw new RpcError("invalid", "The checkout and its commit name different apps.");
      await installDependencies(target);
      await prepareHome(persistent, app.name, corePort, pagePort);
      await writeFile(join(root, "trial.json"), JSON.stringify({
        id, name: app.name, version: app.declaredVersion, commit, corePort, pagePort,
      }), { flag: "wx", mode: 0o600 });
      record.snapshot = { folder: target, kind: "trial", version: app.declaredVersion, commit };
      const at = new Date(clock.now()).toISOString();
      record.runtime = { state: "stopped", observedAt: at, version: null, commit: null, health: null };
      record.history = [{ at, action: "install", kind: "trial", version: app.declaredVersion, commit }];
      await save();
      return record;
    } catch (error) {
      // Only this call's exclusively created directory can be discarded.
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  });
}

export async function installLocalTrial(home: string, clock: Clock, input: z.infer<typeof Trial>, expected?: string) {
  try {
    return await installTrial(home, clock, input, expected);
  } catch (error) {
    if (error instanceof RpcError || !(error instanceof Error && "code" in error)) throw error;
    throw new RpcError("install_failed", "Cannot prepare the trial. Check Git, local folders and permissions.");
  }
}

export const install = method({
  about: "Install a local commit as a new, stopped trial with a private home.",
  changes: true,
  input: Trial,
  output: Installation,
  run: (ctx, input) => track(ctx, input.id, "install", () => installLocalTrial(ctx.home, ctx.clock, input)),
  show: (row: Installation) => `Installed ${row.id} at ${row.snapshot?.commit} as a local trial. It is stopped.`,
});
