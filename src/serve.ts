import { existsSync } from "node:fs";
import { type AppDef, Core } from "./core.ts";
import { type Front, serveCore, servePage } from "./fronts.ts";
import { loadConfig, origins, ownerToken, paths, ports } from "./home.ts";
import { acquireLock, CORE_LOCK, LockHeldError, releaseLock } from "./lock.ts";
import { jsonLogger } from "./log.ts";
import { buildPage } from "./page.ts";

export type Io = { out: (s: string) => void; err: (s: string) => void };

/** What a running app is reached at; `stop` ends it. */
export type Running = { core: Core; port: number; pagePort: number | null; stop(): void };

/**
 * Starts an app in `home`: takes the home's lock, opens the store, builds the page and listens on both
 * ports. Throws a plain `Error` whose message is one sentence when it cannot: the home is not set up,
 * another core holds the lock, a port is taken. `as` is passed to the page port (see `servePage`).
 */
export async function start(def: AppDef, home: string, opts: { as?: string; port?: number; pagePort?: number } = {}): Promise<Running> {
  const p = paths(home, def.name);
  const token = ownerToken(home, def.name);
  if (token === null || !existsSync(p.home)) throw new Error(`${def.name} is not set up here. Run \`${def.name} setup\`.`);
  try {
    acquireLock(p.lock, { check: CORE_LOCK });
  } catch (e) {
    if (e instanceof LockHeldError) throw new Error(`${def.name} is already running here (process ${e.pid}).`);
    throw e;
  }
  const log = jsonLogger(p.log);
  let core: Core | null = null;
  const fronts: Front[] = [];
  const stop = () => {
    for (const f of fronts) f.stop();
    core?.stop();
    releaseLock(p.lock);
  };
  try {
    core = new Core(def, home, log);
    const want = ports(def.name, core.config, { port: opts.port ?? def.port, pagePort: opts.pagePort ?? def.pagePort });
    const coreFront = listenOn(want.core, (port) => serveCore(core!, token, port, log));
    fronts.push(coreFront);
    let pagePort: number | null = null;
    if (def.web !== undefined || def.identify !== undefined || def.routes !== undefined) {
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
    running = await start(def, home, { as: opts.as });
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
