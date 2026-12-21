import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppDef, BrowserSessions, ensureHome, ensureToken, type Running, start } from "../../src/index.ts";
import { inventory } from "./inventory.ts";
import { previewApp } from "./preview-app.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export async function launchPreview(def: AppDef) {
  const home = await mkdtemp(join(tmpdir(), "spacemonkey-preview-"));
  let server: Running | undefined;
  let sessions: BrowserSessions | undefined;
  let demo: Awaited<ReturnType<typeof previewApp>> | undefined;
  async function close() {
    server?.stop();
    sessions?.close();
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
    const key = randomBytes(32).toString("hex");
    let pending = digest(key);
    const expires = Date.now() + 5 * 60_000;
    let origin = "";
    // This server has no installer or checkout inspector, and never opens the real registry.
    const methods = Object.fromEntries(Object.entries(inventory).map(([name, m]) => [name, { ...m, who: ["operator"] }]));
    server = await start({
      ...def, methods: { ...methods, ...demo.methods }, web: join(import.meta.dir, "web"),
      headers: {
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'self'; font-src 'self' data:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      },
      gate(req) {
        if (!origin || req.headers.get("host") !== new URL(origin).host ||
          [...req.headers.keys()].some((h) => h === "forwarded" || h.startsWith("x-forwarded-")) ||
          (req.method === "POST" && req.headers.get("origin") !== origin)) {
          return new Response("Local preview only.", { status: 403 });
        }
      },
      identify: (req) => sessions?.read(req, origin, "")?.admin ? { id: "local", role: "operator" } : null,
      routes(req) {
        if (req.method !== "POST" || new URL(req.url).pathname !== "/signin") return;
        const proof = req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
        if (!sessions || !proof || Date.now() >= expires || digest(proof) !== pending) {
          return new Response("This preview link is invalid or expired.", { status: 403 });
        }
        pending = "";
        return new Response(null, {
          status: 204, headers: { "set-cookie": sessions.issue(req, origin, "", true), "cache-control": "no-store" },
        });
      },
    }, home, { port: 0, pagePort: 0 });
    if (!server.pagePort) throw new Error("Cannot start the preview page.");
    sessions = new BrowserSessions(home, def.name, server.pagePort);
    origin = `http://127.0.0.1:${server.pagePort}`;
    await server.core.call({ kind: "owner" }, "app.start", { id: "notes" });
    return { url: `${origin}/#${key}`, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export function previewCommand(def: AppDef): NonNullable<AppDef["commands"]>[string] {
  return {
    about: "Try Base in a browser with a disposable local app.",
    async run(args, io) {
      const open = args.length === 1 && args[0] === "--open" && process.platform === "win32";
      if (args.length && !open) {
        io.err("Use preview, or preview --open on Windows.");
        return 2;
      }
      const done = Promise.withResolvers<void>();
      const stop = () => done.resolve();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      try {
        const preview = await launchPreview(def);
        try {
          let opened = false;
          if (open) {
            const shell = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
            opened = Bun.spawnSync([
              shell, "-NoProfile", "-NonInteractive", "-Command",
              "$link = $env:BASE_PREVIEW_URL; Remove-Item Env:BASE_PREVIEW_URL; Start-Process -FilePath $link -ErrorAction Stop",
            ], { env: { ...process.env, BASE_PREVIEW_URL: preview.url }, stderr: "ignore", timeout: 10_000 }).success;
            if (!opened) io.err("Could not open the browser automatically.");
          }
          io.out(opened ? "Base is open in your browser." : `Open this one-time link within five minutes:\n${preview.url}`);
          io.out("Keep this window open. Press Ctrl+C to stop and delete the preview.");
          await done.promise;
        } finally {
          await preview.close();
        }
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      return 0;
    },
  };
}
