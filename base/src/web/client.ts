import { call as rpc } from "../../../src/web/client.ts";
export { CallError } from "../../../src/web/client.ts";

export const computer = new URL(location.href).searchParams.get("computer");

export function call<T = unknown>(method: string, params: object = {}) {
  return computer ? rpc<T>("computer.call", { computer, method, params }) : rpc<T>(method, params);
}
