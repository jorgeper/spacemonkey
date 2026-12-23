import { existsSync, rmSync } from "node:fs";
import { stopAsked } from "./background.ts";
import { beside } from "./network.ts";
import type { Sys } from "./system.ts";
import type { Clock } from "./clock.ts";
import { type AppDef, Core, type Ended, type Identify } from "./core.ts";
import { tailscaleIdentity } from "./identity.ts";
import { linkSignIn, type SignIn } from "./signin.ts";
import { type Front, pageRoute, serveCore, servePage, withHeaders } from "./fronts.ts";
import { asInstaller, ensureInstaller, origins, ownerToken, paths, ports, requireConfig, titleOf } from "./home.ts";
import { acquireLock, CORE_LOCK, LockHeldError, releaseLock } from "./lock.ts";
import { jsonLogger, type Log } from "./log.ts";
import { buildPage } from "./page.ts";

/** Where a command writes, and (when it can be read) the text on its standard input. */
export type Io = { out: (s: string) => void; err: (s: string) => void; input?: () => Promise<string> };

/**
 * What a running app is reached at; `stop` ends it. When what the app's `started` gave back takes time to
 * close, `stop` answers with a promise that is kept once all of it is closed and the home is free again.
 */
export type Running = { core: Core; port: number; pagePort: number; stop(): void | Promise<void> };

/**
 * Ends what an app's `started` gave back, then does `after`: at once when the app closes at once, and when its
 * closing is done when that takes time. `after` is done even when the closing fails.
 */
function endThen(ended: void | Ended, after: () => void): void | Promise<void> {
  let closing: void | Promise<void>;
  try {
    closing = ended?.();
  } catch (e) {
    after();
    throw e;
  }
  if (closing instanceof Promise) return closing.finally(after);
  after();
}

/**
 * How people come in when the app does not say itself: on a tailnet, as Tailscale names them; otherwise by
 * the kit's sign-in link. With `as` everyone is that person already, and nobody signs in. Either way the
 * person who installed the app is one person: by the link, or under a login that is theirs, they have the
 * installer's id, so what they made is theirs on every network setting.
 */
function people(core: Core, home: string, pagePort: number, as: string | undefined): { identify?: Identify; signIn?: SignIn } {
  if (core.def.identify !== undefined || as !== undefined) return {};
  const who = core.installer;
  if (core.network.mode === "tailscale") {
    const named = tailscaleIdentity();
    return { identify: async (req) => {
      const person = await named(req);
      return person === null ? null : { ...person, id: asInstaller(who, person.id) };
    } };
  }
  const signIn = linkSignIn(core.def, home, core.network, pagePort, who.id);
  return { identify: signIn.identify, signIn };
}

/** An app with no ports: its core, and what its page port would answer to a request. */
export type Opened = {
  core: Core;
  fetch(req: Request, srv?: { timeout(req: Request, seconds: number): void; requestIP?(req: Request): { address: string } | null }): Promise<Response>;
  stop(): void | Promise<void>;
};

/**
 * Opens an app in `home` without listening anywhere, for the app's own tests: the store is opened, `started`
 * is run and the page is built, and `fetch` answers as the page port would. `home` need not be set up, and
 * no lock is taken. A request for a WebSocket is refused, there being no connection to turn into one.
 */
export async function open(def: AppDef, home: string, opts: { as?: string; clock?: Clock; log?: Log } = {}): Promise<Opened> {
  // Nothing listens, so on this computer alone the app has no address; a name on a network is still its address.
  const core = new Core(def, home, opts.log, opts.clock, null, null);
  let ended: void | Ended;
  try {
    ended = await def.started?.(core, () => {});
    const page = def.web === undefined ? { get: () => null } : await buildPage(def.web);
    const who = people(core, home, def.pagePort ?? 0, opts.as);
    const route = pageRoute(core, page, { origins: origins(core.config), as: opts.as, ...who });
    return {
      core,
      fetch: async (req, srv) => withHeaders(core, (await route(req, srv)) ?? new Response(null, { status: 400 })),
      stop() {
        who.signIn?.close();
        return endThen(ended, () => core.stop());
      },
    };
  } catch (e) {
    core.stop();
    throw e;
  }
}

/**
 * Starts an app in `home`: takes the home's lock, opens the store, builds the page and listens on both
 * ports. Throws an `Error` whose message is for the person, with nothing to trace, when it cannot: the home
 * is not set up, its `config.toml` cannot be read or the app says it is wrong, another core holds the lock, a
 * port is taken. `as` is passed to the page port (see `servePage`).
 */
export async function start(
  def: AppDef,
  home: string,
  opts: { as?: string; port?: number; pagePort?: number; clock?: Clock; log?: Log; say?: (line: string) => void } = {},
): Promise<Running> {
  const p = paths(home, def.name);
  const token = ownerToken(home, def.name);
  if (token === null || !existsSync(p.home)) throw new Error(`${titleOf(def)} is not set up here. Run \`${def.name} setup\`.`);
  // Settings that cannot be read are not taken for none: refused before the home's lock is taken.
  const config = requireConfig(home, def);
  try {
    acquireLock(p.lock, { check: CORE_LOCK });
  } catch (e) {
    if (e instanceof LockHeldError) throw new Error(`${titleOf(def)} is already running here (process ${e.pid}).`);
    throw e;
  }
  const log = opts.log ?? jsonLogger(p.log);
  let core: Core | null = null;
  const fronts: Front[] = [];
  let ended: void | Ended;
  let signIn: SignIn | undefined;
  // The ports close first, so nothing new comes in while the app closes what it holds. The store and the
  // home's lock are let go last: until then the home is still this core's.
  const stop = () => {
    for (const f of fronts) f.stop();
    signIn?.close();
    return endThen(ended, () => {
      core?.stop();
      releaseLock(p.lock);
    });
  };
  try {
    // Who installed the app is settled before anything is filed under a name. A config.toml that cannot be
    // written leaves it as it would have been written, and the app starts all the same.
    try {
      ensureInstaller(home);
    } catch (e) {
      log("the installer could not be written to config.toml", { error: e });
    }
    // Ports given here win over the environment and config.toml: a test asks for 0, any free one.
    const found = ports(def.name, config, { port: def.port, pagePort: def.pagePort, env: def.env });
    const want = { core: opts.port ?? found.core, page: opts.pagePort ?? (opts.port === 0 ? 0 : found.page) };
    // The core is told both ports from the start, so its addresses are the same whenever they are read:
    // all but the core's when any free port is asked for (a test's 0), which is none until it listens.
    core = new Core(def, home, log, opts.clock, want.page, want.core);
    ended = await def.started?.(core, opts.say ?? (() => {}));
    const coreFront = listenOn(want.core, (port) => serveCore(core!, token, port, log));
    fronts.push(coreFront);
    // The port that was taken: what was asked for, unless that was any free one.
    core.listensOn(coreFront.port);
    // Every app has a page port: its own page, or at least Administration.
    const page = def.web === undefined ? { get: () => null } : await buildPage(def.web);
    const who = people(core, home, want.page, opts.as);
    signIn = who.signIn;
    const pageFront = listenOn(want.page, (port) => servePage(core!, page, port, { origins: origins(core!.config), as: opts.as, log, ...who }));
    fronts.push(pageFront);
    return { core, port: coreFront.port, pagePort: pageFront.port, stop };
  } catch (e) {
    log("core could not start", { error: e });
    await stop();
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
 * `<name> serve`: starts the app, prints both addresses and waits for
 * SIGINT, SIGTERM or `signal`; then stops, waits for the app to close what it holds, and returns 0. Returns 1
 * when it cannot start: one sentence, no trace.
 */
export async function runServe(def: AppDef, home: string, io: Io, opts: { as?: string; signal?: AbortSignal; sys?: Sys } = {}): Promise<number> {
  let running: Running;
  try {
    running = await start(def, home, { as: opts.as, say: io.out });
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
  const stopped = Promise.withResolvers<void>();
  const stop = () => stopped.resolve();
  // `stop` asks through a file where no signal can be sent and caught. One left from before is for no one.
  rmSync(paths(home, def.name).stop, { force: true });
  const watch = setInterval(() => stopAsked(home, def.name) && stop(), 300);
  // What the app's network needs running beside the core: its own tailnet node, or its tunnel.
  const endBeside = opts.sys === undefined ? () => {} : await beside(def, home, running.core.network.mode, opts.sys, io.err);
  try {
    io.out(`Core: http://127.0.0.1:${running.port}`);
    io.out(`Page: http://127.0.0.1:${running.pagePort}`);
    if (opts.as !== undefined) io.out(`Everyone who opens the page is taken to be ${opts.as}. Never publish it like this.`);
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    if (opts.signal?.aborted) stop();
    else opts.signal?.addEventListener("abort", stop, { once: true });
    await stopped.promise;
    return 0;
  } finally {
    clearInterval(watch);
    endBeside();
    // The signals are let go before the wait: asked a second time, the program ends at once, which is the
    // person's way out of a close that hangs.
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    opts.signal?.removeEventListener("abort", stop);
    await running.stop();
  }
}
