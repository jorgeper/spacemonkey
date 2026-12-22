import { expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { def } from "../base/src/app.ts";
import { machine } from "../base/src/package.ts";
import * as source from "../base/src/source.ts";
import * as providers from "../base/src/providers.ts";
import { station } from "../base/src/station.ts";
import { ensureHome, ensureToken, RpcError } from "../src/index.ts";
import { AGENT, OWNER, tmpEmptyDir } from "./helpers.ts";

function prepare() {
  const home = tmpEmptyDir();
  ensureHome(home);
  ensureToken(home, def.name);
  return home;
}

const host = () => station({ ...def, port: 0 });

test("computer checks separate GitHub access from a usable development folder", async () => {
  const home = prepare();
  const profile = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const previous = process.env[profile];
  const root = join(home, "src");
  const page = await host().launch(home, "local");
  const github = spyOn(source, "github").mockResolvedValue("");
  const which = spyOn(Bun, "which").mockReturnValue(process.execPath);
  try {
    process.env[profile] = home;
    const core = page.server.core;
    const check = () => core.call(OWNER, "computer.status", { check: true });
    await core.call(OWNER, "computer.status", {});
    expect(github).not.toHaveBeenCalled();
    expect(await check()).toMatchObject({ install: machine ? "ready" : "unsupported", development: "choose-folder" });
    await core.call(OWNER, "computer.development", { root, confirm: true });
    github.mockRejectedValue(new RpcError("unavailable", "Offline"));
    expect(await check()).toMatchObject({ install: machine ? "check-github" : "unsupported", development: "ready" });
    rmSync(root, { recursive: true });
    expect(await check()).toMatchObject({ development: "check-folder" });
    which.mockReturnValue(null);
    expect(await check()).toMatchObject({ install: machine ? "missing-cli" : "unsupported", development: "missing-git" });
  } finally {
    which.mockRestore();
    github.mockRestore();
    if (previous === undefined) delete process.env[profile];
    else process.env[profile] = previous;
    await page.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("development setup generates a local project and only creates a private repository on separate approval", async () => {
  const home = prepare();
  const profile = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const previous = process.env[profile];
  const root = join(home, "src");
  const page = await host().launch(home, "local");
  const github = spyOn(source, "github").mockImplementation(async args => args[0] === "api" ? "example" : "");
  try {
    process.env[profile] = home;
    expect(homedir()).toBe(home);
    const core = page.server.core;
    const project = { root, name: "photos", confirm: true };
    await expect(core.call(OWNER, "project.create", project)).rejects.toMatchObject({ code: "changed" });
    await core.call(OWNER, "computer.development", { root, confirm: true });
    const path = await core.call(OWNER, "project.create", project);
    expect(path).toBe(join(root, "photos"));
    expect(await Bun.file(join(root, "photos", "package.json")).json()).toMatchObject({ name: "photos" });
    expect(github).not.toHaveBeenCalled();
    const request = { ...project, repository: "example/photos" };
    await expect(core.call(OWNER, "project.repository", { ...request, confirm: false })).rejects.toMatchObject({ code: "invalid" });
    expect(await core.call(OWNER, "project.repository", request)).toBe("example/photos");
    expect(github.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([["api", "user"], ["repo", "create"], ["repo", "edit"]]);
  } finally {
    if (previous === undefined) delete process.env[profile];
    else process.env[profile] = previous;
    github.mockRestore();
    await page.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a new app creates only the confirmed private repository and an empty clone in the selected folder", async () => {
  const home = prepare();
  const profile = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const previous = process.env[profile];
  const root = join(home, "src");
  const folder = join(root, "photos");
  const page = await host().launch(home, "local");
  const core = page.server.core;
  const github = spyOn(source, "github").mockImplementation(async args => {
    if (args[0] === "api") return "example";
    if (args[1] === "create") {
      expect(args).toEqual(["repo", "create", "example/photos", "--private"]);
      expect(Bun.spawnSync(["git", "init", "-q", "--bare", join(home, "remote")]).success).toBe(true);
    } else {
      expect(args).toEqual(["repo", "clone", "example/photos", folder, "--", "--no-recurse-submodules"]);
      expect(Bun.spawnSync(["git", "clone", join(home, "remote"), folder]).success).toBe(true);
    }
    return "";
  });
  try {
    process.env[profile] = home;
    await core.call(OWNER, "computer.development", { root, confirm: true });
    const owner = await core.call(OWNER, "project.account", {});
    const request = { root, name: "photos", repository: `${owner}/photos`, confirm: true };
    await expect(core.call(OWNER, "project.new", { ...request, confirm: false })).rejects.toMatchObject({ code: "invalid" });
    await expect(core.call(OWNER, "project.new", { ...request, repository: "other/photos" })).rejects.toMatchObject({ code: "changed" });
    expect(existsSync(folder)).toBe(false);
    expect(await core.call(OWNER, "project.new", request)).toBe(folder);
    expect(readdirSync(folder)).toEqual([".git"]);
    await expect(core.call(OWNER, "project.new", request)).rejects.toMatchObject({ code: "taken" });
    expect(github.mock.calls.filter(([args]) => args[0] === "repo").map(([args]) => args[1])).toEqual(["create", "clone"]);
    github.mockImplementation(async args => {
      if (args[0] === "api") return "example";
      throw new RpcError("unavailable", "Offline");
    });
    await expect(core.call(OWNER, "project.new", { ...request, name: "notes", repository: "example/notes" }))
      .rejects.toMatchObject({ code: "unavailable" });
    expect(existsSync(join(root, "notes"))).toBe(false);
    github.mockResolvedValueOnce("example").mockResolvedValueOnce("");
    await expect(core.call(OWNER, "project.new", { ...request, name: "notes", repository: "example/notes" }))
      .rejects.toMatchObject({ code: "incomplete", message: expect.stringContaining("clone the existing repository") });
    expect(existsSync(join(root, "notes"))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env[profile];
    else process.env[profile] = previous;
    github.mockRestore();
    await page.close();
    rmSync(home, { recursive: true, force: true });
  }
});

const login = (url: string, key: string, headers = {}) => fetch(`${url}/signin`, {
  method: "POST", headers: { origin: url, authorization: `Bearer ${key}`, ...headers },
});
const rpc = (url: string, cookie: string, method: string, headers = {}) => fetch(`${url}/rpc`, {
  method: "POST", headers: { cookie, origin: url, "content-type": "application/json", ...headers },
  body: JSON.stringify({ method, params: {} }),
});

test("a Base host needs an operator link and separate automation permission, and recovers after shutdown", async () => {
  const home = prepare();
  const page = await host().launch(home, "local");
  const { origin, server } = page;
  try {
    expect((await fetch(origin)).status).toBe(200);
    expect((await rpc(origin, "", "app.list")).status).toBe(401);
    await expect(host().launch(home, "local")).rejects.toThrow("already running");
    await expect(server.core.call(AGENT, "app.list", {})).rejects.toMatchObject({ code: "forbidden" });
    const key = new URL(String(await server.core.call(OWNER, "station.link", {}))).hash.slice(1);
    expect((await login(origin, key, { origin: "https://other.example.net" })).status).toBe(403);
    const signed = await login(origin, key);
    const cookie = signed.headers.get("set-cookie")!.split(";")[0]!;
    expect((await login(origin, key)).status).toBe(403);
    expect(await (await rpc(origin, cookie, "app.list")).json()).toMatchObject({ result: [] });
    expect(await (await rpc(origin, cookie, "computer.status")).json()).toMatchObject({ result: { root: null } });
    for (const method of ["station.link", "station.stop", "token.create", "app.install.trial", "app.update"]) {
      expect(await (await rpc(origin, cookie, method)).json()).toMatchObject({ error: { code: "forbidden" } });
    }
    await server.core.call(OWNER, "station.revoke", { confirm: true });
    expect((await rpc(origin, cookie, "app.list")).status).toBe(401);
  } finally { await page.close(); }
  writeFileSync(join(home, "config.toml"), '[automation]\nagents = ["helper"]\n');
  const again = await host().launch(home, "local");
  try {
    expect(await again.server.core.call(AGENT, "app.list", {})).toEqual([]);
    await expect(again.server.core.call(AGENT, "station.link", {})).rejects.toMatchObject({ code: "forbidden" });
    await expect(again.server.core.call({ kind: "agent", name: "other" }, "app.list", {})).rejects.toMatchObject({ code: "forbidden" });
  } finally {
    await again.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a dedicated tailnet host uses only the configured HTTPS name without changing machine Serve", async () => {
  const home = prepare();
  const status = spyOn(providers, "providerStatus").mockResolvedValue({ state: "conflict" });
  const config = join(home, "config.toml");
  try {
    writeFileSync(config, '[web]\ntailnet_host = "https://base.example.ts.net/path"\n');
    await expect(host().launch(home, "tailscale")).rejects.toMatchObject({ code: "invalid" });
    writeFileSync(config, '[web]\ntailnet_host = "base.example.ts.net"\n');
    const page = await host().launch(home, "tailscale");
    try {
      const local = `http://127.0.0.1:${page.server.pagePort}`;
      const link = new URL(String(await page.server.core.call(OWNER, "station.link", {})));
      expect(link.origin).toBe("https://base.example.ts.net");
      const headers = { origin: link.origin, "x-forwarded-host": link.host };
      expect((await login(local, link.hash.slice(1), headers)).status).toBe(403);
      const approved = { ...headers, "tailscale-user-login": "member" };
      const signed = await login(local, link.hash.slice(1), approved);
      expect(signed.status).toBe(204);
      const cookie = signed.headers.get("set-cookie")!;
      expect((await rpc(local, cookie, "app.list", approved)).status).toBe(200);
      expect((await rpc(local, cookie, "app.list", { ...approved, "x-forwarded-host": "other.example.ts.net" })).status).toBe(403);
    } finally { await page.close(); }
    expect(status).not.toHaveBeenCalled();
  } finally {
    status.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a private host binds HTTPS sessions to the chosen origin and Tailscale identity, never the core", async () => {
  const home = prepare();
  const address = "https://notes.example.ts.net:8443";
  const headers = { origin: address, "x-forwarded-host": new URL(address).host, "tailscale-user-login": "member" };
  const status = spyOn(providers, "providerStatus").mockResolvedValue({ state: "ready", address });
  const exit = Promise.withResolvers<number>();
  const route = spyOn(providers, "host").mockResolvedValue({ address, exited: exit.promise, async close() { exit.resolve(0); } });
  try {
    const page = await host().launch(home, "tailscale");
    try {
      const local = `http://127.0.0.1:${page.server.pagePort}`;
      expect(route).toHaveBeenCalledWith("tailscale", page.server.pagePort!, address);
      const link = new URL(String(await page.server.core.call(OWNER, "station.link", {})));
      expect(link.origin).toBe(address);
      const key = link.hash.slice(1);
      expect((await login(local, key)).status).toBe(403);
      expect((await login(local, key, { ...headers, "tailscale-funnel-request": "1" })).status).toBe(403);
      const signed = await login(local, key, headers);
      const cookie = signed.headers.get("set-cookie")!;
      expect(cookie).toContain("; Secure");
      expect((await rpc(local, cookie, "app.list", headers)).status).toBe(200);
      expect((await rpc(local, cookie, "app.list", { ...headers, "tailscale-user-login": "other" })).status).toBe(401);
      expect((await rpc(local, cookie, "app.list")).status).toBe(401);
      const other = prepare();
      const hub = await host().launch(other, "local");
      const send = globalThis.fetch;
      const relay = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (url: RequestInfo | URL, opts?: RequestInit) => {
        expect(url).toBe(`${address}/rpc`);
        const forwarded = new Headers(opts?.headers);
        for (const [key, value] of Object.entries(headers)) forwarded.set(key, value);
        return send(`${local}/rpc`, { ...opts, headers: forwarded });
      }, { preconnect: send.preconnect }));
      try {
        const target = { computer: "desk", address, confirm: true };
        const invite = String(await page.server.core.call(OWNER, "computer.invite", { confirm: true }));
        const code = invite.split("#pair=")[1];
        const invoke = (method: string) => hub.server.core.call(OWNER, "computer.call", { computer: "desk", method, params: {} });
        await expect(invoke("app.list")).rejects.toMatchObject({ code: "forbidden" });
        await hub.server.core.call(OWNER, "computer.pair", { ...target, code });
        expect(await hub.server.core.call(OWNER, "computer.list", {})).toEqual([{ computer: "desk", address }]);
        expect(await hub.server.core.call(OWNER, "computer.list", { address: "https://other.example.ts.net" })).toEqual([]);
        expect(await page.server.core.call(OWNER, "computer.invite", { confirm: true, resume: true })).toBe(address);
        await expect(page.server.core.call(OWNER, "computer.invite", { confirm: true })).rejects.toMatchObject({ code: "taken" });
        expect(await invoke("base.info")).toMatchObject({ home, address });
        const browser = { computer: "desk", method: "computer.status", params: { check: false } };
        await expect(hub.server.core.call(OWNER, "computer.call", { ...browser, address })).resolves.toMatchObject({ root: null });
        await expect(hub.server.core.call(OWNER, "computer.call", { ...browser, address: "https://old.example.ts.net" }))
          .rejects.toMatchObject({ code: "forbidden" });
        await expect(invoke("station.link")).rejects.toMatchObject({ code: "forbidden" });
        await hub.server.core.call(OWNER, "computer.unpair", target);
        await expect(hub.server.core.call(OWNER, "computer.pair", { ...target, code })).rejects.toMatchObject({ code: "forbidden" });
      } finally {
        relay.mockRestore();
        await hub.close();
        rmSync(other, { recursive: true, force: true });
      }
    } finally { await page.close(); }
  } finally {
    status.mockRestore();
    route.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});
