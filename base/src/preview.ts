import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type AppDef, BrowserSessions, ensureHome, ensureToken, method, type Running, start } from "../../src/index.ts";
import { inventory } from "./inventory.ts";
import { reveal } from "./locations.ts";
import { previewApp } from "./preview-app.ts";
import { Folder } from "./registry.ts";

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
    const page = await launchDashboard(def, home, demo.methods);
    return { url: page.url, async close() { page.close(); await discard(); } };
  } catch (error) {
    await discard();
    throw error;
  }
}

export async function launchDashboard(def: AppDef, home: string, demo?: AppDef["methods"]) {
  let server: Running | undefined;
  let sessions: BrowserSessions | undefined;
  function close() {
    server?.stop();
    sessions?.close();
  }
  try {
    const key = randomBytes(32).toString("hex");
    let pending = digest(key);
    const expires = Date.now() + 5 * 60_000;
    let origin = "";
    // Only the disposable preview grants the browser any operations that change an app.
    const reads = Object.fromEntries(Object.entries(inventory).map(([name, m]) => [name, { ...m, who: ["operator"] }]));
    const info = method({
      about: "Show this Base home and whether it is disposable.", who: ["operator"],
      output: z.object({ home: Folder, preview: z.boolean() }),
      run: () => ({ home, preview: !!demo }),
    });
    server = await start({
      ...def, methods: { ...(demo ?? def.methods), ...reads, "base.info": info, "app.reveal": reveal }, web: join(import.meta.dir, "web"),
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
    close();
    throw error;
  }
}

export function dashboardCommand(def: AppDef, mode: "preview" | "dashboard"): NonNullable<AppDef["commands"]>[string] {
  return {
    about: mode === "preview" ? "Try Base in a browser with a disposable local app." : "View this computer's app inventory in a browser.",
    async run(args, io) {
      const open = args.length === 1 && args[0] === "--open" && process.platform === "win32";
      if (args.length && !open) {
        io.err(`Use ${mode}, or ${mode} --open on Windows.`);
        return 2;
      }
      const done = Promise.withResolvers<void>();
      const stop = () => done.resolve();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      try {
        const page = mode === "preview" ? await launchPreview(def) : await launchDashboard(def, io.target.home!);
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
          io.out(mode === "preview" ? "Keep this window open. Press Ctrl+C to stop and delete the preview."
            : "Press Ctrl+C to close the dashboard. Installed apps will keep running.");
          await done.promise;
        } finally {
          await page.close();
        }
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      return 0;
    },
  };
}
