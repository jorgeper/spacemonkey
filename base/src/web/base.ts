import { ask, getMotion, getTheme, setMotion, setTheme, Settings, settingsGroup, Sheet, toast } from "tofu";
import { version } from "../../package.json";
import { call, CallError } from "../../../src/web/client.ts";
import type { Activity } from "../activity.ts";
import type { Installation } from "../registry.ts";

const el = (id: string) => document.getElementById(id)!;
const open = document.querySelector<HTMLAnchorElement>("#open")!;
const page = document.querySelector<HTMLAnchorElement>("#page")!;
const template = document.querySelector<HTMLTemplateElement>("#backup-row")!;
const message = el("message");
const time = (value: string) => new Date(value).toLocaleTimeString();
let id: string;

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
        const address = document.createElement("div");
        address.className = "t-row";
        address.textContent = location.origin;
        return settingsGroup(`Space Monkey Base v${version} / Local preview`, [address],
          "Only the temporary app is managed here. Ctrl+C in the preview terminal removes the app and all its backups.");
      },
    },
  ] }],
});
el("settings").onclick = () => settings.open();

const activity = new Sheet();
const activityButton = document.querySelector<HTMLButtonElement>("#activity")!;
activityButton.onclick = async () => {
  activityButton.disabled = true;
  activityButton.setAttribute("aria-busy", "true");
  try {
    const events = await call<Activity[]>("app.logs", { id });
    activity.open({
      title: `${el("name").textContent} activity`,
      draw: () => settingsGroup("Recent Base operations", events.map(({ at, action, result }) => {
        const row = document.createElement("div");
        row.className = "t-row";
        const main = document.createElement("div");
        main.className = "t-row-main";
        main.textContent = action[0]!.toUpperCase() + action.slice(1);
        const when = document.createElement("time");
        when.className = "t-row-sub";
        when.dateTime = at;
        when.textContent = new Date(at).toLocaleString();
        main.append(when);
        const outcome = document.createElement("span");
        outcome.className = `t-chip ${["healthy", "completed", "stopped"].includes(result) ? "muted" : "danger"}`;
        outcome.textContent = result.replaceAll("_", " ");
        row.append(main, outcome);
        return row;
      }), events.length ? "Newest first. Base keeps the last 50 operations." : "No activity yet."),
    });
  } catch (error) {
    errorMessage(error);
  } finally {
    activityButton.removeAttribute("aria-busy");
    activityButton.disabled = false;
  }
};

function display(app: Installation) {
  const { runtime, snapshot, backups } = app;
  const running = runtime?.state === "running";
  const healthy = running && runtime.health === "healthy";
  el("app").hidden = false;
  el("name").textContent = app.name[0]!.toUpperCase() + app.name.slice(1);
  el("version").textContent = `v${snapshot?.version} / ${snapshot?.kind}`;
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
    const reason = item.reason === "before-restore" ? "Before restore" : "Manual";
    metadata.textContent = metadata.title = item.appVersion && item.formatVersion && item.reason
      ? `${reason} / v${item.appVersion} / Format ${item.formatVersion}` : "Version not recorded";
    const path = row.querySelector<HTMLElement>(".path")!;
    path.textContent = path.title = item.folder ?? item.id;
    const copy = row.querySelector<HTMLElement>(".copy")!;
    if (item.folder) copy.dataset.copy = item.folder;
    else copy.hidden = true;
    const restore = row.querySelector<HTMLButtonElement>(".restore")!;
    restore.onclick = async () => {
      if (await ask({
        title: `Restore ${app.name} from ${label.textContent}?`,
        body: "This replaces the current data. Base will save the replaced data as another backup first.",
        ok: "Restore", danger: true,
      })) await perform("restore", restore, { backup: item.id, confirm: true });
    };
    list.append(row);
  }
}

function errorMessage(error: unknown) {
  if (!(error instanceof CallError)) {
    message.textContent = "Base could not load the preview. Check the preview terminal and reload.";
  } else {
    message.textContent = error.code === "signed_out"
      ? "This browser is not signed in. Open the one-time link or start a new preview." : error.message;
  }
}

async function perform(action: string, trigger?: HTMLElement, params = {}) {
  const buttons = document.querySelectorAll<HTMLButtonElement>("main button");
  buttons.forEach((button) => button.disabled = true);
  trigger?.setAttribute("aria-busy", "true");
  open.inert = page.inert = true;
  let app: Installation | undefined;
  try {
    app = await call<Installation>(`app.${action}`, { id, ...params });
    message.textContent = "";
    if (action === "restore") toast("Backup restored. Refresh the app tab.");
    if (action === "backup") toast("Backup saved.");
    if (action === "restart") toast("App restarted.");
    const findings = await call<{ message: string }[]>("app.diagnostics");
    el("diagnostics").textContent = findings.map((f) => f.message).join(" ");
  } catch (error) {
    errorMessage(error);
    if (!app && error instanceof CallError && ["start_failed", "internal"].includes(error.code)) {
      try {
        app = await call<Installation>("app.status", { id });
      } catch (statusError) {
        errorMessage(statusError);
      }
    }
  } finally {
    open.inert = page.inert = false;
    trigger?.removeAttribute("aria-busy");
    buttons.forEach((button) => button.disabled = false);
    if (app) {
      display(app);
      if (action === "backup" || action === "restore") el("backups").scrollTop = 0;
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
  const [app] = await call<{ id: string }[]>("app.list");
  if (!app) throw new CallError("empty", "No preview app is registered.");
  id = app.id;
  for (const action of ["start", "restart", "stop", "backup", "health"]) {
    el(action).onclick = () => perform(action, el(action));
  }
  await perform("health");
} catch (error) {
  errorMessage(error);
} finally {
  el("loading").hidden = true;
}
