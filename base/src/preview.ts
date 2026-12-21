import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type AppDef, BrowserSessions, ensureHome, ensureToken, method, RpcError, type Running, start, type Table } from "../../src/index.ts";
import { inventory } from "./inventory.ts";
import { reveal } from "./locations.ts";
import { maintenance } from "./maintenance.ts";
import { previewApp } from "./preview-app.ts";
import { rehearsalInstall } from "./rehearsal.ts";
import { Folder, InstallationId, readRegistry } from "./registry.ts";
import { trials, withTrial } from "./trial.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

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
function trialControls(id: string, rehearsal?: Rehearsal) {
  let closing = false;
  const pending = new Set<Promise<unknown>>();
  const allowed: Table = {
    ...trials, "app.status": inventory["app.status"], "app.locations": inventory["app.locations"], "app.reveal": reveal,
    "app.candidate": maintenance["app.candidate"], "app.apply": maintenance["app.apply"], "app.rollback": maintenance["app.rollback"],
  };
  if (rehearsal) allowed["app.rehearse"] = rehearsal;
  const controls: Table = {};
  for (const [name, action] of Object.entries(allowed)) {
    controls[name] = {
      ...action, who: ["operator"],
      async run(ctx, input) {
        if (closing) throw new RpcError("busy", "The dashboard is closing.");
        if (ctx.caller.kind !== "owner" && input.id !== id) throw new RpcError("forbidden", "This dashboard manages only the selected trial.");
        const operation = Promise.resolve(action.run(ctx, input));
        pending.add(operation);
        try { return await operation; } finally { pending.delete(operation); }
      },
    };
  }
  return {
    controls,
    async finish() {
      closing = true;
      await Promise.allSettled(pending);
    },
  };
}

type Dashboard = { demo: Table; trial?: never; rehearsal?: never } | { demo?: never; trial?: string; rehearsal?: Rehearsal };

export async function launchDashboard(def: AppDef, home: string, { demo, trial, rehearsal }: Dashboard = {}) {
  if (trial !== undefined && !rehearsal) await withTrial(home, trial, async row => row);
  const management = trial ? trialControls(trial, rehearsal) : undefined;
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
    const reads = Object.fromEntries(Object.entries(inventory).map(([name, m]) => [name, { ...m, who: ["operator"] }]));
    const pageMethods = management?.controls ?? { ...reads, "app.reveal": reveal };
    const info = method({
      about: "Show this Base home and whether it is disposable.", who: ["operator"],
      output: z.object({ home: Folder, preview: z.boolean(), trial: InstallationId.optional(), rehearsal: z.enum(["ready", "installed"]).optional() }),
      async run() {
        const state = rehearsal ? (await readRegistry(home)).length ? "installed" : "ready" : undefined;
        return { home, preview: !!demo, trial, rehearsal: state } as const;
      },
    });
    server = await start({
      ...def, methods: { ...(demo ?? def.methods), ...pageMethods, "base.info": info }, web: join(import.meta.dir, "web"),
      headers: {
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'self'; font-src 'self' data:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      },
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

export function dashboardCommand(def: AppDef, mode: "preview" | "dashboard" | "manage" | "rehearse"): NonNullable<AppDef["commands"]>[string] {
  return {
    about: mode === "manage" ? "Manage one local trial in the browser: manage <id>." :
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
        let trial = mode === "manage" ? words[0] : undefined;
        if (mode === "manage" && !words.length && open && process.stdin.isTTY) {
          const ids = (await readRegistry(home)).filter(row => row.snapshot?.kind === "trial").map(row => row.id);
          if (!ids.length) {
            io.err("No trials are installed in this Base home.");
            return 1;
          }
          io.out(`Local trials: ${ids.join(", ")}`);
          trial = prompt("Trial ID to manage on this computer:")?.trim();
        }
        if (mode === "manage" ? words.length > 1 || !InstallationId.safeParse(trial).success : words.length > 0) {
          io.err(`Use ${mode}${mode === "manage" ? " <id>" : ""}. Add --open on Windows to open the browser.`);
          return 2;
        }
        const page = mode === "preview" ? await launchPreview(def) : mode === "rehearse" ? await launchRehearsal(def)
          : await launchDashboard(def, home, { trial });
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
