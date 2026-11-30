import { envName, homeDir, loadConfig, ownerToken, ports } from "./home.ts";

/**
 * An error the command line prints as one sentence on stderr before exiting with `exit` (1; 2 for a command
 * used wrongly). `code` is the core's error code when the core refused the call, else the command line's own.
 */
export class CliError extends Error {
  constructor(
    message: string,
    public code = "cli",
    public exit = 1,
  ) {
    super(message);
    this.name = "CliError";
  }
}

/** A command used wrongly: exit 2. */
export const usageError = (message: string) => new CliError(message, "usage", 2);

/** How long one call waits for the core's answer. */
const CALL_TIMEOUT_MS = 60_000;

/** Which core to talk to, and as whom: left out, the one of the app's home, with the owner's token. */
export type Target = { home?: string; port?: number; token?: string };

type App = { name: string; port: number; pagePort?: number; env?: { port?: string; pagePort?: string } };
type Reply = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } };

/** The core's port and the token to call it with. */
export function where(app: App, target: Target = {}): { port: number; token: string } {
  const home = target.home ?? homeDir(app.name);
  const token = target.token ?? ownerToken(home, app.name);
  if (!token) throw new CliError(`${app.name} is not set up here. Run \`${app.name} setup\`.`, "not_set_up");
  return { port: target.port ?? ports(app.name, loadConfig(home).values, app).core, token };
}

/**
 * Calls `method` on the app's core over `POST /rpc` on this machine. A refusal from the core is a `CliError`
 * with its sentence and code; a core that is not there is "not_running". The token is never put in an error.
 */
export async function call<T>(app: App, method: string, params: object = {}, target: Target = {}): Promise<T> {
  const { port, token } = where(app, target);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ method, params }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (e) {
    if ((e as Error)?.name === "TimeoutError") throw new CliError(`The core did not answer within ${CALL_TIMEOUT_MS / 1000} seconds.`, "timeout");
    throw new CliError(`${app.name} is not running. Start it with \`${app.name} serve\`.`, "not_running");
  }
  if (res.status === 401) throw new CliError(`Whatever answers on port ${port} did not accept the token. Is it another app's core?`, "token");
  let reply: Reply;
  try {
    reply = (await res.json()) as Reply;
  } catch {
    throw new CliError(`Whatever answers on port ${port} is not ${app.name}'s core (HTTP ${res.status}).`, "not_core");
  }
  if (!reply.ok) throw new CliError(reply.error.message, reply.error.code);
  return reply.result as T;
}

/** The name of the variable `<name> mcp` reads its access token from. */
export const mcpTokenName = (name: string): string => `${envName(name)}_MCP_TOKEN`;
