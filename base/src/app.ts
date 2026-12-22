import { z } from "zod";
import { type AppDef, method } from "../../src/index.ts";
import { name, version } from "../package.json";
import { activityStore } from "./activity.ts";
import { computer } from "./computer.ts";
import { connect, editSource } from "./development.ts";
import { inspectSource, SourceReport } from "./inspect.ts";
import { inventory } from "./inventory.ts";
import { install } from "./install.ts";
import { library } from "./library.ts";
import { maintenance } from "./maintenance.ts";
import { networkMethods } from "./network.ts";
import { startupMethod } from "./startup.ts";
import { trials } from "./trial.ts";

const network = networkMethods();

export const def: AppDef = {
  name,
  version,
  about: "Space Monkey Base manages apps on this computer.",
  port: 4890,
  migrations: [activityStore],
  methods: {
    ...inventory,
    ...computer,
    ...library,
    ...trials,
    ...maintenance,
    "app.network": network.network,
    "app.route": network.route,
    "app.install.trial": install,
    "app.startup": startupMethod(),
    "source.connect": connect,
    "source.change": editSource,
    "source.inspect": method({
      about: "Read what a checkout declares, not what is installed or running.",
      input: z.object({ folder: z.string().min(1).describe("Absolute path to the app's checkout.") }),
      output: SourceReport,
      run: (_, { folder }) => inspectSource(folder),
      show: (report: z.infer<typeof SourceReport>) => [
        `Source: ${report.name} ${report.declaredVersion}`,
        `Space Monkey: ${report.frameworkTag ?? "no recognized release tag"}`,
        ...(report.hasFrameworkPatch ? ["Review the Space Monkey patch before upgrading."] : []),
      ].join("\n"),
    }),
  },
};
