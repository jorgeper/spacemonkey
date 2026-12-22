import { ask, type Frame, settingsGroup } from "tofu";
import type { Network } from "../network.ts";
import type { Provider } from "../page-bridge.ts";
import type { Installation } from "../registry.ts";
import { computer } from "./client.ts";
import { detail } from "./locations.ts";
import { admin, external, type Perform } from "./management.ts";
import { button, chip, node, statusRow } from "./ui.ts";

const names = { tailscale: "Tailscale", "dev-tunnel": "Dev Tunnel" };
const states = {
  "local-only": "Local only", missing: "CLI not found", unknown: "Check provider", "sign-in": "Sign in",
  ready: "Not connected", active: "Active", recorded: "Recorded", external: "Configured elsewhere", conflict: "Route conflict",
};

function address(label: string, value: string | undefined, open: boolean) {
  const row = detail(label, value ?? "Not recorded", { copy: value });
  if (value && open) row.append(external("Open", value));
  return row;
}

export function networkPage(app: Installation, network: Network, frame: Frame, kind: "network" | "local" | Provider, perform?: Perform) {
  const { id, pagePort, corePort, runtime } = app;
  const local = pagePort ? `http://127.0.0.1:${pagePort}/` : undefined;
  const healthy = runtime?.health === "healthy";
  const go = (kind: string) => frame.push({ kind, about: id });
  const links = admin(app, "people", "roles", "connected-apps");
  const refresh = button("Refresh network", () => frame.redraw());
  if (kind === "network") {
    const rows = [statusRow({ name: "Local", icon: "monitor", sub: local ?? "This computer" },
      chip(runtime?.health ?? runtime?.state ?? "Unknown", healthy ? "ok" : runtime?.health === "unhealthy" ? "danger" : "muted"),
      () => go("local"))];
    for (const key of ["tailscale", "dev-tunnel"] as const) {
      const { state, address, supported } = network[key];
      rows.push(statusRow({ name: names[key], icon: key === "tailscale" ? "link" : "cloud",
        sub: state !== "ready" ? address : undefined,
        value: ["active", "recorded", "external"].includes(state) ? "Manage" : "Details" },
      chip(states[state], state === "active" && supported ? "ok" : "muted"), () => go(key)));
    }
    return [settingsGroup("How to reach the app", rows,
      "Local stays available while the app runs. Tailscale and Dev Tunnel are independent. Neither grants app permissions."), refresh, links];
  }
  if (kind === "local") {
    const rows = [address("Page on this computer", local, healthy && !computer && location.hostname === "127.0.0.1"),
      detail("Private core", corePort ? `127.0.0.1:${corePort}` : "Not recorded", {
        help: "Only the app page can be shared. The owner and agent core stays on this computer.",
      })];
    if (perform) {
      const health = button("Check health", () => perform("health", health));
      rows[0]!.append(health);
    }
    return [settingsGroup("Local", rows, "Start or stop the app on its overview."), admin(app, "diagnostics")];
  }
  return [providerPage(app, network[kind], kind, perform), refresh, links];
}

function providerPage(app: Installation, route: Network[Provider], key: Provider, perform?: Perform) {
  const tail = key === "tailscale";
  const { state, supported } = route;
  const active = state === "active";
  const provider = tail ? "Tailscale Serve" : "Microsoft Dev Tunnels";
  const instructions = {
    "local-only": "This workspace cannot share the page. Use Manage with a supported installation.",
    missing: `Install the ${names[key]} CLI on this computer, then sign in.`,
    unknown: `Check that ${names[key]} is running and signed in. Base could not confirm its status.`,
    "sign-in": `Sign in with ${names[key]} on this computer, then refresh.`,
    conflict: "A conflicting route was found. Check the provider's existing configuration. Base will not replace it.",
    external: "Configured outside Base. Use the provider to change it. Base will not take it over.",
    recorded: "From this computer's registry, not a live check. Base will not replace this route.",
    active: supported ? "Closing Manage ends this route, not the app." : "Forwarding paused. Start a supported build or disconnect this route.",
    ready: !perform ? "Open Manage for this installation to connect." : app.runtime?.state !== "running" ?
      "Start the app first." : !supported ? "This build has not enabled sign-in through this provider." :
        "Connect for this Manage session. Closing Manage ends the route, not the app.",
  };
  const status = detail(provider, instructions[state], { status: states[state], tone: active && supported ? "ok" : "muted" });
  const rows = [status];
  if (route.address) rows.push(address(state === "ready" ? "Proposed address" : "Page address", route.address,
    state !== "ready" && app.runtime?.health === "healthy" && (!active || supported)));
  if (["missing", "sign-in", "unknown", "conflict"].includes(state)) {
    status.append(external("Setup guide", tail ? "https://tailscale.com/kb/1312/serve" :
      "https://learn.microsoft.com/en-us/azure/developer/dev-tunnels/get-started"));
  }
  if (perform && (active || (state === "ready" && supported))) {
    const action = active ? "Disconnect" : "Connect";
    const change = button(action, async () => {
      if (await ask({
        title: `${action} ${app.id} ${active ? "from" : "to"} ${names[key]}?`,
        body: active ? `End ${route.address} only. Local and other routes stay available.` :
          `Share the page on this computer (port ${app.pagePort}) ${tail ? `at ${route.address} with your tailnet` :
            "through a temporary private tunnel for the signed-in developer"}. Keep Manage open. The private core stays local.`,
        ok: action, danger: active,
      })) await perform("route", change, { provider: key, action: active ? "disconnect" : "share",
        installed: app.snapshot?.commit, pagePort: app.pagePort, address: route.address, confirm: true });
    });
    const bar = node("div", "t-row controls");
    bar.append(change);
    rows.push(bar);
  }
  return settingsGroup(names[key], rows, tail ? "Tailnet only. The app still checks the signed-in person. No public Funnel." :
    "Development only. Microsoft Dev Tunnels requires sign-in. The app must also check its own users.");
}
