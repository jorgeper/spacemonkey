import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type AppDef, BrowserSessions, Core, ensureHome, ensureToken, method, RpcError, type Running, start, type Table } from "../../src/index.ts";
import { editSource } from "./development.ts";
import { inventory } from "./inventory.ts";
import { reveal } from "./locations.ts";
import { maintenance } from "./maintenance.ts";
import { networkMethods } from "./network.ts";
import { previewApp } from "./preview-app.ts";
import { rehearsalInstall } from "./rehearsal.ts";
import { Folder, Installation, InstallationId, readRegistry } from "./registry.ts";
import { releaseReads } from "./releases.ts";
import { sources } from "./source.ts";
import { trials, withTrial } from "./trial.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const pageHeaders = {
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'self'; font-src 'self' data:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
};

export async function launchPreview(def: AppDef) {
  const home = await mkdtemp(join(tmpdir(), "spacemonkey-preview-"));
  let demo: Awaited<ReturnType<typeof previewApp>> | undefined;
  async function discard() {
    try {
      await demo?.close();
    } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  try {
    ensureHome(home);
    ensureToken(home, def.name);
    demo = await previewApp(home);
    const page = await launchDashboard(def, home, { demo: demo.methods });
    return { url: page.url, async close() { await page.close(); await discard(); } };
  } catch (error) {
    await discard();
    throw error;
  }
}

export async function launchRehearsal(def: AppDef) {
  const home = await mkdtemp(join(tmpdir(), "spacemonkey-rehearsal-"));
  const discard = () => rm(home, { recursive: true, force: true, maxRetries: 5 });
  try {
    ensureHome(home);
    ensureToken(home, def.name);
    const rehearsal = await rehearsalInstall(home);
    const page = await launchDashboard({ ...def, port: 0, methods: {} }, home, { trial: "notes", rehearsal });
    return {
      url: page.url,
      async close() {
        await page.close();
        if ((await readRegistry(home)).length) {
          await withTrial(home, "notes", async (row, _, app) => { await app.stop(); return row; });
        }
        await discard();
      },
    };
  } catch (error) {
    await discard();
    throw error;
  }
}

type Rehearsal = Awaited<ReturnType<typeof rehearsalInstall>>;

// The local launcher chooses the trial. No browser request can expand this grant.
function scopedControls(id: string, rehearsal?: Rehearsal, development?: string, startup?: Table[string]) {
  let closing = false;
  let removed: Pick<Installation, "home" | "backupFolder"> | undefined;
  const pending = new Set<Promise<unknown>>();
  const network = networkMethods(development ? undefined : id, !!rehearsal);
  const allowed: Table = {
    "app.network": network.network,
    ...releaseReads,
    ...sources, "app.status": inventory["app.status"], "app.locations": inventory["app.locations"], "app.reveal": reveal,
    "app.logs": trials["app.logs"],
  };
  if (!development) Object.assign(allowed, trials, {
    "app.candidate": maintenance["app.candidate"], "app.apply": maintenance["app.apply"], "app.rollback": maintenance["app.rollback"],
    "app.uninstall": maintenance["app.uninstall"],
  });
  if (startup) allowed["app.startup"] = startup;
  if (!development && !rehearsal) {
    allowed["app.release"] = maintenance["app.release"];
    allowed["app.route"] = network.route;
  }
  if (development || rehearsal) allowed["source.change"] = editSource;
  if (rehearsal) allowed["app.rehearse"] = rehearsal;
  const controls: Table = {};
  for (const [name, action] of Object.entries(allowed)) {
    controls[name] = {
      ...action, who: ["operator"],
      async run(ctx, input) {
        if (closing) throw new RpcError("busy", "The dashboard is closing.");
        if (removed && ctx.caller.kind !== "owner") throw new RpcError("not_found", "This trial was uninstalled. Close the dashboard.");
        const target = name === "source.change" ? input.request.id : input.id;
        if (ctx.caller.kind !== "owner" && target !== id) throw new RpcError("forbidden", "This dashboard manages only the selected app.");
        if (name === "app.uninstall" && network.active) throw new RpcError("busy", "Disconnect the app's private routes before uninstalling.");
        const operation = Promise.resolve(action.run(ctx, input));
        pending.add(operation);
        try {
          const result = await operation;
          if (name === "app.uninstall" && target === id) {
            const { home, backupFolder } = Installation.parse(result);
            removed = { home, backupFolder };
          }
          return result;
        } finally { pending.delete(operation); }
      },
    };
  }
  return {
    controls,
    get removed() { return removed; },
    async finish() {
      closing = true;
      await Promise.allSettled(pending);
      await network.close();
    },
  };
}

type Dashboard = { demo: Table; trial?: never; rehearsal?: never; development?: never }
  | { demo?: never; trial?: string; rehearsal?: Rehearsal; development?: never }
  | { demo?: never; trial?: never; rehearsal?: never; development: string };

export async function launchDashboard(def: AppDef, home: string, { demo, trial, rehearsal, development }: Dashboard = {}) {
  if (trial !== undefined && !rehearsal) await withTrial(home, trial, async row => row);
  const selected = trial ?? development;
  const startup = trial && !rehearsal && process.platform === "win32" ? def.methods["app.startup"] : undefined;
  const management = selected ? scopedControls(selected, rehearsal, development, startup) : undefined;
  let server: Running | undefined;
  let sessions: BrowserSessions | undefined;
  async function close() {
    // Ctrl+C must not interrupt a browser operation between moving the builds and saving the registry.
    if (management) await management.finish();
    server?.stop();
    sessions?.close();
  }
  try {
    const key = randomBytes(32).toString("hex");
    let pending = digest(key);
    const expires = Date.now() + 5 * 60_000;
    let origin = "";
    const reads = Object.fromEntries(Object.entries({ ...inventory, "app.logs": trials["app.logs"],
      "app.network": networkMethods(undefined, !!demo).network }).map(([name, m]) => [name, { ...m, who: ["operator"] }]));
    const pageMethods = management?.controls ?? { ...reads, "app.reveal": reveal };
    const info = method({
      about: "Show this Base home and whether it is disposable.", who: ["operator"],
      output: z.object({ home: Folder, preview: z.boolean(), trial: InstallationId.optional(), development: InstallationId.optional(),
        windowsStartup: z.literal(true).optional(), removed: Installation.pick({ home: true, backupFolder: true }).optional(),
        rehearsal: z.enum(["ready", "installed", "uninstalled"]).optional() }),
      async run() {
        const removed = management?.removed;
        const state = !rehearsal ? undefined : removed ? "uninstalled" : (await readRegistry(home)).length ? "installed" : "ready";
        return { home, preview: !!demo, trial, development, rehearsal: state, windowsStartup: startup ? true : undefined, removed } as const;
      },
    });
    server = await start({
      ...def, methods: { ...(demo ?? def.methods), ...pageMethods, "base.info": info }, web: join(import.meta.dir, "web"),
      headers: pageHeaders,
      gate(req) {
        if (!origin || req.headers.get("host") !== new URL(origin).host ||
          [...req.headers.keys()].some((h) => h === "forwarded" || h.startsWith("x-forwarded-")) ||
          (req.method === "POST" && req.headers.get("origin") !== origin)) {
          return new Response("Local dashboard only.", { status: 403 });
        }
      },
      identify: (req) => !pending && sessions?.read(req, origin, "")?.admin ? { id: "local", role: "operator" } : null,
      routes(req) {
        if (req.method !== "POST" || new URL(req.url).pathname !== "/signin") return;
        const proof = req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
        if (!sessions || !proof || Date.now() >= expires || digest(proof) !== pending) {
          return new Response("This link is invalid or expired.", { status: 403 });
        }
        pending = "";
        return new Response(null, {
          status: 204, headers: { "set-cookie": sessions.issue(req, origin, "", true), "cache-control": "no-store" },
        });
      },
    }, home, { port: demo ? 0 : undefined, pagePort: 0 });
    if (!server.pagePort) throw new Error("Cannot start the Base page.");
    sessions = new BrowserSessions(home, def.name, server.pagePort);
    origin = `http://127.0.0.1:${server.pagePort}`;
    if (demo) await server.core.call({ kind: "owner" }, "app.start", { id: "notes" });
    return { url: `${origin}/#${key}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export function dashboardCommand(def: AppDef, mode: "preview" | "dashboard" | "manage" | "rehearse" | "develop"): NonNullable<AppDef["commands"]>[string] {
  return {
    about: mode === "manage" ? "Manage one local trial in the browser: manage <id>." :
      mode === "develop" ? "Manage one trusted checkout in the browser: develop <id>." :
      mode === "rehearse" ? "Rehearse a local installation, update and rollback with disposable data." :
      mode === "preview" ? "Try Base in a browser with a disposable local app." : "View this computer's app inventory in a browser.",
    async run(args, io) {
      const open = args.at(-1) === "--open" && process.platform === "win32";
      const words = open ? args.slice(0, -1) : args;
      const home = io.target.home!;
      const done = Promise.withResolvers<void>();
      const stop = () => done.resolve();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      try {
        const scoped = mode === "manage" || mode === "develop";
        let selected = scoped ? words[0] : undefined;
        if (scoped && !words.length && open && process.stdin.isTTY) {
          const develop = mode === "develop";
          if (develop && !existsSync(home)) {
            if (prompt(`Create a private Base home at ${home}? Type yes:`)?.trim() !== "yes") return 0;
            ensureHome(home);
            ensureToken(home, def.name);
          }
          const records = (await readRegistry(home)).filter(row => develop ? row.source : row.snapshot?.kind === "trial" || row.snapshot?.kind === "release");
          if (develop) {
            for (const row of records) io.out(`${row.id}: ${row.source?.main ?? row.source?.folder}`);
            selected = prompt("Trusted source ID, or + to connect an existing Space Monkey clone:")?.trim();
            if (selected === "+") {
              const folder = prompt("Full path of the trusted main clone:")?.trim().replace(/^"(.*)"$/, "$1");
              selected = prompt("New source ID:")?.trim();
              if (!folder || !InstallationId.safeParse(selected).success) return 2;
              const core = new Core(def, home);
              try { await core.call({ kind: "owner" }, "source.connect", { id: selected, folder }); }
              finally { core.stop(); }
            }
          } else {
            if (!records.length) {
              io.err("No installations in this Base home.");
              return 1;
            }
            io.out(`Installations: ${records.map(row => row.id).join(", ")}`);
            selected = prompt("Installation ID to manage on this computer:")?.trim();
          }
        }
        if (scoped ? words.length > 1 || !InstallationId.safeParse(selected).success : words.length > 0) {
          io.err(`Use ${mode}${scoped ? " <id>" : ""}. Add --open on Windows to open the browser.`);
          return 2;
        }
        const page = mode === "preview" ? await launchPreview(def) : mode === "rehearse" ? await launchRehearsal(def)
          : await launchDashboard(def, home, mode === "develop" ? { development: selected! } : { trial: selected });
        try {
          let opened = false;
          if (open) {
            const shell = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
            opened = Bun.spawnSync([
              shell, "-NoProfile", "-NonInteractive", "-Command",
              "$link = $env:BASE_PREVIEW_URL; Remove-Item Env:BASE_PREVIEW_URL; Start-Process -FilePath $link -ErrorAction Stop",
            ], { env: { ...process.env, BASE_PREVIEW_URL: page.url }, stderr: "ignore", timeout: 10_000 }).success;
            if (!opened) io.err("Could not open the browser automatically.");
          }
          io.out(opened ? "Base is open in your browser." : `Open this one-time link within five minutes:\n${page.url}`);
          io.out(mode === "preview" || mode === "rehearse" ? "Keep this window open. Press Ctrl+C to stop and delete the temporary app and backups."
            : "Press Ctrl+C to close the dashboard. Installed apps will keep running.");
          await done.promise;
        } finally {
          await page.close();
        }
      } catch (error) {
        if (error instanceof RpcError) io.err(error.message);
        else if (error instanceof Error && "code" in error && error.code === "ENOENT") {
          io.err("Cannot find the Base home or trial files. Check setup and the installation paths.");
        } else throw error;
        return 1;
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      return 0;
    },
  };
}
