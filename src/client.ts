import type { AppDef } from "./core.ts";
import { CliError } from "./errors.ts";
import { envName, homeDir, type Named, ownerToken, paths, ports, readEnv, requireConfig, titleOf } from "./home.ts";

/** How long one call waits for the core's answer. */
const CALL_TIMEOUT_MS = 60_000;

/**
 * Which core to talk to, and as whom: left out, the one of the app's home, with the owner's token. With
 * `page`, the app's page at `address` (`https://…`, or `http://localhost:…`), as the person its `identify`
 * knows by `bearer`, sent as `Authorization: Bearer`: for a command line signed in to someone else's app.
 */
export type Target = { home?: string; port?: number; token?: string; page?: { address: string; bearer: string } };

type App = Named & Pick<AppDef, "port" | "pagePort" | "env" | "configProblem">;
type Reply = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } };

/** What is said where the app has no home yet: by a call, and by a command that needs one. */
export const notSetUp = (app: Named) => new CliError(`${titleOf(app)} is not set up here. Run \`${app.name} install\`.`, "not_set_up");

const notRunning = (app: App) => new CliError(`${titleOf(app)} is not running. Start it with \`${app.name} start\`.`, "not_running");

/**
 * The core's port and the token to call it with. A port of 0 is one nobody named: a program that calls another
 * app gives 0 when it does not know that app's usual port, and is told "no_port" when the home names none either.
 */
export function where(app: App, target: Target = {}): { port: number; token: string } {
  const home = target.home ?? homeDir(app.name);
  const token = target.token ?? ownerToken(home, app.name);
  if (!token) throw notSetUp(app);
  const port = target.port ?? ports(app.name, requireConfig(home, app), app).core;
  if (port === 0) throw new CliError(`No port is known for ${titleOf(app)}: its config.toml names none. Put the port it runs on there, as \`port\` under \`[core]\`.`, "no_port");
  return { port, token };
}

async function postCore(app: App, path: "/rpc" | "/mcp", body: string, target: Target): Promise<unknown> {
  const { port, token } = where(app, target);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (e) {
    if ((e as Error)?.name === "TimeoutError") throw timedOut();
    throw notRunning(app);
  }
  if (res.status === 401) throw new CliError(`Whatever answers on port ${port} did not accept the token. Is it another app's core?`, "token");
  if (path === "/mcp" && res.status === 202) return null;
  try {
    return await res.json();
  } catch {
    throw new CliError(`Whatever answers on port ${port} is not ${titleOf(app)}'s core (HTTP ${res.status}).`, "not_core");
  }
}

/** Forward a stdio message to the core so that discovery and resource reads check the token too. */
export const mcpMessage = (app: App, body: string, target: Target) =>
  postCore(app, "/mcp", body, target) as Promise<object | null>;

/**
 * Calls `method` on the app's core over `POST /rpc` on this machine. A refusal from the core is a `CliError`
 * with its sentence and code. Where there is no core to ask, the code says why: "not_set_up" (the app has no home
 * here), "no_port" (nothing names its port) or "not_running". The token is never put in an error.
 */
export async function call<T>(app: App, method: string, params: object = {}, target: Target = {}): Promise<T> {
  if (target.page !== undefined) return pageCall<T>(app, target.page, method, params);
  const reply = await postCore(app, "/rpc", JSON.stringify({ method, params }), target) as Reply;
  if (!reply.ok) throw new CliError(reply.error.message, reply.error.code);
  return reply.result as T;
}

const timedOut = () => new CliError(`The core did not answer within ${CALL_TIMEOUT_MS / 1000} seconds.`, "timeout");
const unreachable = (app: App, address: string) => new CliError(`${titleOf(app)} at ${address} cannot be reached.`, "unreachable");
const signedOut = (app: App, address: string) => new CliError(`You are signed out of ${titleOf(app)} at ${address}.`, "signed_out");
const isReply = (v: unknown): v is Reply => typeof v === "object" && v !== null && typeof (v as { ok?: unknown }).ok === "boolean";

/** What an answer from a page that is not a reply means, by its status. */
function pageRefusal(app: App, address: string, status: number): CliError {
  if (status === 401) return signedOut(app, address);
  // A proxy in front answers these when the core behind it is not there.
  if (status === 502 || status === 503 || status === 504) return unreachable(app, address);
  if (status === 404 || status === 421) return new CliError(`${titleOf(app)} does not answer under ${address}. Check the address.`, "wrong_address");
  if (status === 403) return new CliError(`${titleOf(app)} at ${address} refused the request.`, "refused");
  return new CliError(`Whatever answers at ${address} is not ${titleOf(app)} (HTTP ${status}).`, "not_app");
}

/**
 * Posts JSON to `path` of the page at `address`, with `bearer` when given, and gives the result. A refusal
 * in a reply (whatever its HTTP status) is a `CliError` with its sentence and code; a 401 that is not one is
 * "signed_out". Neither the bearer nor the body is ever put in an error.
 */
export async function pagePost<T>(app: App, address: string, path: string, body: object, bearer?: string): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json", "user-agent": `${app.name} command line` };
  if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
  let res: Response;
  try {
    res = await fetch(`${address}${path}`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  } catch (e) {
    throw (e as Error)?.name === "TimeoutError" ? timedOut() : unreachable(app, address);
  }
  let reply: unknown;
  try {
    reply = await res.json();
  } catch {
    reply = null;
  }
  if (!isReply(reply)) throw pageRefusal(app, address, res.status);
  if (!reply.ok) throw new CliError(reply.error.message, reply.error.code);
  return reply.result as T;
}

const pageCall = <T>(app: App, page: { address: string; bearer: string }, method: string, params: object) =>
  pagePost<T>(app, page.address, "/rpc", { method, params }, page.bearer);

/** A WebSocket to `url` with `bearer`, given once it is open; refused with `failed()` when it cannot be opened. */
function socket(url: string, bearer: string, failed: () => Promise<CliError>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    // Bun's WebSocket takes headers; the DOM's type does not say so.
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${bearer}` } } as unknown as string[]);
    const fail = () => {
      ws.onopen = ws.onerror = ws.onclose = null;
      void failed().then(reject);
    };
    ws.onopen = () => {
      ws.onopen = ws.onerror = ws.onclose = null;
      resolve(ws);
    };
    ws.onerror = fail;
    ws.onclose = fail;
  });
}

/**
 * Opens the events socket (`GET /events`) and gives it once it is open: each message is one event as JSON.
 * On the core's port with the owner's token, where a core that is not there is "not_running"; with `page`,
 * at that address (`wss:` for `https:`) with its bearer, where one that cannot be opened is followed by a call
 * of `me`, to tell "signed_out" (or the app's own refusal) from "unreachable".
 */
export function events(app: App, target: Target = {}): Promise<WebSocket> {
  const page = target.page;
  if (page !== undefined) {
    return socket(`${page.address.replace(/^http/, "ws")}/events`, page.bearer, async () => {
      // The socket does not say why: a call does (signed out, refused, not there).
      try {
        await pageCall(app, page, "me", {});
        return new CliError(`${titleOf(app)} at ${page.address} would not let this listen.`, "refused");
      } catch (e) {
        return e instanceof CliError ? e : unreachable(app, page.address);
      }
    });
  }
  const { port, token } = where(app, target);
  return socket(`ws://127.0.0.1:${port}/events`, token, async () => notRunning(app));
}

/**
 * The access token `<name> mcp` calls the core with: the variable `<NAME>_MCP_TOKEN` when it is set, else the
 * same name in the `.env` in the app's home, so that an agent's own configuration need not hold a token. With
 * one in neither place it refuses, naming both.
 */
export function mcpToken(home: string, name: string): string {
  const variable = `${envName(name)}_MCP_TOKEN`;
  const token = process.env[variable] || readEnv(home)[variable];
  if (!token) throw new CliError(`Give the access token in ${variable}: in the environment, or in ${paths(home, name).env}. Make one with \`${name} token create <name>\`.`, "token");
  return token;
}
