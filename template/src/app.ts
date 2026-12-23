import type { AppDef } from "spacemonkey";
import pkg from "../package.json" with { type: "json" };
import { methods, migrations } from "./methods.ts";

export const def: AppDef = {
  name: "__name__",
  // The name as people read it: on the sign-in page, in Settings and in what the commands say.
  title: "__Name__",
  // The version is kept in package.json, and read from there.
  version: pkg.version,
  about: "__Name__ keeps short notes. Replace this sentence: people read it in `__name__ help` and agents are told it.",
  port: __port__,
  methods,
  migrations,
  // Keep this backup declaration only while everything to restore lives under state.
  backup: "state",
  web: import.meta.dir + "/web",
  // Who is looking at the page is the kit's to say, from `[network] mode` in config.toml: Tailscale's word on a
  // tailnet, else a sign-in link from `__name__ web link`. Administration is at `/admin`, for whoever installed
  // the app. Roles, people and connected apps come with `permissions`: see ADMIN.md in the kit.
};
