import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { def } from "../base/src/app.ts";
import { launchPreview } from "../base/src/preview.ts";
import { Installation } from "../base/src/registry.ts";

test("the Windows feedback preview manages only a disposable, generated app", async () => {
  const preview = await launchPreview(def);
  const { origin, hash } = new URL(preview.url);
  const signin = (from: string) => fetch(`${origin}/signin`, {
    method: "POST", headers: { origin: from, authorization: `Bearer ${hash.slice(1)}` },
  });
  let cookie = "";
  const rpc = (url: string, method: string, params: object = {}) => fetch(`${url}/rpc`, {
    method: "POST", headers: { origin: url, "content-type": "application/json", cookie: url === origin ? cookie : "" },
    body: JSON.stringify({ method, params }),
  }).then((r) => r.json() as Promise<{ ok: boolean; result?: unknown; error?: { code: string } }>);
  const command = async (action: string, params: object = {}) => {
    const reply = await rpc(origin, `app.${action}`, { id: "notes", ...params });
    expect(reply.ok).toBe(true);
    return Installation.parse(reply.result);
  };
  let home: string;
  try {
    expect((await fetch(origin)).status).toBe(200);
    expect((await rpc(origin, "app.list")).error?.code).toBe("signed_out");
    expect((await signin("https://example.net")).status).toBe(403);
    const login = await signin(origin);
    expect(login.status).toBe(204);
    cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    expect((await signin(origin)).status).toBe(403);
    for (const method of ["source.inspect", "app.install.trial", "token.create"]) {
      expect((await rpc(origin, method)).error?.code).toBe("forbidden");
    }
    const app = await command("health");
    home = app.home!;
    expect(app.runtime?.health).toBe("healthy");
    expect((await rpc(origin, "app.diagnostics")).result).toEqual([]);
    const page = `http://127.0.0.1:${app.pagePort}`;
    expect((await rpc(page, "note.add", { text: "Before" })).ok).toBe(true);
    const saved = await command("backup");
    const backup = saved.backups![0]!.id;
    expect((await rpc(page, "note.add", { text: "After" })).ok).toBe(true);
    expect((await command("restart")).pagePort).toBe(app.pagePort);
    expect((await rpc(page, "note.list")).result).toHaveLength(2);
    expect((await rpc(origin, "app.restore", { id: "notes", backup })).error?.code).toBe("invalid");
    const restored = await command("restore", { backup, confirm: true });
    expect((await rpc(page, "note.list")).result).toMatchObject([{ text: "Before" }]);
    expect(restored.backups).toHaveLength(2);
    await command("restore", { backup: restored.backups![0]!.id, confirm: true });
    expect((await rpc(page, "note.list")).result).toHaveLength(2);
    expect((await command("stop")).runtime?.state).toBe("stopped");
    expect((await command("stop")).runtime?.state).toBe("stopped");
    const busy = Bun.listen({ hostname: "127.0.0.1", port: app.pagePort!, socket: { data() {} } });
    try {
      expect((await rpc(origin, "app.start", { id: "notes" })).error?.code).toBe("start_failed");
      expect((await command("status")).runtime?.state).toBe("stopped");
    } finally {
      busy.stop(true);
    }
    expect((await command("start")).runtime?.health).toBe("healthy");
    expect((await rpc(page, "note.list")).result).toHaveLength(2);
  } finally {
    await preview.close();
  }
  expect(existsSync(home)).toBe(false);
}, 30_000);
