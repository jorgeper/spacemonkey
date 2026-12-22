import { call as hostCall, CallError } from "../../../src/web/client.ts";
export { CallError, hostCall };
export type Peer = { computer: string; address: string };
export let computer: Peer | undefined;

// A browser remembers a destination, never a credential. Keep it fixed for the life of this page.
const key = "base.this-computer";
const storageError = () => new CallError("storage", "Allow this browser to save site data, then try again.");
function saved() {
  try { return localStorage.getItem(key); }
  catch { throw storageError(); }
}

export function selectComputer(station: string, addressHint?: string) {
  const value = saved();
  if (!addressHint && value === `host:${station}`) return true;
  if (!value) return false;
  const [id, address] = value.split("@");
  if (!id || !address) return false;
  if (addressHint && address !== addressHint) return false;
  computer = { computer: id, address };
  return true;
}

export function remember(target: string | Peer) {
  try {
    localStorage.setItem(key, typeof target === "string" ? `host:${target}` : `${target.computer}@${target.address}`);
  } catch {
    throw storageError();
  }
  if (typeof target !== "string") computer = target;
}

export function forget() {
  localStorage.removeItem(key);
  location.reload();
}

export function call<T = unknown>(method: string, params: object = {}) {
  return computer ? hostCall<T>("computer.call", { ...computer, method, params }) : hostCall<T>(method, params);
}
