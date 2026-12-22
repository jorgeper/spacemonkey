import { ask, getMotion, getTheme, setMotion, setTheme, Settings, settingsGroup, toast } from "tofu";
import { version } from "../../package.json";
import { call, CallError, computer, forget, remember, selectComputer } from "./client.ts";
import type { Candidate } from "../maintenance.ts";
import type { Network } from "../network.ts";
import type { Installation } from "../registry.ts";
import type { Source } from "../source.ts";
import { compactPath, detail } from "./locations.ts";
import { connectEngine, firstComputer } from "./library.ts";
import { type Summary, workspace } from "./pages.ts";
import { button, node, placeholders } from "./ui.ts";

const el = (id: string) => document.getElementById(id)!;
const controls = document.querySelector<HTMLTemplateElement>("#controls")!;
let desk: ReturnType<typeof workspace>;
const message = el("message");
const time = (value: string) => new Date(value).toLocaleTimeString();
let info: { home: string; preview: boolean; station?: string; address?: string; trial?: string; rehearsal?: "ready" | "installed" | "uninstalled"; development?: string;
  windowsStartup?: boolean; removed?: Pick<Installation, "home" | "backupFolder"> };

function choice<T extends string>(name: string, options: T[], current: T, change: (value: T) => void) {
  const label = document.createElement("label");
  label.className = "t-row";
  const title = document.createElement("span");
  title.className = "t-row-main";
  title.textContent = name;
  const select = document.createElement("select");
  select.className = "t-select";
  for (const value of options) select.add(new Option(value[0]!.toUpperCase() + value.slice(1), value));
  select.value = current;
  select.onchange = () => change(options[select.selectedIndex]!);
  label.append(title, select);
  return label;
}

const settings = new Settings({
  title: "Base settings",
  groups: [{ pages: [
    {
      name: "Appearance", icon: "palette", sub: "Theme and motion",
      draw: () => settingsGroup(undefined, [
        choice("Theme", ["system", "light", "dark"], getTheme(), setTheme),
        choice("Motion", ["system", "full", "reduced", "off"], getMotion(), setMotion),
      ], "These choices apply to Base at this address in this browser."),
    },
    {
      name: "About Base", icon: "info", value: `v${version}`,
      draw: () => {
        const rows = [detail("Address", location.origin, { copy: location.origin })];
        if (desk) rows.push(detail("Base home", info.home, { copy: info.home }));
        return settingsGroup(`Space Monkey Base v${version}`, rows, el("intro").textContent ?? "");
      },
    },
  ] }],
});
el("settings").onclick = () => settings.open();

async function checkUpdate(id: string, button: HTMLButtonElement, release: boolean, selected?: string) {
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  let candidate: Candidate;
  try {
    candidate = await call<Candidate>("app.candidate", { id, folder: selected });
    message.textContent = "";
  } catch (error) {
    errorMessage(error);
    return;
  } finally {
    button.removeAttribute("aria-busy");
    button.disabled = false;
  }
  const { installed, commit, folder } = candidate;
  if (!release && installed === commit) {
    toast("This trial already matches its checkout.");
    return;
  }
  if (await ask({
    title: release ? `Replace the installed release of ${id} with a local trial?` : `Update ${id} on this computer?`,
    body: `Switch from ${installed.slice(0, 12)} to ${commit.slice(0, 12)} from ${folder}. ` +
      "Base will back up the data and run the new code to check it, even if stopped. Only proceed if you trust this checkout.",
    ok: release ? "Switch to trial" : "Update trial",
  })) await perform(id, "apply", button, { ...candidate, confirm: true });
}

function installation(app: Installation, editable: boolean) {
  const { id, previous, snapshot, startup, home, backupFolder } = app;
  const actions = node("div", "controls t-cluster");
  const startupRow = detail("Startup", startup === "scheduled-task" ? "At Windows sign-in" :
    startup === "launch-agent" ? "At macOS login" : startup === "manual" ? "Manual" : "Not recorded");
  const settings = settingsGroup("On this computer", [detail("Installation ID", app.id), startupRow]);
  settings.classList.add("controls");
  const installed = snapshot?.commit;
  if (!editable || !(info.trial || info.station) || (snapshot?.kind !== "trial" && snapshot?.kind !== "release") || !installed) {
    actions.hidden = true;
    if (snapshot?.kind === "trial") settings.append(node("p", "t-group-foot", "Open Manage.cmd to change this trial."));
    return { actions, settings };
  }
  const release = snapshot.kind === "release";
  if (app.source) {
    const tree = node("select", "t-select");
    tree.setAttribute("aria-label", "Local trial source");
    tree.add(new Option(app.source.folder, app.source.folder));
    tree.hidden = true;
    const update = button(release ? "Review local trial" : "Check local update", () => checkUpdate(id, update, release, tree.value));
    actions.append(tree, update);
    if (info.station) void call<Source>("app.source", { id }).then(source => {
      for (const item of source.trees) {
        if (item.path !== app.source?.folder) tree.add(new Option(item.branch ?? item.path, item.path));
      }
      tree.hidden = tree.length < 2;
    }).catch(errorMessage);
  }
  if (previous) {
    const rollback = button("Roll back", async () => {
      if (await ask({
        title: `Roll back ${id} on this computer?`,
        body: `Replace ${installed.slice(0, 12)} with v${previous.version} / ${previous.commit.slice(0, 12)}. ` +
          "Base will back up the current data and run the previous build to check it. This does not restore older data.",
        ok: "Roll back",
      })) await perform(id, "rollback", rollback, { commit: previous.commit, kind: previous.kind ?? "trial", confirm: true });
    });
    actions.append(rollback);
  }
  const manual = startup === "manual";
  if (info.windowsStartup) {
    const change = button(manual ? "Start at sign-in" : "Switch to manual", async () => {
      if (await ask({
        title: manual ? `Start ${id} at Windows sign-in?` : `Use manual startup for ${id}?`,
        body: manual ? `Create a scheduled task for this Windows account to start ${snapshot.folder} at sign-in, even if Base is closed.`
          : "Remove this installation's sign-in task on this computer. The running app will not stop.",
        ok: change.textContent!,
      })) await perform(id, "startup", change, { mode: manual ? "scheduled-task" : "manual", installed, confirm: true });
    });
    startupRow.append(change);
  } else if (info.rehearsal) {
    startupRow.querySelector(".t-row-main")!.append(node("span", "t-row-sub", "Rehearsals never change Windows sign-in."));
  }
  const uninstall = button("Uninstall", async () => {
    if (await ask({
      title: `Uninstall ${id} from this computer?`,
      body: `Stop the app, remove its registration and delete installed code at ${snapshot.folder} and any rollback build. ` +
        `Keep app home: ${home}. Keep backups: ${backupFolder}. The checkout is unchanged.` +
        (info.rehearsal ? " Closing the rehearsal will delete all temporary data." : ""),
      ok: "Uninstall", danger: true,
    })) await perform(id, "uninstall", uninstall, { installed, confirm: true });
  }, "danger");
  uninstall.disabled = !manual;
  const remove = detail("Remove installed code", manual ? "Keep the app home and backups." : "Switch to manual startup first.");
  remove.append(uninstall);
  settings.querySelector(".t-group-body")!.append(remove);
  return { actions, settings };
}

let diagnostics = "";

function overview(app: Installation, editable: boolean, routes?: Network) {
  if (app.sourceOnly) {
    return settingsGroup("Source only", [detail("Source ID", app.id)], "This checkout is connected without an installation.");
  }
  const panel = document.importNode(controls.content, true).firstElementChild as HTMLElement;
  const el = (id: string) => panel.querySelector<HTMLElement>(`#${id}`)!;
  const open = panel.querySelector<HTMLAnchorElement>("#open")!;
  const page = panel.querySelector<HTMLAnchorElement>("#page")!;
  el("diagnostics").textContent = diagnostics;
  for (const action of ["start", "restart", "stop", "health"]) {
    if (editable) el(action).onclick = () => perform(app.id, action, el(action));
    else el(action).hidden = true;
  }
  const { runtime, snapshot } = app;
  const running = runtime?.state === "running";
  const healthy = running && runtime.health === "healthy";
  el("name").textContent = app.name[0]!.toUpperCase() + app.name.slice(1);
  el("version").textContent = [snapshot?.version && `v${snapshot.version}`, snapshot?.kind,
    snapshot?.commit && `Commit ${snapshot.commit.slice(0, 10)}`].filter(Boolean).join(" · ") || "Build not recorded";
  el("state").className = `t-chip ${healthy ? "ok" : runtime?.health === "unhealthy" ? "danger" : "muted"}`;
  el("state").textContent = !runtime ? "Unknown" : healthy ? "Running / Healthy" : running ?
    runtime.health === "unhealthy" ? "Running / Unhealthy" : "Running" : "Stopped";
  const tail = routes?.tailscale.state === "active" && routes.tailscale.supported ? routes.tailscale.address : null;
  const tunnel = routes?.["dev-tunnel"].state === "active" && routes["dev-tunnel"].supported ? routes["dev-tunnel"].address : null;
  el("network").textContent = [app.pagePort && "Local", (tail || app.network === "tailscale") && "Tailscale",
    (tunnel || app.network === "dev-tunnel") && "Dev Tunnel"].filter(Boolean).join(" · ") || "Unknown";
  const address = tail ?? app.origin ?? tunnel ?? (app.pagePort ? `http://127.0.0.1:${app.pagePort}/` : "");
  page.textContent = address || "Not recorded";
  el("copy-address").hidden = !address;
  if (address) el("copy-address").dataset.copy = address;
  el("core").textContent = app.corePort?.toString() ?? "Unknown";
  el("checked").textContent = runtime ? editable ? time(runtime.observedAt) : new Date(runtime.observedAt).toLocaleString() : "Not checked";
  const reachable = healthy && !!address && (!address.startsWith("http://127.0.0.1:") || (!computer && location.hostname === "127.0.0.1"));
  open.hidden = !reachable;
  for (const link of [open, page]) {
    if (reachable) link.href = address;
    else link.removeAttribute("href");
  }
  if (editable) {
    el("start").hidden = running;
    el("stop").hidden = el("restart").hidden = !running;
  } else panel.append(node("p", "t-group-foot", "Last recorded status, not a live check."));
  return panel;
}

function backupsPage(app: Installation, editable: boolean) {
  const content = document.querySelector<HTMLTemplateElement>("#backup-controls")!.content;
  const panel = document.importNode(content, true).firstElementChild as HTMLElement;
  const el = (id: string) => panel.querySelector<HTMLElement>(`#${id}`)!;
  const template = panel.querySelector<HTMLTemplateElement>("#backup-row")!;
  const { id, backups, snapshot } = app;
  el("preview-tip").hidden = !info.preview;
  el("backup").hidden = !editable;
  if (editable) el("backup").onclick = () => perform(id, "backup", el("backup"));
  const list = el("backups");
  if (!backups) el("empty").textContent = "Backup inventory not recorded.";
  el("empty").hidden = !!backups?.length;
  list.hidden = !backups?.length;
  list.replaceChildren();
  for (const item of backups ?? []) {
    const row = document.importNode(template.content, true);
    const label = row.querySelector("time")!;
    label.dateTime = item.createdAt;
    label.textContent = new Date(item.createdAt).toLocaleString();
    const metadata = row.querySelector<HTMLElement>(".metadata")!;
    const reason = item.reason === "manual" ? "Manual" : item.reason?.replace("before-", "Before ");
    metadata.textContent = metadata.title = item.appVersion && item.formatVersion && item.reason
      ? [reason, `v${item.appVersion}`, item.commit?.slice(0, 12), `Format ${item.formatVersion}`].filter(Boolean).join(" / ")
      : "Version not recorded";
    const path = row.querySelector<HTMLElement>(".path")!;
    path.title = item.folder ?? item.id;
    path.textContent = compactPath(path.title, app.backupFolder);
    const copy = row.querySelector<HTMLElement>(".copy")!;
    if (item.folder) copy.dataset.copy = item.folder;
    else copy.hidden = true;
    const restore = row.querySelector<HTMLButtonElement>(".restore")!;
    restore.hidden = !editable;
    if ((info.trial || info.station) && (item.commit !== snapshot?.commit || item.appVersion !== snapshot?.version)) {
      restore.disabled = true;
      restore.textContent = "Other build";
      restore.title = "Restore requires the same app version and commit as this backup.";
    }
    restore.onclick = async () => {
      if (await ask({
        title: `Restore ${id} on this computer from ${label.textContent}?`,
        body: "This replaces the current data. Base will save the replaced data as another backup first.",
        ok: "Restore", danger: true,
      })) await perform(id, "restore", restore, { backup: item.id, confirm: true });
    };
    list.append(row);
  }
  return panel;
}

function errorMessage(error: unknown) {
  if (!(error instanceof CallError)) {
    message.textContent = "Base could not load the dashboard. Check the terminal and reload.";
  } else {
    message.textContent = error.code === "signed_out"
      ? "This browser is not signed in. Open the one-time link or restart the dashboard." : error.message;
  }
  if (document.querySelector(".t-drawer[open]")) toast(message.textContent!);
}

async function perform(id: string, action: string, trigger?: HTMLElement, params = {}) {
  const buttons = document.querySelectorAll<HTMLButtonElement>(".controls button:enabled, #install:enabled");
  const links = document.querySelectorAll<HTMLElement>(".controls a");
  buttons.forEach((button) => button.disabled = true);
  trigger?.setAttribute("aria-busy", "true");
  links.forEach(link => link.inert = true);
  let app: Installation | undefined;
  try {
    app = await call<Installation>(`app.${action}`, { id, ...params });
    message.textContent = "";
    if (action === "restore") toast("Backup restored. Refresh the app tab.");
    if (action === "backup") toast("Backup saved.");
    if (action === "restart") toast("App restarted.");
    if (action === "apply") toast("Trial updated. Refresh the app tab.");
    if (action === "release") toast("Release installed. Refresh the app tab.");
    if (action === "rollback") toast("Code rolled back. Your data is unchanged.");
    if (action === "startup") toast("Startup changed.");
    if (action === "uninstall") location.reload();
    if (info.preview) {
      const findings = await call<{ message: string }[]>("app.diagnostics");
      diagnostics = findings.map((f) => f.message).join(" ");
    }
  } catch (error) {
    errorMessage(error);
    if (!app && error instanceof CallError && (info.trial || info.station || ["start_failed", "internal"].includes(error.code))) {
      try {
        app = await call<Installation>("app.status", { id });
      } catch (statusError) {
        if (action !== "rehearse" || !(statusError instanceof CallError && statusError.code === "not_found")) errorMessage(statusError);
      }
    }
  } finally {
    links.forEach(link => link.inert = false);
    trigger?.removeAttribute("aria-busy");
    buttons.forEach((button) => button.disabled = false);
    if (app && (action !== "uninstall" || app.snapshot)) {
      el("rehearsal").hidden = true;
      if (info.rehearsal) el("intro").textContent = "Use test notes only. Ctrl+C in the terminal deletes this rehearsal.";
      desk.update(app, action === "rehearse");
    }
  }
}

const loading = setTimeout(() => {
  el("loading").append(placeholders("apps"));
}, 150);
try {
  const key = location.hash.slice(1);
  const handoff = key.startsWith("engine=") ? key.slice(7) : undefined;
  const url = new URL(location.href);
  const here = url.searchParams.has("here");
  url.searchParams.delete("here");
  url.searchParams.delete("computer");
  history.replaceState(null, "", url.pathname + url.search);
  if (key && handoff === undefined) {
    const login = await fetch("/signin", { method: "POST", headers: { authorization: `Bearer ${key}` } });
    if (!login.ok) throw new CallError("signed_out", "Sign-in failed.");
  }
  info = await call<typeof info>("base.info");
  let connected = true;
  if (info.station && location.protocol === "https:") {
    if (handoff !== undefined) connected = (!!handoff && selectComputer(info.station, handoff)) || await connectEngine(handoff);
    else if (here && key) remember(info.station);
    else connected = selectComputer(info.station);
  }
  if (!connected) {
    el("home").querySelector(".t-page-title")!.textContent = "Set up this computer";
    el("inventory").append(firstComputer());
  } else {
    if (computer) info = await call<typeof info>("base.info");
    await show();
  }
} catch (error) {
  errorMessage(error);
  if (computer) el("inventory").append(button("Try again", () => location.reload()), button("Forget this computer", forget));
  if (error instanceof CallError && error.code === "signed_out" && location.protocol === "https:") {
    el("home").querySelector(".t-page-title")!.textContent = "Set up this computer";
    message.textContent = "";
    el("inventory").append(firstComputer());
    if (!/Mac/i.test(navigator.platform)) {
      const extra = node("details");
      extra.append(node("summary", "", "Signing in on a second PC?"), settingsGroup("Sign in to Base", [
        detail("On the PC hosting Base, open PowerShell in the Base program folder.", '".\\base.cmd station link"', { copy: ".\\base.cmd station link" }),
      ], "Open the private link in this browser within five minutes, then choose Open Base in the engine again."));
      el("inventory").append(extra);
    }
  }
} finally {
  clearTimeout(loading);
  el("loading").remove();
  el("inventory").hidden = false;
}

async function show() {
  el("mode").textContent = info.station ?? (info.development ? "Source" : info.rehearsal ? "Rehearsal" : info.preview ? "Preview" : info.trial ? "Manage" : "Read only");
  el("mode").hidden = false;
  if (info.removed) {
    el("mode").textContent = "Uninstalled";
    el("intro").textContent = info.rehearsal ? "Trial removed. Closing this rehearsal deletes the temporary folders."
      : "The app was stopped and unregistered. Its checkout was not changed. Close the Manage terminal.";
    const kept = [];
    if (info.removed.home) kept.push(detail("App home", info.removed.home, {
      copy: info.removed.home, help: "The app's settings, data and logs were not removed.",
    }));
    if (info.removed.backupFolder) kept.push(detail("Backup folder", info.removed.backupFolder, {
      copy: info.removed.backupFolder, help: "Any backups you made remain here.",
    }));
    el("inventory").append(settingsGroup("Retained locations", kept));
  } else await connect();
}

async function connect() {
  const apps = info.development ? [await call<Summary>("app.status", { id: info.development })]
    : info.trial ? [] : await call<Summary[]>("app.list");
  desk = workspace(apps, { overview, installation, backups: backupsPage, perform }, !!info.rehearsal, info.development,
    info.station ? { name: info.station, home: info.home } : undefined);
  if (info.station) {
    el("intro").textContent = "Install from GitHub or choose an app to manage.";
    return;
  }
  if (info.preview || info.trial) {
    el("intro").textContent = info.preview ? "This local preview is temporary. Press Ctrl+C in its terminal to delete the app and backups."
      : `Managing ${info.trial} only. Closing Base leaves the app and its data on this computer.`;
    const selected = info.trial ?? apps[0]?.id;
    if (!selected) throw new CallError("empty", "No preview app is registered.");
    if (info.rehearsal === "ready") {
      el("intro").textContent = "Try installing and updating an app on this computer. Ctrl+C in the terminal deletes this rehearsal.";
      el("rehearsal").append(detail("Temporary Base home", info.home, { copy: info.home }));
      el("rehearsal").hidden = false;
      const install = el("install");
      install.onclick = () => perform(selected, "rehearse", install, { confirm: true });
    } else await perform(selected, "health");
  } else {
    el("intro").textContent = info.development ? "Source controls are enabled for this checkout only. Installed code will not change."
      : "Choose an app to inspect its recorded installation. Check local sources to compare branches with their last fetched upstream.";
  }
}
