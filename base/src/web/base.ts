import { ask, type Frame, getMotion, getTheme, setMotion, setTheme, Settings, settingsGroup, toast } from "tofu";
import { version } from "../../package.json";
import { call, CallError } from "../../../src/web/client.ts";
import type { Candidate } from "../maintenance.ts";
import type { Installation } from "../registry.ts";
import { detail } from "./locations.ts";
import { type Summary, workspace } from "./pages.ts";

const el = (id: string) => document.getElementById(id)!;
const controls = document.querySelector<HTMLTemplateElement>("#controls")!;
let desk: ReturnType<typeof workspace>;
const message = el("message");
const time = (value: string) => new Date(value).toLocaleTimeString();
let id: string;
let info: { home: string; preview: boolean; trial?: string; rehearsal?: "ready" | "installed"; development?: string };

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
        if (info) rows.push(detail("Base home", info.home, { copy: info.home }));
        return settingsGroup(`Space Monkey Base v${version}`, rows, el("intro").textContent ?? "");
      },
    },
  ] }],
});
el("settings").onclick = () => settings.open();

async function checkUpdate(button: HTMLButtonElement) {
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  let candidate: Candidate;
  try {
    candidate = await call<Candidate>("app.candidate", { id });
    message.textContent = "";
  } catch (error) {
    errorMessage(error);
    return;
  } finally {
    button.removeAttribute("aria-busy");
    button.disabled = false;
  }
  const { installed, commit, folder } = candidate;
  if (installed === commit) {
    toast("This trial already matches its checkout.");
    return;
  }
  if (await ask({
    title: `Update ${id} on this computer?`,
    body: `Switch from ${installed.slice(0, 12)} to ${commit.slice(0, 12)} from ${folder}. ` +
      "Base will back up the data and run the new code to check it, even if stopped. Only proceed if you trust this checkout.",
    ok: "Update trial",
  })) await perform("apply", button, { ...candidate, confirm: true });
}

function trialBuilds({ previous, snapshot }: Installation, el: (id: string) => HTMLElement) {
  el("builds").hidden = false;
  const update = el("update") as HTMLButtonElement;
  update.onclick = () => checkUpdate(update);
  const rollback = el("rollback");
  rollback.hidden = !previous;
  el("build-note").textContent = "Updates use the recorded checkout's committed files, not uncommitted edits." +
    (previous ? ` Previous build: v${previous.version} / ${previous.commit.slice(0, 12)}.` : "");
  if (previous) rollback.onclick = async () => {
    if (await ask({
      title: `Roll back ${id} on this computer?`,
      body: `Replace ${snapshot?.commit?.slice(0, 12)} with v${previous.version} / ${previous.commit.slice(0, 12)}. ` +
        "Base will back up the current data and run the previous build to check it. This does not restore older data.",
      ok: "Roll back",
    })) await perform("rollback", rollback, { commit: previous.commit, confirm: true });
  };
}

let diagnostics = "";

function display(app: Installation, frame: Frame) {
  const panel = document.importNode(controls.content, true).firstElementChild as HTMLElement;
  const el = (id: string) => panel.querySelector<HTMLElement>(`#${id}`)!;
  const open = panel.querySelector<HTMLAnchorElement>("#open")!;
  const page = panel.querySelector<HTMLAnchorElement>("#page")!;
  const template = panel.querySelector<HTMLTemplateElement>("#backup-row")!;
  el("preview-tip").hidden = !info.preview;
  el("diagnostics").textContent = diagnostics;
  for (const kind of ["source", "issues", "locations", "activity"]) {
    el(kind).onclick = () => frame.push({ kind, about: id });
  }
  el("source").hidden = el("issues").hidden = !app.source;
  for (const action of ["start", "restart", "stop", "backup", "health"]) {
    el(action).onclick = () => perform(action, el(action));
  }
  const { runtime, snapshot, backups } = app;
  const running = runtime?.state === "running";
  const healthy = running && runtime.health === "healthy";
  el("name").textContent = app.name[0]!.toUpperCase() + app.name.slice(1);
  el("version").textContent = [`v${snapshot?.version}`, snapshot?.kind, snapshot?.commit && `Commit ${snapshot.commit.slice(0, 10)}`].filter(Boolean).join(" · ");
  if (info.trial) trialBuilds(app, el);
  el("state").className = `t-chip ${healthy ? "ok" : running ? "danger" : "muted"}`;
  el("state").textContent = healthy ? "Running / Healthy" : running ? "Running / Unhealthy" : "Stopped";
  el("network").textContent = app.network === "local" ? "Local only" : app.network;
  const address = `http://127.0.0.1:${app.pagePort}/`;
  page.textContent = address;
  el("copy-address").dataset.copy = address;
  el("core").textContent = String(app.corePort);
  el("checked").textContent = runtime ? time(runtime.observedAt) : "Not checked";
  open.hidden = !healthy;
  for (const link of [open, page]) {
    if (healthy) link.href = address;
    else link.removeAttribute("href");
  }
  el("start").hidden = running;
  el("stop").hidden = el("restart").hidden = !running;
  const list = el("backups");
  el("folder").textContent = app.backupFolder ?? "";
  el("location").hidden = !app.backupFolder;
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
    path.textContent = path.title = item.folder ?? item.id;
    const copy = row.querySelector<HTMLElement>(".copy")!;
    if (item.folder) copy.dataset.copy = item.folder;
    else copy.hidden = true;
    const restore = row.querySelector<HTMLButtonElement>(".restore")!;
    if (info.trial && (item.commit !== snapshot?.commit || item.appVersion !== snapshot?.version)) {
      restore.disabled = true;
      restore.textContent = "Other build";
      restore.title = "Restore requires the same app version and commit as this backup.";
    }
    restore.onclick = async () => {
      if (await ask({
        title: `Restore ${id} on this computer from ${label.textContent}?`,
        body: "This replaces the current data. Base will save the replaced data as another backup first.",
        ok: "Restore", danger: true,
      })) await perform("restore", restore, { backup: item.id, confirm: true });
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

async function perform(action: string, trigger?: HTMLElement, params = {}) {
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
    if (action === "rollback") toast("Code rolled back. Your data is unchanged.");
    if (info.preview) {
      const findings = await call<{ message: string }[]>("app.diagnostics");
      diagnostics = findings.map((f) => f.message).join(" ");
    }
  } catch (error) {
    errorMessage(error);
    if (!app && error instanceof CallError && (info.trial || ["start_failed", "internal"].includes(error.code))) {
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
    if (app) {
      el("rehearsal").hidden = true;
      if (info.rehearsal) el("intro").textContent = "Use test notes only. Ctrl+C in the terminal deletes this rehearsal.";
      desk.update(app, action === "rehearse");
    }
  }
}

try {
  const key = location.hash.slice(1);
  if (key) {
    history.replaceState(null, "", location.pathname);
    const login = await fetch("/signin", { method: "POST", headers: { authorization: `Bearer ${key}` } });
    if (!login.ok) throw new CallError("signed_out", "Sign-in failed.");
  }
  info = await call<typeof info>("base.info");
  el("mode").textContent = info.development ? "Source" : info.rehearsal ? "Rehearsal" : info.preview ? "Preview" : info.trial ? "Manage trial" : "Read only";
  el("mode").hidden = false;
  const apps = info.development ? [await call<Summary>("app.status", { id: info.development })]
    : info.trial ? [] : await call<Summary[]>("app.list");
  desk = workspace(apps, display, !!info.rehearsal, info.development);
  if (info.preview || info.trial) {
    el("intro").textContent = info.preview ? "This local preview is temporary. Press Ctrl+C in its terminal to delete the app and backups."
      : `Managing ${info.trial} only. Closing Base leaves the trial and its data on this computer.`;
    const selected = info.trial ?? apps[0]?.id;
    if (!selected) throw new CallError("empty", "No preview app is registered.");
    id = selected;
    if (info.rehearsal === "ready") {
      el("intro").textContent = "Try installing and updating an app on this computer. Ctrl+C in the terminal deletes this rehearsal.";
      el("rehearsal").append(detail("Temporary Base home", info.home, { copy: info.home }));
      el("rehearsal").hidden = false;
      const install = el("install");
      install.onclick = () => perform("rehearse", install, { confirm: true });
    } else await perform("health");
  } else {
    el("intro").textContent = info.development ? "Source controls are enabled for this checkout only. Installed code will not change."
      : "Choose an app to inspect its recorded installation. Check local sources to compare branches with their last fetched upstream.";
  }
} catch (error) {
  errorMessage(error);
} finally {
  el("loading").hidden = true;
}
