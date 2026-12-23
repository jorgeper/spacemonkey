/**
 * An error meant for the caller: its code and its sentence go back in the reply. The kit's own codes are
 * "forbidden", "not_found", "invalid", "taken", "signed_out" and "internal"; an app adds what it needs.
 */
export class RpcError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

/**
 * A refusal meant for the person at the command line: what cannot be done here and what to do about it, with
 * no trace. The command line prints its message on stderr and exits with `exit` (1; 2 for a command used
 * wrongly). `code` is the core's error code when the core refused the call, else the kit's own ("not_running",
 * "not_set_up", "no_port", "config"). Calling a core and starting one refuse with it too.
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
