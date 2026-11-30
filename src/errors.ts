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
