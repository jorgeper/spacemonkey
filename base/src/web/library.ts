import { ask, askText, type Frame, icon, pageRow, settingsGroup, toast } from "tofu";
import { call, CallError, computer as peer, forget, hostCall, type Peer, remember } from "./client.ts";
import type { Setup, Status } from "../computer.ts";
import type { Listing } from "../library.ts";
import type { Installation } from "../registry.ts";
import { detail } from "./locations.ts";
import { external, type Perform } from "./management.ts";
import { button, chip, load, node, statusRow } from "./ui.ts";

function field(label: string, value = "") {
  const row = node("div", "t-row");
  const main = node("div", "t-row-main");
  const title = node("label", "t-label", label);
  const input = node("input", "t-input");
  input.id = crypto.randomUUID();
  title.htmlFor = input.id;
  input.value = value;
  main.append(title, input);
  row.append(main);
  return { row, input };
}

function action(label: string, work: () => Promise<void>) {
  const trigger = button(label, async () => {
    trigger.disabled = true;
    trigger.setAttribute("aria-busy", "true");
    try { await work(); }
    catch (error) { toast(error instanceof CallError ? error.message : "Base could not complete the operation. Refresh and check its status."); }
    finally { trigger.disabled = false; trigger.removeAttribute("aria-busy"); }
  });
  return trigger;
}

export function libraryPage(frame: Frame) {
  return load(frame, async () => {
    const repositories = await call<string[]>("library.list");
    return [settingsGroup("GitHub", repositories.map(repository =>
      pageRow({ name: repository, icon: "download" }, () => frame.push({ kind: "package", about: repository }))),
    repositories.length ? "Choose a repository to review its releases. No code has run." :
      "No accessible apps found. Check GitHub CLI sign-in and the spacemonkey-app topic."), button("Refresh", () => frame.redraw())];
  });
}

export function thisComputerPage(frame: Frame, station: string) {
  return load(frame, async () => {
    const status = await call<Status>("computer.status", { check: true });
    const checks: HTMLElement[] = [detail(station, "Base engine", { status: "Running", tone: "ok" })];
    if (status.install === "ready") {
      checks.push(statusRow({ name: "Install apps", icon: "download", sub: "Open Library" }, chip("Ready", "ok"),
        () => frame.push({ kind: "library" })));
    } else {
      const reason = status.install === "unsupported" ? "No app packages support this platform."
        : status.install === "missing-cli" ? `Install GitHub CLI on ${station}, then sign in.`
        : `Check the connection on ${station}. To sign in to GitHub, run "gh auth login".`;
      const install = detail("Install apps", reason, { status: "Not ready", tone: "warn" });
      if (status.install === "missing-cli") install.append(external("Get GitHub CLI", "https://cli.github.com/"));
      checks.push(install);
    }
    if (status.development === "missing-git") {
      const development = detail("Development", `Install Git on ${station}.`, { status: "Not ready", tone: "warn" });
      development.append(external("Get Git", "https://git-scm.com/downloads"));
      checks.push(development);
    } else {
      const ready = status.development === "ready" && status.root;
      const sub = ready || (status.development === "check-folder" ? "Choose an accessible source folder." : "Choose a source folder to create projects.");
      checks.push(statusRow({ name: "Development", icon: "code", sub }, ready ? chip("Ready", "ok") : chip("Not set up", "warn"),
        () => frame.push({ kind: "computer" })));
    }
    const groups = [settingsGroup("Computer status", checks), button("Check again", () => frame.redraw())];
    if (location.protocol === "https:") {
      const browser = detail("This browser", `Opens apps on ${station}. Forgetting this choice leaves apps and connections in place.`);
      browser.append(button("Forget", forget));
      const rows = [browser];
      if (peer) {
        const connection = detail("Base connection", peer.address);
        connection.append(action("Disconnect", async () => {
          if (!await ask({ title: `Disconnect ${station}?`, body: `Base will lose access from every browser. Apps and data stay on ${station}.`, ok: "Disconnect" })) return;
          await hostCall("computer.unpair", { ...peer, confirm: true });
          forget();
        }));
        rows.push(connection);
      }
      groups.push(settingsGroup("Advanced", rows));
    }
    return groups;
  });
}

export function firstComputer() {
  if (/Mac/i.test(navigator.platform)) {
    return settingsGroup("This Mac", [detail("Base engine", "The Mac installer isn't available yet. No apps will be installed on another computer.",
      { status: "Not available", tone: "warn" })]);
  }
  return settingsGroup("This PC", [
    detail("Base engine", "This browser isn't connected yet. If the engine is in the Windows notification area, skip to step 3.",
      { status: "Not connected", tone: "warn" }),
    detail("1. Start Base Engine", "Run Space Monkey Base Engine.exe in your Base folder. If you don't have it, run Space Monkey Base Setup.exe first."),
    detail("2. Set the Base address", "On the host, choose This PC hosts Base. Otherwise paste the address below into the engine."),
    detail("Base address", location.origin, { copy: location.origin }),
    detail("3. Choose Open Base", "The engine opens Base in your default browser. Confirm this PC if prompted."),
  ], "Sign in to Tailscale on this PC. To install apps, sign in to GitHub CLI too.");
}

export async function connectEngine(handoff: string) {
  const [address, code] = handoff.split("/#pair=");
  if (!address || (code !== undefined && !/^[a-f0-9]{64}$/.test(code))) {
    throw new CallError("invalid", "Choose Open Base in the engine to get a new connection.");
  }
  const [known] = await hostCall<Peer[]>("computer.list", { address });
  if (!known && !code) throw new CallError("unavailable", "This PC is connected to a different Base. Check the address in the engine.");
  if (!await ask({ title: "Use this PC?", body: `Confirm that ${address} is the address shown in your engine. ` +
    (known ? "This browser will open its apps." : "Base operators and authorized automation will be able to install and run code on this PC."), ok: "Use this PC" })) return false;
  if (known) remember(known);
  else {
    const computer = `pc-${new URL(address).hostname.split(".")[0]}`.slice(0, 64);
    remember(await hostCall<Peer>("computer.pair", { computer, address, code, confirm: true }));
  }
  return true;
}

export function packagePage(frame: Frame, repository: string, home: string, installed: (app: Installation) => void) {
  return load(frame, async () => {
    const { name, machine, builds, retained } = await call<Listing>("library.releases", { repository });
    const target = field("Installation ID", name);
    const rows = builds.map(({ version, digest, download, prerelease }) => {
      const row = detail(`v${version}${prerelease ? " · Pre-release" : ""}`, digest && download ? digest : "",
        { status: digest && download ? undefined : "No compatible bundle" });
      if (!digest || !download) return row;
      row.append(action("Review", async () => {
        const id = target.input.value.trim();
        const old = retained.find(r => r.id === id);
        if (old && old.snapshot?.digest !== digest) {
          toast("Select the retained release or use another installation ID.");
          return;
        }
        const folder = [home, "state", `app-${id}`].join(home.includes("\\") ? "\\" : "/");
        if (!await ask({ title: `${old ? "Reinstall" : "Install"} ${id} v${version}?`,
          body: `${repository} · ${machine}. ${old ? `Reconnect data at ${old.home} and keep its backups.` : `Create ${folder}.`} ` +
            "Base verifies the digest and installs stopped. Start only if you trust the publisher. Choose startup and networking next.",
          ok: old ? "Reconnect and install" : "Install" })) return;
        installed(await call<Installation>("app.install", { repository, name, id, version, digest, reuse: !!old, confirm: true }));
      }));
      return row;
    });
    return [settingsGroup(name, [target.row], "Use a different ID for an independent copy."),
      ...retained.map(old => settingsGroup(`Kept data · ${old.id}`, [detail(`v${old.snapshot?.version}`, old.home ?? "")],
        "Use this ID and the exact same release to reconnect.")),
      settingsGroup(machine ?? "Unsupported computer", rows, rows.length ? "SHA-256 from GitHub" : "No published releases.")];
  });
}

export async function setupPage(frame: Frame, app: Installation, perform: Perform) {
  const { id, repository } = app;
  const go = (kind: string) => frame.push({ kind, about: id });
  const setup = await call<Setup>("computer.status");
  const state = detail(`${app.name} v${app.snapshot?.version}`, app.home ?? "", { status: app.runtime?.health ?? "Stopped" });
  if (app.runtime?.state !== "running") {
    const start = button("Start", () => perform("start", start));
    state.append(start);
  }
  const clone = detail("Source", app.source?.folder ?? "Optional · Installed code stays separate.");
  if (repository && !app.source && setup.root) clone.append(action("Clone", async () => {
    if (!await ask({ title: `Clone ${repository}?`, body: `Create ${app.name} under ${setup.root}. Installed code stays unchanged.`, ok: "Clone" })) return;
    await call("project.clone", { id, repository, root: setup.root, confirm: true });
    frame.redraw();
  }));
  return [settingsGroup("Installed on this computer", [state,
    pageRow({ name: "Startup", value: app.startup === "scheduled-task" ? "Windows sign-in" : "Manual", icon: "server" }, () => go("installation")),
    pageRow({ name: "Network", sub: "Local, Tailscale or authenticated Dev Tunnel", icon: "link" }, () => go("network")),
  ], "Start the app before choosing a private route."),
  settingsGroup("Development", [clone, pageRow({ name: "Development settings", icon: "code", sub: setup.root ?? "Set up this computer" },
    () => frame.push({ kind: "computer" }))]), button("Manage app", () => go("app"))];
}

export function computerPage(frame: Frame) {
  return load(frame, async () => {
    const { root, suggested, picker, fileManager, git, github } = await call<Setup>("computer.status");
    const folder = detail("Source folder", root ?? "Choose where new apps will go.");
    const change = action(root ? "Change" : "Choose", async () => {
      if (picker) {
        if (!await call<string | null>("computer.folder", { action: "choose" })) return;
      } else {
        const path = await askText({ title: "Source folder", value: root ?? suggested, required: true, ok: "Save",
          body: "Choose a folder directly under your user folder. Existing projects stay in place." });
        if (!path) return;
        await call("computer.development", { root: path.trim(), confirm: true });
      }
      frame.redraw();
    });
    folder.append(change);
    if (root && fileManager) {
      const open = action("", async () => { await call("computer.folder", { action: "open" }); });
      open.classList.add("quiet", "icon");
      open.title = `Open in ${fileManager}`;
      open.setAttribute("aria-label", open.title);
      open.append(icon("folder", 16));
      folder.append(open);
    }
    const tools = node("div", "t-cluster development-tools");
    for (const [name, installed, url] of [
      ["Git", git, "https://git-scm.com/downloads"], ["GitHub CLI", github, "https://cli.github.com/"],
    ] as const) {
      const item = node("span", "t-cluster");
      item.append(installed ? name : external(`Get ${name}`, url), chip(installed ? "Installed" : "Not found", installed ? "ok" : "warn"));
      tools.append(item);
    }
    const result = node("div", "t-stack");
    const create = action("Create a new app", async () => {
      if (!root) return;
      const input = await askText({ title: "Name your app", label: "App name", placeholder: "my-app", required: true, ok: "Next",
        body: "This will be the name of your private GitHub repository and its folder on this computer." });
      if (!input) return;
      const name = input.trim();
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) {
        toast("Start with a lowercase letter. Use up to 32 lowercase letters, digits or hyphens.");
        return;
      }
      const owner = await call<string>("project.account");
      const repository = `${owner}/${name}`;
      const destination = [root, name].join(root.includes("\\") ? "\\" : "/");
      if (!await ask({ title: `Create ${repository}?`, ok: "Create and clone",
        body: `Create an empty private repository on GitHub and clone it to ${destination}. No files will be added or pushed.` })) return;
      const path = await call<string>("project.new", { root, name, repository, confirm: true });
      const repo = detail(repository, path, { copy: path, status: "Private", tone: "ok" });
      repo.append(external("GitHub", `https://github.com/${repository}`));
      result.replaceChildren(settingsGroup("Ready to start", [repo],
        "Open this folder in Claude Code, Codex or Copilot CLI. Ask it to set up this project with the spacemonkey-setup skill."));
    });
    create.disabled = !root || !git || !github;
    create.classList.remove("small");
    create.classList.add("primary");
    return [tools, settingsGroup(undefined, [folder]), create, result];
  });
}
