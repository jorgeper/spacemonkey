import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type AppDef, BrowserSessions, type Core, loadConfig, method, RpcError, start, type Table } from "../../src/index.ts";
import { reveal } from "./locations.ts";
import { networkMethods } from "./network.ts";
import { hash } from "./package.ts";
import { checkAgent, pairing } from "./pairing.ts";
import { pageHeaders } from "./preview.ts";
import { host, providerStatus, TailnetHost } from "./providers.ts";
import { Folder } from "./registry.ts";
import { windowsTask } from "./startup.ts";

const Mode = z.enum(["local", "tailscale", "dev-tunnel"]);
type Mode = z.infer<typeof Mode>;
const unavailable = () => new RpcError("unavailable", "Start Base with host before requesting a link.");

// The host is an explicit grant, separate from the read-only dashboard and single-app Manage.
export function station(def: AppDef) {
  const networks = new Map<string, ReturnType<typeof networkMethods>>();
  const pending = new Set<Promise<unknown>>();
  let closing = false;
  let local = "";
  let remote = "";
  let mode: Mode = "local";
  let sessions: BrowserSessions | undefined;
  let core: Core | undefined;
  let link: { proof: string; expires: number; origin: string } | undefined;
  const done = Promise.withResolvers<void>();
  function issue(origin: string) {
    if (!origin || !sessions || closing) throw unavailable();
    const key = randomBytes(32).toString("hex");
    link = { proof: hash(key), origin, expires: Date.now() + 300_000 };
    return `${origin}/#${key}`;
  }
  const methods: Table = {
    ...def.methods,
    "computer.folder": { ...def.methods["computer.folder"]!, who: ["operator", "paired"] },
    "app.reveal": {
      ...reveal, async run(ctx, input) {
        if (ctx.caller.kind === "person" && ctx.caller.person.id !== "local") throw new RpcError("forbidden", "Open folders on the local computer.");
        return reveal.run(ctx, reveal.input!.parse(input));
      },
    },
    "base.info": method({
      about: "Identify this Base computer and page.", who: ["operator", "paired", "agent"],
      output: z.object({ station: z.string(), home: Folder, preview: z.literal(false), windowsStartup: z.boolean(),
        mode: Mode, address: z.string() }),
      run(ctx) {
        checkAgent(ctx);
        return { station: hostname(), home: ctx.home, preview: false as const, windowsStartup: process.platform === "win32",
          mode, address: remote || local };
      },
    }),
    "station.link": method({
      about: "Issue one five-minute browser sign-in for this host. Use --local for recovery.", changes: true,
      input: z.object({ local: z.boolean().optional() }), output: z.string(),
      run: (_, input) => issue(input.local || mode === "local" ? local : remote),
    }),
    "station.revoke": method({
      about: "Sign out all Base browsers and cancel outstanding links.", changes: true,
      input: z.object({ confirm: z.literal(true) }), output: z.number(),
      run() {
        if (!sessions) throw unavailable();
        link = undefined;
        return sessions.revoke("--all");
      },
    }),
    "station.stop": method({
      about: "Stop the Base host and its routes, leaving installed apps running.", changes: true,
      input: z.object({ confirm: z.literal(true) }), output: z.boolean(),
      run() {
        if (!sessions) throw unavailable();
        setTimeout(() => done.resolve(), 100);
        return true;
      },
    }),
    "station.startup": method({
      about: "Start this Base host at Windows sign-in or remove the matching task.", changes: true,
      input: z.object({ startup: z.enum(["manual", "scheduled-task"]), confirm: z.literal(true) }), output: z.string(),
      async run(ctx, input) {
        if (!sessions) throw unavailable();
        await windowsTask(ctx.home, input.startup, mode);
        return input.startup;
      },
    }),
  };
  const grants = ["library.list", "library.releases", "app.list", "app.status", "app.locations", "app.logs",
    "app.start", "app.stop", "app.restart", "app.health", "app.backup", "app.restore", "app.install", "app.release",
    "app.releases", "app.verify", "app.rollback", "app.uninstall", "app.startup", "app.route", "app.network",
    "app.candidate", "app.apply", "app.source", "app.github", "app.issues",
    "computer.status", "computer.development", "project.account", "project.new", "project.create", "project.clone", "project.repository"];
  for (const name of grants) {
    const action = def.methods[name]!;
    methods[name] = {
      ...action, who: ["operator", "agent", "paired"],
      async run(ctx, input) {
        if (closing) throw new RpcError("busy", "The host is shutting down.");
        checkAgent(ctx);
        const id = input.id;
        let selected = action;
        if (name === "app.route" || name === "app.network") {
          const routes = networks.get(id) ?? networkMethods(id);
          networks.set(id, routes);
          selected = name === "app.route" ? routes.route : routes.network;
        }
        if (name === "app.uninstall" && networks.get(id)?.active) throw new RpcError("busy", "Disconnect this app's routes before uninstalling.");
        const operation = Promise.resolve(selected.run(ctx, input));
        pending.add(operation);
        try { return await operation; }
        finally { pending.delete(operation); }
      },
    };
  }

  const peers = pairing(methods, () => remote);
  Object.assign(methods, peers.methods);

  function access(req: Request) {
    const headers = req.headers;
    if (!local || headers.has("tailscale-funnel-request") || headers.has("forwarded")) return;
    const host = headers.get("x-forwarded-host") ?? headers.get("host");
    const origin = remote && host === new URL(remote).host ? remote : local;
    if (host !== new URL(origin).host || (req.method !== "GET" && req.method !== "HEAD" && headers.get("origin") !== origin)) return;
    if (origin === local) {
      if ([...headers.keys()].some(h => h.startsWith("x-forwarded-") || h.startsWith("tailscale-"))) return;
      return { origin, owner: "" };
    }
    const login = headers.get("tailscale-user-login")?.trim();
    if (mode === "tailscale" && !login) return;
    return { origin, owner: mode === "tailscale" ? hash(login!) : "dev-tunnel" };
  }
  const app: AppDef = {
    ...def, methods, web: join(import.meta.dir, "web"), headers: pageHeaders,
    gate(req) {
      if (!access(req) || req.headers.has("upgrade")) return new Response(null, { status: 403 });
    },
    identify(req) {
      const site = access(req);
      if (core && site?.origin === remote && mode === "tailscale" && req.headers.has("authorization")) {
        return peers.identify(core, req, req.headers.get("tailscale-user-login")!.trim());
      }
      return site && sessions?.read(req, site.origin, site.owner)?.admin ? { id: site.owner ? "remote" : "local", role: "operator" } : null;
    },
    routes(req) {
      if (req.method !== "POST" || new URL(req.url).pathname !== "/signin") return;
      const site = access(req);
      const key = req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
      if (!sessions || !site || !key || !link || site.origin !== link.origin || link.expires <= Date.now() || hash(key) !== link.proof) {
        return new Response(null, { status: 403 });
      }
      link = undefined;
      return new Response(null, { status: 204, headers: {
        "cache-control": "no-store", "set-cookie": sessions.issue(req, site.origin, site.owner, true),
      } });
    },
  };
  async function launch(home: string, network: Mode) {
    mode = network;
    const config = loadConfig(home);
    const web = z.object({ tailnet_host: TailnetHost.optional() }).optional().safeParse(config.values.web);
    if (network === "tailscale" && (config.problem || !web.success)) {
      throw new RpcError("invalid", "Check config.toml. Use a full Tailscale DNS name without a scheme, path or port for web.tailnet_host.");
    }
    const dedicated = network === "tailscale" && web.data?.tailnet_host;
    const server = await start(app, home);
    core = server.core;
    let connection: Awaited<ReturnType<typeof host>> | undefined;
    async function close() {
      closing = true;
      link = undefined;
      await Promise.allSettled(pending);
      await Promise.all([...networks.values()].map(routes => routes.close()));
      await connection?.close();
      server.stop();
      sessions?.close();
    }
    try {
      const port = server.pagePort!;
      local = `http://127.0.0.1:${port}`;
      sessions = new BrowserSessions(join(home, "state"), def.name, port);
      if (dedicated) {
        // A dedicated node owns its Serve configuration independently of the Base process.
        remote = `https://${dedicated.toLowerCase()}`;
      } else if (network !== "local") {
        const status = await providerStatus(network, port);
        if (status.state !== "ready") throw new RpcError("unavailable", `Check ${network}: ${status.state}. No route was replaced.`);
        connection = await host(network, port, "address" in status ? status.address : undefined);
        remote = connection.address;
        void connection.exited.then(() => { remote = ""; if (!closing) done.resolve(); });
      }
      return { server, close, origin: remote || local };
    } catch (error) {
      await close();
      throw error;
    }
  }
  const command: NonNullable<AppDef["commands"]>[string] = {
    about: "Run the Base operator page: host [local|tailscale|dev-tunnel].",
    async run(args, io) {
      const scheduled = args[1] === "--scheduled";
      const network = Mode.safeParse(args[0] ?? "local");
      if (!network.success || args.length > (scheduled ? 2 : 1)) { io.err(this.about); return 2; }
      const stop = () => done.resolve();
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);
      try {
        const page = await launch(scheduled ? process.cwd() : io.target.home!, network.data);
        try {
          if (!scheduled) io.out(`Open within five minutes: ${issue(page.origin)}\nUse station link for another sign-in. Ctrl+C stops Base.`);
          await done.promise;
          if (mode !== "local" && !remote) throw new RpcError("unavailable", "The private route closed. Restart the Base host.");
        } finally { await page.close(); }
        return 0;
      } catch (error) {
        io.err(error instanceof RpcError ? error.message : "Cannot run Base. Check setup, the home lock, ports and provider sign-in.");
        return 1;
      } finally {
        process.off("SIGTERM", stop);
        process.off("SIGINT", stop);
      }
    },
  };
  return { launch, command, methods };
}
