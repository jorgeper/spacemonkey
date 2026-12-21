import { ask, toast } from "tofu";
import { call, CallError } from "../../../src/web/client.ts";
import type { Installation } from "../registry.ts";

const el = (id: string) => document.getElementById(id)!;
const open = document.querySelector<HTMLAnchorElement>("#open")!;
const message = el("message");
const time = (value: string) => new Date(value).toLocaleTimeString();
let id: string;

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
  el("page").textContent = String(app.pagePort);
  el("core").textContent = String(app.corePort);
  el("checked").textContent = runtime ? time(runtime.observedAt) : "Not checked";
  open.hidden = !healthy;
  if (healthy) open.href = `http://127.0.0.1:${app.pagePort}/`;
  else open.removeAttribute("href");
  el("start").hidden = running;
  el("stop").hidden = el("restart").hidden = !running;
  const list = el("backups");
  list.replaceChildren();
  if (!backups?.length) {
    const empty = document.createElement("p");
    empty.className = "t-muted";
    empty.textContent = "No backups yet.";
    list.append(empty);
  }
  for (const item of backups ?? []) {
    const row = document.createElement("div");
    row.className = "t-cluster";
    const label = document.createElement("span");
    label.textContent = new Date(item.createdAt).toLocaleString();
    const restore = document.createElement("button");
    restore.className = "t-btn small";
    restore.textContent = "Restore";
    restore.onclick = async () => {
      if (await ask({
        title: `Restore ${app.name} from ${label.textContent}?`,
        body: "This replaces the current data. Base will save the replaced data as another backup first.",
        ok: "Restore", danger: true,
      })) await perform("restore", { backup: item.id, confirm: true });
    };
    row.append(label, restore);
    list.append(row);
  }
}

function errorMessage(error: unknown) {
  message.setAttribute("role", "alert");
  message.textContent = error instanceof CallError && error.code !== "signed_out"
    ? error.message : "This browser is not signed in. Open the one-time link or start a new preview.";
}

async function perform(action: string, params = {}) {
  const buttons = document.querySelectorAll<HTMLButtonElement>("main button");
  buttons.forEach((button) => button.disabled = true);
  message.setAttribute("role", "status");
  message.textContent = "Working...";
  open.hidden = true;
  try {
    const app = await call<Installation>(`app.${action}`, { id, ...params });
    display(app);
    message.textContent = "";
    const findings = await call<{ message: string }[]>("app.diagnostics");
    el("diagnostics").textContent = findings.map((f) => f.message).join(" ");
    if (action === "restore") toast("Backup restored. Refresh the app tab.");
    if (action === "backup") toast("Backup saved.");
    if (action === "restart") toast("App restarted.");
  } catch (error) {
    errorMessage(error);
    if (error instanceof CallError && error.code === "start_failed") {
      try {
        display(await call<Installation>("app.status", { id }));
      } catch (statusError) {
        errorMessage(statusError);
      }
    }
  } finally {
    buttons.forEach((button) => button.disabled = false);
  }
}

try {
  const key = location.hash.slice(1);
  if (key) {
    history.replaceState(null, "", location.pathname);
    const login = await fetch("/signin", { method: "POST", headers: { authorization: `Bearer ${key}` } });
    if (!login.ok) throw new Error("Sign-in failed.");
  }
  const [app] = await call<{ id: string }[]>("app.list");
  if (!app) throw new CallError("empty", "No preview app is registered.");
  id = app.id;
  for (const action of ["start", "restart", "stop", "backup", "health"]) {
    el(action).onclick = () => perform(action);
  }
  await perform("health");
} catch (error) {
  errorMessage(error);
}
