import { existsSync } from "node:fs";
import type { Clock } from "./clock.ts";
import { type AppDef, Core } from "./core.ts";
import { type Front, pageRoute, serveCore, servePage, withHeaders } from "./fronts.ts";
import { loadConfig, origins, ownerToken, paths, ports } from "./home.ts";
import { acquireLock, CORE_LOCK, LockHeldError, releaseLock } from "./lock.ts";
import { jsonLogger, type Log } from "./log.ts";
import { buildPage } from "./page.ts";

/** Where a command writes, and (when it can be read) the text on its standard input. */
export type Io = { out: (s: string) => void; err: (s: string) => void; input?: () => Promise<string> };

/** What a running app is reached at; `stop` ends it. */
export type Running = { core: Core; port: number; pagePort: number | null; stop(): void };

/** Whether the app has a page port: it has a page, or people, or routes of its own. */
const hasPage = (def: AppDef) => def.web !== undefined || def.identify !== undefined || def.routes !== undefined;

/** An app with no ports: its core, and what its page port would answer to a request. */
export type Opened = {
  core: Core;
  fetch(req: Request, srv?: { timeout(req: Request, seconds: number): void; requestIP?(req: Request): { address: string } | null }): Promise<Response>;
  stop(): void;
};

/**
 * Opens an app in `home` without listening anywhere, for the app's own tests: the store is opened, `started`
 * is run and the page is built, and `fetch` answers as the page port would. `home` need not be set up, and
 * no lock is taken. A request for a WebSocket is refused, there being no connection to turn into one.
 */
export async function open(def: AppDef, home: string, opts: { as?: string; clock?: Clock; log?: Log } = {}): Promise<Opened> {
  const core = new Core(def, home, opts.log, opts.clock);
  let ended: void | (() => void);
  try {
    ended = await def.started?.(core, () => {});
    const page = def.web === undefined ? { get: () => null } : await buildPage(def.web);
    const route = pageRoute(core, page, { origins: origins(core.config), as: opts.as });
    return {
      core,
      fetch: async (req, srv) => withHeaders(core, (await route(req, srv)) ?? new Response(null, { status: 400 })),
      stop() {
        ended?.();
        core.stop();
      },
    };
  } catch (e) {
    core.stop();
    throw e;
  }
}

/**
 * Starts an app in `home`: takes the home's lock, opens the store, builds the page and listens on both
 * ports. Throws a plain `Error` whose message is one sentence when it cannot: the home is not set up,
 * another core holds the lock, a port is taken. `as` is passed to the page port (see `servePage`).
 */
export async function start(
  def: AppDef,
  home: string,
  opts: { as?: string; port?: number; pagePort?: number; clock?: Clock; log?: Log; say?: (line: string) => void } = {},
): Promise<Running> {
  const p = paths(home, def.name);
  const token = ownerToken(home, def.name);
  if (token === null || !existsSync(p.home)) throw new Error(`${def.name} is not set up here. Run \`${def.name} setup\`.`);
  try {
    acquireLock(p.lock, { check: CORE_LOCK });
  } catch (e) {
    if (e instanceof LockHeldError) throw new Error(`${def.name} is already running here (process ${e.pid}).`);
    throw e;
  }
  const log = opts.log ?? jsonLogger(p.log);
  let core: Core | null = null;
  const fronts: Front[] = [];
  let ended: void | (() => void);
  const stop = () => {
    for (const f of fronts) f.stop();
    ended?.();
    core?.stop();
    releaseLock(p.lock);
  };
  try {
    core = new Core(def, home, log, opts.clock);
    ended = await def.started?.(core, opts.say ?? (() => {}));
    // Ports given here win over the environment and config.toml: a test asks for 0, any free one.
    const found = ports(def.name, core.config, { port: def.port, pagePort: def.pagePort, env: def.env });
    const want = { core: opts.port ?? found.core, page: opts.pagePort ?? (opts.port === 0 ? 0 : found.page) };
    const coreFront = listenOn(want.core, (port) => serveCore(core!, token, port, log));
    fronts.push(coreFront);
    let pagePort: number | null = null;
    if (hasPage(def)) {
      const page = def.web === undefined ? { get: () => null } : await buildPage(def.web);
      const pageFront = listenOn(want.page, (port) => servePage(core!, page, port, { origins: origins(core!.config), as: opts.as, log }));
      fronts.push(pageFront);
      pagePort = pageFront.port;
    }
    return { core, port: coreFront.port, pagePort, stop };
  } catch (e) {
    log("core could not start", { error: e });
    stop();
    throw e;
  }
}

/** Listens, saying which port was taken when one was. */
function listenOn(port: number, listen: (port: number) => Front): Front {
  try {
    return listen(port);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "EADDRINUSE") throw new Error(`Port ${port} is taken by another program.`);
    throw e;
  }
}

/**
 * `<name> serve`: starts the app, says each problem in one line on `err`, prints both addresses and waits for
 * SIGINT, SIGTERM or `signal`; then stops and returns 0. Returns 1 when it cannot start: one sentence, no trace.
 */
export async function runServe(def: AppDef, home: string, io: Io, opts: { as?: string; signal?: AbortSignal } = {}): Promise<number> {
  const problem = loadConfig(home).problem;
  if (problem !== null) io.err(problem);
  let running: Running;
  try {
    running = await start(def, home, { as: opts.as, say: io.out });
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
  const stopped = Promise.withResolvers<void>();
  const stop = () => stopped.resolve();
  try {
    io.out(`Core: http://127.0.0.1:${running.port}`);
    if (running.pagePort !== null) io.out(`Page: http://127.0.0.1:${running.pagePort}`);
    if (opts.as !== undefined) io.out(`Everyone who opens the page is taken to be ${opts.as}. Never publish it like this.`);
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    if (opts.signal?.aborted) stop();
    else opts.signal?.addEventListener("abort", stop, { once: true });
    await stopped.promise;
    return 0;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    opts.signal?.removeEventListener("abort", stop);
    running.stop();
  }
}
