import { ask, type Frame, pageRow, settingsGroup, toast } from "tofu";
import { call, CallError } from "./client.ts";
import type { Setup, Status } from "../computer.ts";
import type { Listing } from "../library.ts";
import type { Installation } from "../registry.ts";
import { addHelp, detail } from "./locations.ts";
import { external, type Perform } from "./management.ts";
import { button, chip, load, node, statusRow } from "./ui.ts";

function field(label: string, value = "", help?: string) {
  const row = node("div", "t-row");
  const main = node("div", "t-row-main");
  const title = node("label", "t-label", label);
  const input = node("input", "t-input");
  input.id = crypto.randomUUID();
  title.htmlFor = input.id;
  input.value = value;
  if (help) {
    const heading = node("div", "t-cluster");
    heading.append(title);
    main.append(heading);
    input.setAttribute("aria-describedby", addHelp(heading, main, help).id);
  } else main.append(title);
  main.append(input);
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

function pairingCommand(instruction: string, command: string) {
  return detail(instruction, `"${command}"`, { copy: command });
}

export function peersPage(frame: Frame, station: string) {
  return load(frame, async () => {
    const [status, peers] = await Promise.all([
      call<Status>("computer.status", { check: true }),
      call<{ computer: string; address: string }[]>("computer.list"),
    ]);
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
    const rows = peers.map(({ computer, address }) => {
      const row = detail(computer, address);
      const open = node("a", "t-btn small", "View apps");
      open.href = `/?computer=${encodeURIComponent(computer)}`;
      row.append(open, action("Disconnect", async () => {
        if (!await ask({ title: `Disconnect ${computer}?`, body: `Base will lose access. Apps and data stay on ${computer}.`, ok: "Disconnect" })) return;
        await call("computer.unpair", { computer, address, confirm: true });
        frame.redraw();
      }));
      return row;
    });
    return [
      settingsGroup("Computer status", checks),
      button("Check again", () => frame.redraw()),
      ...(rows.length ? [settingsGroup("Connected computers", rows)] : []),
      settingsGroup("Advanced", [
        pageRow({ name: "Manual setup", icon: "monitor", sub: "Connect an additional Windows PC" }, () => frame.push({ kind: "add-computer" })),
      ]),
    ];
  });
}

export function addComputerPage(frame: Frame, station: string) {
  const id = field("Computer ID", "", "A unique nickname you choose in Base, not a Windows ID. Start with a lowercase letter. Use only lowercase letters, digits and hyphens (64 characters max).");
  id.input.placeholder = "e.g. office-laptop";
  const invitation = field("Invitation", "", "A private, single-use link from the PC you want to add. It lets Base install and update apps on that PC. It expires in five minutes.");
  invitation.input.placeholder = "Paste the full invitation link";
  invitation.input.type = "password";
  invitation.input.autocomplete = "off";
  const pair = action("Connect PC", async () => {
    const [address, code] = invitation.input.value.trim().split("/#pair=");
    invitation.input.value = "";
    if (!address || !code) { toast("Paste the full invitation link from the PC you want to add, not its sign-in link."); return; }
    const computer = id.input.value.trim();
    if (!await ask({ title: `Connect ${computer} to Base?`, body: `Connect to ${address}. Base operators and authorized automation will be able to install and run code there.`, ok: "Connect" })) return;
    await call("computer.pair", { computer, address, code, confirm: true });
    if (frame.top?.kind !== "add-computer") return;
    if (frame.stack.length > 1) frame.back();
    else frame.reset([{ kind: "peers" }]);
  });
  const page = node("div", "t-stack");
  page.append(
    settingsGroup("1. On the Windows PC you want to add", [
      node("div", "t-row", `On the new PC, not ${station}, sign in to the same Tailscale network. Open PowerShell in the Base folder containing base.cmd. Copy the commands without the quotes.`),
      pairingCommand("First time only: set up Base on that PC.", ".\\base.cmd setup"),
      pairingCommand("If Base isn't running on Tailscale, start it and leave this window open.", ".\\base.cmd host tailscale"),
      pairingCommand("Open a second PowerShell window in the same folder and create an invitation.", ".\\base.cmd computer invite --confirm"),
    ], "Copy the invitation link from the last command, not the sign-in link."),
    settingsGroup("2. Back on this page", [
      node("div", "t-row", "Choose a name for the new PC, paste its invitation within five minutes and select Connect PC."),
      id.row, invitation.row,
    ]), pair,
  );
  return page;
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

function toolRow(name: string, installed: boolean, help?: string) {
  return detail(name, "", {
    status: installed ? "Installed" : "Not found", tone: installed ? "ok" : "warn",
    help: installed ? help : undefined,
  });
}

export function computerPage(frame: Frame) {
  return load(frame, async () => {
    const setup = await call<Setup>("computer.status");
    const root = field("Source folder", setup.root ?? setup.suggested);
    const save = action("Set folder", async () => {
      if (!await ask({ title: "Set up development here?", body: `Use ${root.input.value} for new projects and clones. Existing folders stay in place.`, ok: "Set folder" })) return;
      await call("computer.development", { root: root.input.value, confirm: true });
      frame.redraw();
    });
    const groups = [settingsGroup("Tools", [toolRow("Git", setup.git),
      toolRow("GitHub CLI", setup.github, 'To sign in to GitHub, run "gh auth login".')]),
    settingsGroup("Development on this computer", [root.row], "Choose a folder directly under your user folder."), save];
    if (!setup.root) return groups;
    const project = field("App name");
    const repo = field("GitHub owner/name");
    const result = node("div", "t-stack");
    const generate = action("Create project", async () => {
      const name = project.input.value.trim();
      if (!await ask({ title: `Create ${name}?`, body: `Generate a Space Monkey app under ${setup.root} and initialize Git. Nothing is published.`, ok: "Create" })) return;
      const path = await call<string>("project.create", { root: setup.root, name, confirm: true });
      result.replaceChildren(settingsGroup("Ready for your editor", [detail(name, path, { copy: path })],
        "Open the folder in your coding agent to install dependencies and start development."));
    });
    const create = action("Create private repository", async () => {
      const repository = repo.input.value.trim();
      const name = project.input.value.trim();
      if (!await ask({ title: `Create ${repository} on GitHub?`, body: `Create a private repository for ${name}, set origin and add the spacemonkey-app topic. No files will be pushed.`, ok: "Create repository" })) return;
      await call("project.repository", { repository, root: setup.root, name, confirm: true });
      toast("Private repository connected.");
    });
    groups.push(settingsGroup("New project", [project.row]), generate, result,
      settingsGroup("Optional GitHub setup", [repo.row], "Use your signed-in account and the same app name."), create);
    return groups;
  });
}
