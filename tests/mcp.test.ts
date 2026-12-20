import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { start } from "../src/serve.ts";
import { checkTable, method } from "../src/methods.ts";
import { answer, toolsOf } from "../src/mcp.ts";
import { albums, albumsHome } from "./helpers.ts";

const mimeType = "text/html;profile=mcp-app";
const extensions = { "io.modelcontextprotocol/ui": { mimeTypes: [mimeType] } };
const resourceUri = "ui://albums/details-v1";

test("HTTP negotiates views without keeping host state, and reads only the caller's resources", async () => {
  let reads = 0;
  const ui = { resourceUri, html: async () => { reads++; return "<h1>Albums</h1>"; } };
  const methods = {
    ...albums.methods,
    "album.list": { ...albums.methods["album.list"]!, ui },
    "album.create": method({ ...albums.methods["album.create"]!, ui: { ...ui, visibility: ["app"] } }),
    "album.delete": { ...albums.methods["album.delete"]!, ui: { ...ui, resourceUri: "ui://albums/private" } },
  };
  const { home } = albumsHome();
  const app = await start({ ...albums, web: undefined, methods }, home);
  try {
    const { token } = app.core.callNow({ kind: "owner" }, "token.create", { name: "helper" }) as { token: string };
    const mcp = async (method: string, params = {}) => (await fetch(`http://127.0.0.1:${app.port}/mcp`, {
      method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })).json() as Promise<any>;
    const init = (capabilities: object) => mcp("initialize", { capabilities }).then((out) => out.result.capabilities);
    expect(await init({ extensions })).toEqual({ tools: {}, resources: {}, extensions });
    expect(await init({})).toEqual({ tools: {} });
    expect(await init({ extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html"] } } })).toEqual({ tools: {} });
    const { tools } = (await mcp("tools/list")).result;
    const meta = (name: string) => tools.find((t: { name: string }) => t.name === name)._meta;
    expect(meta("album_create")).toEqual({ ui: { resourceUri, visibility: ["app"] } });
    expect(meta("album_list")).toEqual({ ui: { resourceUri } });
    expect(meta("status")).toBeUndefined();
    expect((await mcp("resources/list")).result.resources).toEqual([
      { uri: resourceUri, name: "album_list", description: "The albums.", mimeType },
    ]);
    expect((await mcp("resources/read", { uri: "ui://albums/private" })).error.code).toBe(-32002);
    expect(reads).toBe(0);
    expect((await mcp("resources/read", { uri: resourceUri })).result.contents).toEqual([
      { uri: resourceUri, mimeType, text: "<h1>Albums</h1>" },
    ]);
    expect(reads).toBe(1);
    const create = { name: "album_create", arguments: { title: "Hills" } };
    const row = { id: 1, title: "Hills", year: null };
    expect((await mcp("tools/call", create)).result).toEqual({
      content: [{ type: "text", text: JSON.stringify(row, null, 2) }], structuredContent: row, isError: false,
    });
    expect((await mcp("tools/call", { name: "album_list" })).result.structuredContent).toEqual({ value: [row] });
    const refused = (await mcp("tools/call", create)).result;
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toBeUndefined();
    expect((await mcp("tools/call", { name: "status" })).result.structuredContent).toBeUndefined();
  } finally {
    app.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test("an invalid or ambiguous resource is refused; a failed read reveals no loader error", async () => {
  const m = method({
    about: "A count.", who: ["agent"], run: () => 3,
    ui: { resourceUri, html: () => { throw Error("private details"); } },
  });
  expect(() => checkTable({ count: { ...m, ui: { resourceUri: "https://example.net", html: () => "" } } })).toThrow("ui://");
  expect(() => checkTable({ count: m, other: { ...m, ui: { resourceUri, html: () => "" } } })).toThrow("same resource URI");
  const server = { name: "albums", tools: toolsOf({ count: m }), call: async () => ({ ok: true as const, result: 3 }) };
  expect(await answer({ id: 1, method: "resources/read", params: { uri: resourceUri } }, server))
    .toEqual({ error: { code: -32603, message: "The view could not be read." } });
});
