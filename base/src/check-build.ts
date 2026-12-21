import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AppDef } from "../../src/index.ts";

// Import trusted trial code in a separate process, without opening a store or starting the app.
const { def }: { def: AppDef } = await import(pathToFileURL(resolve("src", "app.ts")).href);
if (!def.web || def.backup !== "state" || def.store !== undefined) process.exit(1);
const migrations = def.migrations ?? [];
if (migrations.some((migration) => typeof migration !== "string")) process.exit(2);
console.log(JSON.stringify({
  name: def.name, version: def.version, count: migrations.length,
  schema: createHash("sha256").update(JSON.stringify(migrations)).digest("hex"),
}));
