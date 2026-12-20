import { createInterface } from "node:readline";
import { agentMethods, inputSchema, type Method, type Table, toolName } from "./methods.ts";

/** A method under a name MCP allows (`album.create` is `album_create`, unless the method names its `tool`). */
export type Tool = {
  name: string;
  method: string;
  description: string;
  inputSchema: object;
  changes: boolean;
  ui?: Method["ui"];
};

export const toolOf = ([method, m]: [string, Method]): Tool => ({
  name: toolName(method, m), method, description: m.about, inputSchema: inputSchema(m), changes: m.changes === true, ui: m.ui,
});

/** The tools of a table: one for each method whose `who` has "agent", and no other. */
export const toolsOf = (table: Table): Tool[] => agentMethods(table).map(toolOf);

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const UI = "io.modelcontextprotocol/ui";
const HTML = "text/html;profile=mcp-app";

type Request = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
type Answer = { result: unknown } | { error: { code: number; message: string } };

/** Makes one call for a tool; a refusal comes back as its sentence. */
export type ToolCall = (method: string, params: object) => Promise<{ ok: true; result: unknown } | { ok: false; message: string }>;

export type Server = { name: string; version?: string; instructions?: string; tools: Tool[]; call: ToolCall };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function supportsUi(capabilities: unknown): boolean {
  if (!isObject(capabilities) || !isObject(capabilities.extensions)) return false;
  const ui = capabilities.extensions[UI];
  return isObject(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(HTML);
}

/** The answer to one request, or null for a notification (which gets none). */
export async function answer(req: Request, server: Server): Promise<Answer | null> {
  if (typeof req.method !== "string") return { error: { code: -32600, message: "Not a request." } };
  if (req.id === undefined) return null;
  const p = isObject(req.params) ? req.params : {};
  switch (req.method) {
    case "initialize": {
      const asked = p.protocolVersion;
      // HTTP requests have no shared session. Never remember one host's capabilities for another.
      const ui = supportsUi(p.capabilities) && server.tools.some((t) => t.ui);
      return {
        result: {
          protocolVersion: typeof asked === "string" && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: {}, ...(ui ? { resources: {}, extensions: { [UI]: { mimeTypes: [HTML] } } } : {}) },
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
          tools: server.tools.map(({ name, description, inputSchema, changes, ui }) => ({
            name, description, inputSchema, annotations: { readOnlyHint: !changes },
            ...(ui && { _meta: { ui: { resourceUri: ui.resourceUri, ...(ui.visibility && { visibility: ui.visibility }) } } }),
          })),
        },
      };
    case "resources/list": {
      const resources = new Map<string, object>();
      for (const { name, description, ui } of server.tools) {
        if (ui && !resources.has(ui.resourceUri))
          resources.set(ui.resourceUri, { uri: ui.resourceUri, name, description, mimeType: HTML });
      }
      return { result: { resources: [...resources.values()] } };
    }
    case "resources/read": {
      if (typeof p.uri !== "string") return { error: { code: -32602, message: "A resource URI is required." } };
      const ui = server.tools.find((t) => t.ui?.resourceUri === p.uri)?.ui;
      if (!ui) return { error: { code: -32002, message: "There is no such resource." } };
      try {
        const text = await ui.html();
        return { result: { contents: [{ uri: ui.resourceUri, mimeType: HTML, text }] } };
      } catch {
        return { error: { code: -32603, message: "The view could not be read." } };
      }
    }
    case "tools/call": {
      const t = server.tools.find((x) => x.name === p.name);
      if (t === undefined) return { error: { code: -32602, message: "There is no such tool." } };
      const out = await server.call(t.method, isObject(p.arguments) ? p.arguments : {});
      const value = out.ok ? (t.ui ? out.result ?? null : out.result) : out.message;
      const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
      const result = { content: [{ type: "text", text }], isError: !out.ok };
      if (!t.ui || !out.ok) return { result };
      return { result: { ...result, structuredContent: isObject(value) ? value : { value } } };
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
export async function serveStdio(
  input: NodeJS.ReadableStream,
  write: (message: object) => void,
  server: Server | { forward(body: string): Promise<object | null> },
): Promise<void> {
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (line.trim() === "") continue;
    const out = await ("forward" in server ? server.forward(line) : reply(line, server));
    if (out !== null) write(out);
  }
}
