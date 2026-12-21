import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type AppDef, start } from "../../src/index.ts";

// Only the generated, throwaway app runs with a test identity. No owner token crosses IPC.
if (!process.send) throw new Error("Start the preview through Base.");
const { def }: { def: AppDef } = await import(pathToFileURL(resolve("src", "app.ts")).href);
if (def.backup !== "state" || def.store !== undefined) throw new Error("Expected the generated app's default state folder.");
const app = await start(def, process.argv[2]!, {
  port: Number(process.argv[3]), pagePort: Number(process.argv[4]), as: "preview",
});
function stop() {
  app.stop();
  process.exit(0);
}
process.on("disconnect", stop);
process.on("message", (message) => {
  if (message === "stop") stop();
});
process.send({ corePort: app.port, pagePort: app.pagePort, version: app.core.def.version });
