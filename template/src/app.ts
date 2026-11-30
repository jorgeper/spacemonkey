import { type AppDef, tailscaleIdentity } from "spacemonkey";
import { methods, migrations } from "./methods.ts";

export const def: AppDef = {
  name: "__name__",
  version: "0.1.0",
  about: "__Name__ keeps short notes. Replace this sentence: people read it in `__name__ help` and agents are told it.",
  port: 4900,
  methods,
  migrations,
  web: new URL("./web", import.meta.url).pathname,
  // Who is looking at the page, as Tailscale Serve says in front of the page port. For another sign-in
  // proxy use `proxyIdentity`, or write your own: a function from the request to a person, or null.
  identify: tailscaleIdentity(),
};
