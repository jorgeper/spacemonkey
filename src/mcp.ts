import { createInterface } from "node:readline";
import { agentMethods, inputSchema, type Table, toolName } from "./methods.ts";

/** One MCP tool: a method agents may call, under a name MCP allows (`album.create` is `album_create`, unless the method names its `tool`). */
export type Tool = { name: string; method: string; description: string; inputSchema: object; changes: boolean };

/** The tools of a table: one for each method whose `who` has "agent", and no other. */
export const toolsOf = (table: Table): Tool[] =>
  agentMethods(table).map(([name, m]) => ({ name: toolName(name, m), method: name, description: m.about, inputSchema: inputSchema(m), changes: m.changes === true }));

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type Request = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
type Answer = { result: unknown } | { error: { code: number; message: string } };

/** Makes one call for a tool; a refusal comes back as its sentence. */
export type ToolCall = (method: string, params: object) => Promise<{ ok: true; result: unknown } | { ok: false; message: string }>;

export type Server = { name: string; version?: string; instructions?: string; tools: Tool[]; call: ToolCall };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The answer to one request, or null for a notification (which gets none). */
export async function answer(req: Request, server: Server): Promise<Answer | null> {
  if (typeof req.method !== "string") return { error: { code: -32600, message: "Not a request." } };
  if (req.id === undefined) return null;
  switch (req.method) {
    case "initialize": {
      const asked = isObject(req.params) ? req.params.protocolVersion : undefined;
      return {
        result: {
          protocolVersion: typeof asked === "string" && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: server.name, version: server.version ?? "0" },
          ...(server.instructions === undefined ? {} : { instructions: server.instructions }),
        },
      };
    }
    case "ping":
      return { result: {} };
    case "tools/list":
      return {
        result: {
          tools: server.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: !t.changes } })),
        },
      };
    case "tools/call": {
      const p = isObject(req.params) ? req.params : {};
      const t = server.tools.find((x) => x.name === p.name);
      if (t === undefined) return { error: { code: -32602, message: "There is no such tool." } };
      const out = await server.call(t.method, isObject(p.arguments) ? p.arguments : {});
      const text = out.ok ? (typeof out.result === "string" ? out.result : JSON.stringify(out.result, null, 2)) : out.message;
      return { result: { content: [{ type: "text", text }], isError: !out.ok } };
    }
    default:
      return { error: { code: -32601, message: "Method not found." } };
  }
}

/** One message as it arrived (text) to the message to send back, or null when there is none to send. */
export async function reply(body: string, server: Server): Promise<object | null> {
  let req: unknown;
  try {
    req = JSON.parse(body);
  } catch {
    return { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } };
  }
  if (!isObject(req)) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Not a request." } };
  const out = await answer(req, server);
  return out === null ? null : { jsonrpc: "2.0", id: req.id ?? null, ...out };
}

/** Serves requests from `input`, a line each, writing each answer with `write`, until the input ends. */
export async function serveStdio(input: NodeJS.ReadableStream, write: (message: object) => void, server: Server): Promise<void> {
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (line.trim() === "") continue;
    const out = await reply(line, server);
    if (out !== null) write(out);
  }
}
