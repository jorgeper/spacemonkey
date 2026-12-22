import { dirname, join } from "node:path";
import { envName } from "../../src/home.ts";
import { acquireLock, lockHolder, releaseLock } from "../../src/lock.ts";
import type { Installation } from "./registry.ts";

// Bundled into the private trial folder so sign-in doesn't depend on Base or a checkout.
const root = dirname(process.cwd());
const state = dirname(root);
const lock = join(state, "installations.lock");
acquireLock(lock);
try {
  const registry: { installations: Installation[] } = await Bun.file(join(state, "installations.json")).json();
  const trial = await Bun.file(join(root, "trial.json")).json();
  const row = registry.installations.find((entry) => entry.id === trial.id);
  if (row?.startup === "scheduled-task" && (row.snapshot?.kind === "trial" || row.snapshot?.kind === "release") &&
      row.snapshot.kind === (trial.kind ?? "trial") && row.snapshot.folder === process.cwd() &&
      row.home === join(root, "home") && row.network === "local" && row.name === trial.name &&
      row.snapshot.commit === trial.commit && row.snapshot.version === trial.version &&
      row.corePort === trial.corePort && row.pagePort === trial.pagePort && !lockHolder(join(row.home, "state", "core.lock"))) {
    process.argv[2] = crypto.randomUUID();
    process.env[`${envName(row.name)}_HOME`] = row.home;
    await import("./trial-host.ts");
  }
} finally {
  releaseLock(lock);
}
