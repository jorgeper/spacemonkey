import { expect, test } from "bun:test";
import { run } from "../src/cli.ts";
import type { AppDef } from "../src/core.ts";
import { installer, loadConfig } from "../src/home.ts";
import { tunnelHost, WAITING } from "../src/network.ts";
import { open } from "../src/serve.ts";
import { makeLink } from "../src/signin.ts";
import type { Ran, Sys } from "../src/system.ts";
import { tmpHome } from "./helpers.ts";

const notes: AppDef = { name: "notes", port: 4800, methods: {} };

/** A computer where every program answers what `answer` says, and nothing is started: what was run is kept. */
function fakeSys(answer: (argv: string[]) => Partial<Ran> | undefined, programs = ["tailscale", "tailscaled", "devtunnel"]) {
  const ran: string[] = [];
  const started: string[] = [];
  const sys: Sys = {
    platform: "win32",
    bun: "bun",
    binDir: null,
    run(argv) {
      ran.push(argv.join(" "));
      return { code: 0, stdout: "", stderr: "", ...answer(argv) };
    },
    spawnDetached(argv) {
      started.push(argv.join(" "));
      return 4242;
    },
    alive: () => false,
    kill: () => {},
    sleep: async () => {},
    portFree: () => true,
    which: (name) => (programs.includes(name) ? name : null),
    command: () => null,
  };
  return { sys, ran, started };
}

function said() {
  const lines: string[] = [];
  return { lines, io: { out: (s: string) => void lines.push(s), err: (s: string) => void lines.push(s) } };
}

test("alone, network says how the page is reached", async () => {
  const { lines, io } = said();
  const { sys } = fakeSys(() => undefined);
  expect(await run(notes, ["network"], io, { home: tmpHome() }, sys)).toBe(0);
  expect(lines.at(-1)).toBe("notes is on this computer only, at http://127.0.0.1:4801 (it is not running).");
  await run(notes, ["network"], io, { home: tmpHome('[network]\nmode = "tailscale"\nhost = "notes.example.ts.net"\n') }, sys);
  expect(lines.at(-1)).toContain("on your tailnet at https://notes.example.ts.net");
  expect(await run(notes, ["network", "everywhere"], io, { home: tmpHome() }, sys)).toBe(2);
});

test("tailscale stops at the sign-in only the person can do, and goes on when run again", async () => {
  const home = tmpHome();
  const { lines, io } = said();
  let asked = 0;
  const waiting = fakeSys((argv) => {
    if (argv.includes("status") && !argv.includes("serve")) return { code: 1, stdout: JSON.stringify(asked++ < 2 ? { BackendState: "NeedsLogin" } : { BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/1234" }) };
  });
  expect(await run(notes, ["network", "tailscale"], io, { home }, waiting.sys)).toBe(WAITING);
  expect(lines.at(-1)).toContain("open https://login.tailscale.com/a/1234 in a browser");
  expect(waiting.started).toEqual([expect.stringContaining("up --hostname=notes --unattended=true")]);
  expect(loadConfig(home).values).toEqual({});

  // A device waiting to be approved is the next thing only the person can do.
  const unapproved = fakeSys((argv) => (argv.includes("status") ? { stdout: JSON.stringify({ BackendState: "NeedsMachineAuth" }) } : undefined));
  expect(await run(notes, ["network", "tailscale"], io, { home }, unapproved.sys)).toBe(WAITING);
  expect(lines.at(-1)).toContain('Approve the new device "notes"');

  // Signed in: the page is served under the app's own name, and whoever set it up is its administrator.
  const status = { BackendState: "Running", Self: { DNSName: "notes.example.ts.net.", UserID: 7 }, User: { "7": { LoginName: "Ada@example.net" } } };
  const signedIn = fakeSys((argv) => (argv.includes("serve") ? { stdout: "{}" } : argv.includes("status") ? { stdout: JSON.stringify(status) } : undefined));
  expect(await run(notes, ["network", "tailscale"], io, { home }, signedIn.sys)).toBe(0);
  expect(signedIn.ran).toContainEqual(expect.stringContaining("serve --bg --https=443 http://127.0.0.1:4801"));
  expect(signedIn.started).toEqual([]);
  // The person who set it up keeps the id they had on this computer, and their login is one more name for them.
  expect(loadConfig(home).values).toEqual({
    installer: { id: installer(), names: [installer(), "ada@example.net"] },
    network: { mode: "tailscale", host: "notes.example.ts.net" },
    admin: { login: "ada@example.net" },
  });
  expect(lines.at(-1)).toBe("notes is at https://notes.example.ts.net on your tailnet, and ada@example.net is its administrator.");

  // Back to this computer only: the device is kept, and said to be.
  expect(await run(notes, ["network", "local"], io, { home }, signedIn.sys)).toBe(0);
  expect(loadConfig(home).values.network).toEqual({ mode: "local" });

  const none = fakeSys(() => undefined, []);
  expect(await run(notes, ["network", "tailscale"], io, { home: tmpHome() }, none.sys)).toBe(1);
  expect(lines.at(-1)).toContain("Tailscale is not installed");
});

test("dev-tunnel stops at the sign-in, then makes a tunnel of the app's own and points it at the page", async () => {
  const home = tmpHome();
  const { lines, io } = said();
  const signedOut = fakeSys((argv) => (argv.includes("user") ? { stdout: "Not logged in.\n" } : undefined));
  expect(await run(notes, ["network", "dev-tunnel"], io, { home }, signedOut.sys)).toBe(WAITING);
  expect(lines.at(-1)).toContain("devtunnel user login");

  const signedIn = fakeSys((argv) => {
    if (argv.includes("user")) return { stdout: "Logged in as ada@example.net using Microsoft.\n" };
    if (argv.includes("create") && !argv.includes("port")) return { stdout: JSON.stringify({ tunnel: { tunnelId: "x7k2m9q.usw2" } }) };
    if (argv.includes("show")) return { stdout: JSON.stringify({ tunnel: { tunnelId: "x7k2m9q.usw2", ports: [] } }) };
  });
  expect(await run(notes, ["network", "dev-tunnel"], io, { home }, signedIn.sys)).toBe(0);
  // The page is told the name it was asked for under and the browser's own origin: its sign-in checks both.
  expect(signedIn.ran).toContainEqual("devtunnel port create x7k2m9q.usw2 -p 4801 --protocol http --host-header unchanged --origin-header unchanged");
  expect(loadConfig(home).values.network).toEqual({ mode: "dev-tunnel", host: "x7k2m9q-4801.usw2.devtunnels.ms", tunnel: "x7k2m9q.usw2" });
  expect(lines.at(-1)).toContain("notes is at https://x7k2m9q-4801.usw2.devtunnels.ms.");
  expect(tunnelHost("nowhere", 1)).toBeNull();

  const none = fakeSys(() => undefined, []);
  expect(await run(notes, ["network", "dev-tunnel"], io, { home: tmpHome() }, none.sys)).toBe(1);
  expect(lines.at(-1)).toContain("winget install Microsoft.devtunnel");
});

test("through a tunnel that leaves the request's host as it was, the sign-in link works", async () => {
  const host = "x7k2m9q-4801.usw2.devtunnels.ms";
  const home = tmpHome(`[network]\nmode = "dev-tunnel"\nhost = "${host}"\n`);
  const app = await open(notes, home);
  try {
    const key = makeLink(home, `https://${host}`).split("#")[1]!;
    // As the tunnel hands it on: to this computer, under the tunnel's name, with the browser's origin.
    const login = await app.fetch(new Request(`http://${host}/_login`, { method: "POST", body: key, headers: { origin: `https://${host}` } }));
    expect(login.status).toBe(204);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    expect((await app.fetch(new Request(`http://${host}/admin`, { headers: { cookie } }))).status).toBe(200);
    // Under any other name nothing answers.
    expect((await app.fetch(new Request("http://other.devtunnels.ms/_signin"))).status).toBe(403);
  } finally {
    app.stop();
  }
});
