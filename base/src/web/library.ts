import { ask, type Frame, pageRow, settingsGroup, toast } from "tofu";
import { call, CallError } from "./client.ts";
import type { Setup } from "../computer.ts";
import type { Listing } from "../library.ts";
import type { Installation } from "../registry.ts";
import { detail } from "./locations.ts";
import type { Perform } from "./management.ts";
import { button, load, node } from "./ui.ts";

function field(label: string, value = "") {
  const row = node("div", "t-row");
  const field = node("label", "t-row-main");
  const input = node("input", "t-input");
  input.value = value;
  field.append(node("span", "t-label", label), input);
  row.append(field);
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

export function peersPage(frame: Frame) {
  return load(frame, async () => {
    const peers = await call<{ computer: string; address: string }[]>("computer.list");
    const rows = peers.map(({ computer, address }) => {
      const row = detail(computer, address);
      const open = node("a", "t-btn small", "Manage");
      open.href = `/?computer=${encodeURIComponent(computer)}`;
      row.append(open, action("Unpair", async () => {
        if (!await ask({ title: `Unpair ${computer}?`, body: "Revoke Base access. Apps and data remain on this computer.", ok: "Unpair" })) return;
        await call("computer.unpair", { computer, address, confirm: true });
        frame.redraw();
      }));
      return row;
    });
    const id = field("Computer ID");
    const invitation = field("Invitation");
    invitation.input.type = "password";
    invitation.input.autocomplete = "off";
    const pair = action("Pair computer", async () => {
      const [address, code] = invitation.input.value.trim().split("/#pair=");
      invitation.input.value = "";
      if (!address || !code) { toast("Paste the invitation from the other computer."); return; }
      const computer = id.input.value.trim();
      if (!await ask({ title: `Manage ${computer} from Base?`, body: `Connect to ${address}. Base operators and authorized automation will be able to install and run code there.`, ok: "Pair" })) return;
      await call("computer.pair", { computer, address, code, confirm: true });
      frame.redraw();
    });
    return [settingsGroup("Paired computers", rows, rows.length ? undefined : "No computers paired."),
      settingsGroup("Add a computer", [id.row, invitation.row],
        "On the other computer, run Base with host tailscale, then run computer invite --confirm. Paste the invitation here within five minutes."), pair];
  });
}

export function packagePage(frame: Frame, repository: string, home: string, installed: (app: Installation) => void) {
  return load(frame, async () => {
    const { name, machine, builds, retained } = await call<Listing>("library.releases", { repository });
    const target = field("Installation ID", name);
    const rows = builds.map(({ version, digest, download, prerelease }) => {
      const row = detail(`v${version}${prerelease ? " · Pre-release" : ""}`, digest && download ? digest : "No compatible bundle");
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
    const setup = await call<Setup>("computer.status");
    const root = field("Source folder", setup.root ?? setup.suggested);
    const save = action("Set folder", async () => {
      if (!await ask({ title: "Set up development here?", body: `Use ${root.input.value} for new projects and clones. Existing folders stay in place.`, ok: "Set folder" })) return;
      await call("computer.development", { root: root.input.value, confirm: true });
      frame.redraw();
    });
    const groups = [settingsGroup("Tools", [detail("Git", setup.git ? "Installed" : "Not found"),
      detail("GitHub CLI", setup.github ? "Installed · sign in with gh auth login" : "Not found")]),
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
