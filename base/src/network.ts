import { z } from "zod";
import { method, RpcError } from "../../src/index.ts";
import { track } from "./activity.ts";
import { pageBridge, type Provider } from "./page-bridge.ts";
import { host, providerStatus } from "./providers.ts";
import { Commit, Installation, InstallationId, Port } from "./registry.ts";
import { checkSelection, trialProcess, withTrial } from "./trial.ts";

const Route = z.object({
  state: z.enum(["missing", "unknown", "sign-in", "ready", "conflict", "external", "recorded", "active", "local-only"]),
  address: z.httpUrl().optional(), supported: z.boolean(),
});
const Network = z.object({ tailscale: Route, "dev-tunnel": Route });
export type Network = z.infer<typeof Network>;
const provider = z.enum(["tailscale", "dev-tunnel"]);
const target = z.object({ id: InstallationId });
type Session = { address: string; close(): Promise<void> };

export function networkMethods(managed?: string, disposable = false) {
  const routes = new Map<Provider, Session>();
  const network = method({
    about: "Check page routes and private network providers on this computer.",
    input: target.extend({ sessionOnly: z.boolean().optional() }), output: Network,
    async run(ctx, { id, sessionOnly }) {
      const row = Installation.parse(await ctx.call("app.status", { id }));
      const live = !disposable && managed === id ? await (await trialProcess(ctx.home, row)).current() : null;
      async function report(key: Provider): Promise<z.infer<typeof Route>> {
        const active = routes.get(key);
        const supported = !!live?.proxies?.includes(key);
        if (active && managed === id) return { state: "active", address: active.address, supported };
        if (row.network === key) return { state: "recorded", address: row.origin ?? undefined, supported: false };
        if (disposable || !row.pagePort || sessionOnly) return { state: "local-only", supported: false };
        return { ...await providerStatus(key, row.pagePort), supported };
      }
      const [tailscale, tunnel] = await Promise.all([report("tailscale"), report("dev-tunnel")]);
      return { tailscale, "dev-tunnel": tunnel };
    },
  });
  const route = method({
    about: "Connect or disconnect one private page route for this management session.", changes: true,
    input: target.extend({ provider, action: z.enum(["share", "disconnect"]), pagePort: Port, installed: Commit,
      address: z.httpUrl().optional(), confirm: z.literal(true) }), output: Installation,
    run: (ctx, input) => track(ctx, input.id, input.action, () => withTrial(ctx.home, input.id, async (row, _, app) => {
      if (disposable || row.id !== managed) throw new RpcError("forbidden", "Open Manage for the selected installation first.");
      checkSelection(ctx, input.installed, app);
      const key = input.provider;
      const active = routes.get(key);
      const changed = () => new RpcError("changed", "The route changed. Refresh Network and review it again.");
      if (input.pagePort !== row.pagePort) throw changed();
      if (input.action === "disconnect") {
        if (!active || active.address !== input.address) throw changed();
        await active.close();
        routes.delete(key);
        return row;
      }
      if (active || row.pagePort === row.corePort || !(await app.current())?.proxies?.includes(key)) {
        throw new RpcError("unsupported", "Start a build that explicitly supports this provider and check its current routes.");
      }
      const status = await providerStatus(key, row.pagePort);
      if (status.state !== "ready" || ("address" in status ? status.address : undefined) !== input.address) throw changed();
      const bridge = pageBridge(ctx.home, row.id, key);
      try {
        const connection = await host(key, bridge.port, input.address);
        const session = {
          address: connection.address,
          async close() { await connection.close(); await bridge.close(); },
        };
        routes.set(key, session);
        bridge.enable(session.address);
        void connection.exited.then(async () => {
          if (routes.get(key) === session) routes.delete(key);
          await bridge.close();
        });
        return row;
      } catch (error) {
        await bridge.close();
        throw error;
      }
    })),
  });
  return {
    network, route,
    async close() { await Promise.all(Array.from(routes.values(), session => session.close())); },
    get active() { return routes.size > 0; },
  };
}
