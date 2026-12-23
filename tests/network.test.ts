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
function fakeSys(answer: (argv: string[]) => Partial<Ran> | undefined, programs = ["tailscale", "tailscaled", "devtunnel"], more: Partial<Sys> = {}) {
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
    proc: () => null,
    kill: () => {},
    sleep: async () => {},
    portFree: () => true,
    cwd: () => "C:\\Users\\ada",
    rename: () => {
      throw new Error("Nothing here renames through the system.");
    },
    which: (name) => (programs.includes(name) ? name : null),
    command: () => null,
    ...more,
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

test("on macOS tailscale is asked for nothing only Windows has, and the programs a node needs are named", async () => {
  const { lines, io } = said();
  let asked = 0;
  const status = (argv: string[]) => (argv.includes("status") ? { code: 1, stdout: asked++ === 0 ? "" : JSON.stringify({ BackendState: "NeedsLogin", ...(asked > 3 && { AuthURL: "https://login.tailscale.com/a/1234" }) }) } : undefined);
  const mac = fakeSys(status, undefined, { platform: "darwin" });
  expect(await run(notes, ["network", "tailscale"], io, { home: tmpHome() }, mac.sys)).toBe(WAITING);
  expect(mac.started).toEqual([expect.stringMatching(/^tailscaled --tun=userspace-networking .*tailscaled\.sock$/), expect.stringContaining(" up --hostname=notes --accept-dns=false")]);
  expect(mac.started.join()).not.toMatch(/unattended|windows-mode/);

  // The Tailscale app has the one program and not the other.
  const app = fakeSys(() => undefined, ["tailscale"], { platform: "darwin" });
  expect(await run(notes, ["network", "tailscale"], io, { home: tmpHome() }, app.sys)).toBe(1);
  expect(lines.at(-1)).toContain("brew install tailscale");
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

test("tailscale --from goes on as the device the app already has, and never while a daemon still runs on it", async () => {
  const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpEmptyDir } = await import("./helpers.ts");
  const home = tmpHome();
  const { lines, io } = said();
  // The device from before: what it is, and what it keeps beside that.
  const old = join(tmpEmptyDir(), "Tailscale-Notes");
  mkdirSync(join(old, "certs"), { recursive: true });
  writeFileSync(join(old, "tailscaled.state"), JSON.stringify({ _machinekey: "a", "profile-ab12": "b" }));
  writeFileSync(join(old, "certs", "notes-win.example.ts.net.crt"), "c");
  const daemon = (pid: number, folder: string) => `${pid} "C:\\Program Files\\Tailscale\\tailscaled.exe" --tun=userspace-networking --statedir=${folder} --socket=\\\\.\\pipe\\notes`;
  const computer = (listing: Partial<Ran>, statuses: object[], prefs?: object, more: Partial<Sys> = {}) => {
    let asked = 0;
    return fakeSys(
      (argv) => {
        if (argv[0] === "powershell.exe") return listing;
        // What the node's own settings say, when it says.
        if (argv.includes("prefs")) return prefs === undefined ? { code: 1 } : { stdout: JSON.stringify(prefs) };
        if (argv.includes("serve")) return { stdout: "{}" };
        if (argv.includes("status")) return { stdout: JSON.stringify(statuses[Math.min(asked++, statuses.length - 1)]) };
      },
      undefined,
      more,
    );
  };
  const running = { BackendState: "Running", HaveNodeKey: true, Self: { DNSName: "notes-win.example.ts.net.", HostName: "notes-win", UserID: 7 }, User: { "7": { LoginName: "ada@example.net" } } };

  // A daemon still runs on the folder: nothing is copied, as two must never run as one device.
  const busy = computer({ stdout: `${daemon(4100, old)}\r\n` }, [running]);
  expect(await run(notes, ["network", "tailscale", "--from", old], io, { home }, busy.sys)).toBe(1);
  expect(lines.at(-1)).toContain("still runs on");
  expect(lines.at(-1)).toContain("process 4100");
  expect(existsSync(join(home, "tailnet"))).toBe(false);
  // It could not be asked: nothing is copied on a guess.
  expect(await run(notes, ["network", "tailscale", "--from", old], io, { home }, computer({ code: 1 }, [running]).sys)).toBe(1);
  expect(lines.at(-1)).toContain("could not be told");
  expect(existsSync(join(home, "tailnet"))).toBe(false);
  // A folder that holds no device.
  expect(await run(notes, ["network", "tailscale", "--from", tmpEmptyDir()], io, { home }, busy.sys)).toBe(1);
  expect(lines.at(-1)).toContain("holds no Tailscale device");
  // The option belongs to tailscale, with a folder.
  expect(await run(notes, ["network", "tailscale", "--from"], io, { home }, busy.sys)).toBe(2);
  expect(await run(notes, ["network", "local", "--from", old], io, { home }, busy.sys)).toBe(2);

  // One runs whose folder the system does not show: it may be this one, so nothing is copied.
  expect(await run(notes, ["network", "tailscale", "--from", old], io, { home }, computer({ stdout: "4400 \r\n" }, [running]).sys)).toBe(1);
  expect(lines.at(-1)).toContain("whose folder is not shown (process 4400");
  expect(existsSync(join(home, "tailnet"))).toBe(false);
  // The app's own node runs, on a folder its device was deleted from: the copy would be written over.
  expect(await run(notes, ["network", "tailscale", "--from", old], io, { home }, computer({ stdout: `${daemon(4500, join(home, "tailnet"))}\r\n` }, [running]).sys)).toBe(1);
  expect(lines.at(-1)).toContain("notes's own tailnet node is running (process 4500)");
  expect(existsSync(join(home, "tailnet"))).toBe(false);

  // None runs there (another device's daemon does, in a folder whose name begins the same, and the computer's
  // own Tailscale service): the device is copied, and waited for while it starts. It is not signed in again
  // and keeps its name, which is not the app's.
  const free = computer({ stdout: `${daemon(4200, `${old}-Old`)}\r\n4300 service\r\n` }, [{ BackendState: "NoState" }, { BackendState: "Starting" }, running]);
  expect(await run(notes, ["network", "tailscale", "--from", old], io, { home }, free.sys)).toBe(0);
  expect(readFileSync(join(home, "tailnet", "certs", "notes-win.example.ts.net.crt"), "utf8")).toBe("c");
  expect(JSON.parse(readFileSync(join(home, "tailnet", "tailscaled.state"), "utf8"))).toEqual({ _machinekey: "a", "profile-ab12": "b" });
  expect(existsSync(join(home, "tailnet", "tailscaled.state.part"))).toBe(false);
  expect(free.started).toEqual([]);
  expect(free.ran.some((line) => line.includes(" up "))).toBe(false);
  expect(lines).toContain("This device keeps the name it has on the tailnet: notes-win.");
  expect(loadConfig(home).values.network).toEqual({ mode: "tailscale", host: "notes-win.example.ts.net" });
  // The folder it came from no longer holds the device under the name a daemon looks for, and says why.
  expect(existsSync(join(old, "tailscaled.state"))).toBe(false);
  expect(existsSync(join(old, "tailscaled.state.carried"))).toBe(true);
  expect(lines.some((line) => line.includes("is now named tailscaled.state.carried"))).toBe(true);
  expect(await run(notes, ["network", "tailscale", "--from", old], io, { home }, free.sys)).toBe(1);
  expect(lines.at(-1)).toContain("was carried into an app before");

  // The app has its device now: another is not copied over it.
  const other = join(tmpEmptyDir(), "Tailscale-Other");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "tailscaled.state"), JSON.stringify({ "profile-cd34": "d" }));
  expect(await run(notes, ["network", "tailscale", "--from", other], io, { home }, free.sys)).toBe(1);
  expect(lines.at(-1)).toContain("already has a device of its own");
  expect(existsSync(join(other, "tailscaled.state"))).toBe(true);

  // A device whose sign-in ran out is signed in again under the name it asked for before, which its node
  // says: not the app's, and not this computer's, which is all a node with no tailnet knows.
  const needs = { BackendState: "NeedsLogin", HaveNodeKey: true, Self: { HostName: "desk" } };
  const address = { ...needs, AuthURL: "https://login.tailscale.com/a/5678" };
  const expired = computer({}, [needs, address], { Hostname: "notes-win" });
  expect(await run(notes, ["network", "tailscale"], io, { home }, expired.sys)).toBe(WAITING);
  expect(expired.started).toEqual([expect.stringContaining("up --hostname=notes-win --unattended=true")]);
  expect(lines.at(-1)).toContain('again, as the device "notes-win"');
  // Its node does not say: the name it has on the tailnet, when that is known.
  const named = computer({}, [{ ...needs, Self: { DNSName: "notes-win.example.ts.net." } }, address]);
  expect(await run(notes, ["network", "tailscale"], io, { home }, named.sys)).toBe(WAITING);
  expect(named.started).toEqual([expect.stringContaining("up --hostname=notes-win --unattended=true")]);
  // Neither is known: it is not brought up on a guess.
  const unnamed = computer({}, [needs]);
  expect(await run(notes, ["network", "tailscale"], io, { home }, unnamed.sys)).toBe(1);
  expect(unnamed.started).toEqual([]);
  expect(lines.at(-1)).toContain("did not say what name it has");
  // One that never asked for a name is given none.
  const plain = computer({}, [needs, address], { Hostname: "" });
  expect(await run(notes, ["network", "tailscale"], io, { home }, plain.sys)).toBe(WAITING);
  expect(plain.started).toEqual([expect.stringContaining(" up --unattended=true")]);
  // Still starting after the wait: it is not signed in again, and nothing is changed.
  const slow = computer({}, [{ BackendState: "Starting", HaveNodeKey: true }]);
  expect(await run(notes, ["network", "tailscale"], io, { home }, slow.sys)).toBe(1);
  expect(slow.started).toEqual([]);
  expect(lines.at(-1)).toContain("is still starting (Starting)");
  // Tailscale would not bring it up: what it said is repeated.
  const refused = computer({}, [needs], { Hostname: "notes-win" }, {
    spawnDetached(_argv, _cwd, logFile) {
      mkdirSync(join(logFile, ".."), { recursive: true });
      writeFileSync(logFile, "Error: changing settings via 'tailscale up' requires mentioning all\nnon-default flags.\n");
      return 4243;
    },
  });
  expect(await run(notes, ["network", "tailscale"], io, { home }, refused.sys)).toBe(1);
  expect(lines.at(-1)).toContain("It said: Error: changing settings via 'tailscale up' requires mentioning all non-default flags.");

  // Back on this computer only: the device to remove is named as the tailnet names it.
  expect(await run(notes, ["network", "local"], io, { home }, free.sys)).toBe(0);
  expect(lines.at(-1)).toContain('remove the device "notes-win" in Tailscale\'s admin console');
});

test("a program started beside the core is ended only when the number written down for it still is that program", async () => {
  const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { io } = said();
  const ended = async (proc: { start: string; command: string } | null) => {
    const home = tmpHome();
    mkdirSync(join(home, "state"), { recursive: true });
    writeFileSync(join(home, "state", "tailnet.pid"), "4242");
    const killed: number[] = [];
    const { sys } = fakeSys(() => undefined, undefined, { alive: () => true, proc: () => proc, kill: (pid) => void killed.push(pid) });
    expect(await run(notes, ["network", "local"], io, { home }, sys)).toBe(0);
    return { killed, kept: existsSync(join(home, "state", "tailnet.pid")) };
  };
  expect(await ended({ start: "", command: '"C:\\Program Files\\Tailscale\\tailscaled.exe" --tun=userspace-networking' })).toEqual({ killed: [4242], kept: false });
  // The number was given to another program since: it is left alone, and the number forgotten.
  expect(await ended({ start: "", command: "C:\\Windows\\notepad.exe" })).toEqual({ killed: [], kept: false });
  // It runs and could not be read: it is left, and so is its number, to be ended another time.
  expect(await ended(null)).toEqual({ killed: [], kept: true });
});
