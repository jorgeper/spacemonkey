import { Desk, Drawer, type Frame, pageRow, type PageLookup, type PageRef, settingsGroup } from "tofu";
import { call, CallError, computer } from "./client.ts";
import type { Activity } from "../activity.ts";
import type { Locations } from "../locations.ts";
import type { Network } from "../network.ts";
import type { Installation } from "../registry.ts";
import { buildGroup, detail, locationGroups } from "./locations.ts";
import { addComputerPage, computerPage, libraryPage, packagePage, peersPage, setupPage } from "./library.ts";
import { admin, type Perform, releasePage } from "./management.ts";
import { networkPage } from "./network.ts";
import { type Filters, issuesPage, sourcePage, sourceSummary } from "./source.ts";
import { button, chip, load, loadError, node, skeleton, table } from "./ui.ts";

export type Summary = Pick<Installation, "id" | "name" | "snapshot" | "runtime" | "sourceOnly">;
const title = (name: string) => name[0]!.toUpperCase() + name.slice(1);

type Area = "Installation" | "Development" | "Backups" | "Network";
const sourceActions: Partial<Record<Activity["action"], string>> = {
  connect: "Connect checkout", fetch: "Fetch", pull: "Pull", create: "Create worktree",
  remove: "Remove worktree", delete: "Delete branch",
};

async function activity(id: string, frame: Frame, area?: Area) {
  try {
    const events = await call<Activity[]>("app.logs", { id });
    const rows = events.flatMap(({ at, action, result }) => {
      const source = sourceActions[action];
      const section = source ? "Development" : action === "backup" || action === "restore" ? "Backups" :
        action === "share" || action === "disconnect" ? "Network" : "Installation";
      if (area && area !== section) return [];
      const row = detail(source ?? title(action), new Date(at).toLocaleString(), { status: area ? undefined : section });
      row.append(chip(result.replaceAll("_", " "), ["healthy", "completed", "stopped"].includes(result) ? "muted" : "danger"));
      return [row];
    });
    const group = settingsGroup(area ? `${area} activity` : "All activity", rows,
      rows.length ? "Newest first. Base keeps the last 50 operations across this app." : "No recent activity.");
    group.classList.add("activity");
    return group;
  } catch (error) {
    return loadError(error, () => frame.redraw());
  }
}

function navigation(app: Installation, frame: Frame) {
  const go = (kind: string) => frame.push({ kind, about: app.id });
  const groups = [];
  if (!app.sourceOnly) groups.push(settingsGroup("On this computer", [
    pageRow({ name: "Installation", icon: "server", sub: "Code, app home, releases and rollback" }, () => go("installation")),
    pageRow({ name: "Network", icon: "link", sub: "Local, Tailscale and Dev Tunnel" }, () => go("network")),
    pageRow({ name: "Backups", icon: "archive", sub: "Save or restore app data", value: app.backups?.length.toString() }, () => go("backups")),
  ]));
  if (app.source) groups.push(settingsGroup("Development", [
    pageRow({ name: "Source", icon: "code", sub: "Main clone, worktrees and GitHub" }, () => go("source")),
    pageRow({ name: "Issues", icon: "inbox", sub: "Search and filter GitHub issues" }, () => go("issues")),
  ]));
  groups.push(settingsGroup(`Across ${title(app.name)}`, [
    pageRow({ name: "Locations", icon: "folder", sub: "All app paths in one place" }, () => go("locations")),
    pageRow({ name: "Activity", icon: "activity", sub: "Changes across the app" }, () => go("activity")),
  ]));
  if (!app.sourceOnly) groups.push(admin(app, "overview"));
  return groups;
}

function historyGroup(app: Installation) {
  const rows = (app.history ?? []).map(({ at, version, commit, kind, action }, index) => {
    const current = index === 0 && app.snapshot?.commit === commit && app.snapshot.kind === kind;
    const rollback = app.previous?.commit === commit && (app.previous.kind ?? "trial") === kind;
    const status = current ? "Current" : rollback ? "Rollback available" : "History only";
    return detail(`v${version} · ${commit.slice(0, 12)}`, `${title(kind)} · ${title(action)} · ${new Date(at).toLocaleString()}`,
      { copy: commit, status, tone: current ? "ok" : "muted" });
  });
  const group = settingsGroup("Installation history", rows, rows.length
    ? "Up to 50 completed installations, updates and rollbacks. Only the previous build is retained for rollback."
    : "No build changes recorded yet. Older installations may predate history.");
  group.classList.add("activity");
  return group;
}

function build({ snapshot }: Summary) {
  return [snapshot?.kind, snapshot?.version && `v${snapshot.version}`, snapshot?.commit && `Commit ${snapshot.commit.slice(0, 10)}`]
    .filter(Boolean).join(" · ") || "Not installed";
}

type Controls = {
  perform: (id: string, ...args: Parameters<Perform>) => Promise<void>;
  overview: (app: Installation, editable: boolean, routes?: Network) => HTMLElement;
  backups: (app: Installation, editable: boolean) => HTMLElement;
  installation: (app: Installation, editable: boolean) => { actions: HTMLElement; settings: HTMLElement };
};

export function workspace(initial: Summary[], controls: Controls, rehearsal: boolean, development?: string, station?: { name: string; home: string }) {
  const stationHome = station?.home;
  const home = document.getElementById("home")!;
  const inventory = document.getElementById("inventory")!;
  const rows = new Map(initial.map(row => [row.id, row]));
  const filters = new Map<string, Filters>();
  const remote = new Set<string>();
  let selected: Installation | undefined;
  function refresh(id: string) {
    const affected = (ref: PageRef) => ref.about === id && ref.kind !== "issues";
    desk.redraw(affected);
    if (drawer.frame?.top && affected(drawer.frame.top)) drawer.redraw();
  }
  const pages: PageLookup = ({ kind, about }) => {
    if (kind === "apps") return { title: "Apps", icon: "home", draw: () => home };
    if (stationHome && kind === "library") return { title: "Library", icon: "download", draw: libraryPage };
    if (stationHome && kind === "computer") return { title: "Development", icon: "code", draw: computerPage };
    if (station && !computer && kind === "peers") return { title: "Computers", icon: "monitor", draw: frame => peersPage(frame, station.name) };
    if (station && !computer && kind === "add-computer") return { title: "Add a Windows PC", icon: "monitor", draw: frame => addComputerPage(frame, station.name) };
    if (stationHome && kind === "package" && about) return { title: about, icon: "download",
      draw: frame => packagePage(frame, about, stationHome, app => {
        rows.set(app.id, app);
        draw();
        frame.push({ kind: "setup", about: app.id });
      }) };
    const row = about && rows.get(about);
    if (!row) return null;
    const { id, name } = row;
    const label = title(name);
    const editable = stationHome ? !row.sourceOnly && ["release", "trial"].includes(row.snapshot?.kind ?? "") : selected?.id === id;
    const perform: Perform = (...args) => controls.perform(id, ...args);
    const status = () => !stationHome && selected?.id === id ? selected : call<Installation>("app.status", { id });
    if (stationHome && kind === "setup") return { title: `${label} · Setup`, icon: "server",
      draw: frame => load(frame, async () => setupPage(frame, await status(), perform)) };
    const paths = () => call<Locations>("app.locations", { id });
    if (kind === "app") return { title: label, icon: "server", draw: frame => load(frame, async () => {
      const [app, routes] = await Promise.all([status(), editable && !rehearsal && row.snapshot?.kind !== "preview"
        ? call<Network>("app.network", { id, sessionOnly: true }) : undefined]);
      const setup = stationHome && app.repository ? [settingsGroup(undefined, [
        pageRow({ name: "Setup", icon: "server", sub: "Startup, network and development clone" }, () => frame.push({ kind: "setup", about: id })),
      ])] : [];
      return [controls.overview(app, editable, routes), ...setup, ...navigation(app, frame)];
    }) };
    if (!row.sourceOnly && (kind === "network" || kind === "local" || kind === "tailscale" || kind === "dev-tunnel")) {
      const title = { network: "Network", local: "Local", tailscale: "Tailscale", "dev-tunnel": "Dev Tunnel" }[kind];
      return { title: `${label} · ${title}`, icon: "link", draw: frame => load(frame, async () => {
        const [app, network, logs] = await Promise.all([status(), call<Network>("app.network", { id }), activity(id, frame, "Network")]);
        return [...networkPage(app, network, frame, kind, editable ? perform : undefined), logs];
      }) };
    }
    if (kind === "installation" && !row.sourceOnly) return { title: `${label} · Installation`, icon: "server", draw: frame => load(frame, async () => {
      const [app, report, logs] = await Promise.all([status(), paths(), activity(id, frame, "Installation")]);
      const { actions, settings } = controls.installation(app, editable);
      const releases = (app.source || app.repository) && app.snapshot?.kind !== "preview" ? [settingsGroup("Versions", [
        pageRow({ name: "Releases", icon: "download", sub: "Published packages, release notes and local trial" },
          () => frame.push({ kind: "releases", about: id })),
      ])] : [];
      const health = detail("Page health", app.runtime ? new Date(app.runtime.observedAt).toLocaleString() : "Not checked",
        { status: app.runtime?.health ?? app.runtime?.state ?? "Unknown", tone: app.runtime?.health === "unhealthy" ? "danger" : "muted" });
      if (editable) {
        const check = button("Check health", () => perform("health", check));
        health.append(check);
      }
      const diagnosis = settingsGroup("Diagnostics", [health], app.runtime?.health === "unhealthy" ?
        "Check the app logs below. Rollback changes code only. To recover data, use Backups." : undefined);
      diagnosis.classList.add("controls");
      return [buildGroup(report), actions, ...releases, diagnosis, ...locationGroups(report, "installation"), settings, admin(app, "diagnostics"),
        ...(app.snapshot?.kind === "preview" ? [] : [historyGroup(app)]), logs, ...locationGroups(report, "base")];
    }) };
    if (kind === "releases" && !row.sourceOnly) return { title: `${label} · Releases`, icon: "download", draw: frame => load(frame, async () => {
      const [app, report] = await Promise.all([status(), paths()]);
      const published = await releasePage(app, editable && !rehearsal ? perform : undefined);
      return [published, buildGroup(report), controls.installation(app, editable).actions, historyGroup(app), admin(app, "overview")];
    }) };
    if (kind === "backups" && !row.sourceOnly) return { title: `${label} · Backups`, icon: "archive", draw: frame => load(frame, async () => {
      const [app, report, logs] = await Promise.all([status(), paths(), activity(id, frame, "Backups")]);
      return [...locationGroups(report, "backups"), controls.backups(app, editable), admin(app, "data"), logs];
    }) };
    if (kind === "source") return { title: `${label} · Source`, icon: "code", draw: frame => load(frame, () =>
      Promise.all([
        sourcePage(id, development === id || rehearsal, remote, () => refresh(id)),
        activity(id, frame, "Development"),
      ])) };
    if (kind === "issues") return { title: `${label} · Issues`, icon: "inbox", draw(frame) {
      const saved = filters.get(id) ?? { query: "", state: "OPEN", label: "", page: 1 };
      filters.set(id, saved);
      return issuesPage(id, frame, rehearsal, saved);
    } };
    if (kind === "locations") return { title: `${label} · Locations`, icon: "folder",
      draw: frame => load(frame, async () => locationGroups(await paths())) };
    if (kind === "activity") return { title: `${label} · Activity`, icon: "activity",
      draw: frame => load(frame, async () => {
        const [app, logs] = await Promise.all([status(), activity(id, frame)]);
        return app.sourceOnly ? [logs] : [logs, admin(app, "audit")];
      }) };
    return null;
  };
  const desk = new Desk({ element: document.getElementById("desk")!, pages, fixed: { kind: "apps" }, key: computer ? `base.desk.${computer}` : "base.desk" });
  const drawer = new Drawer({ pages, desk });
  document.getElementById("arrange")!.append(desk.arrangeButton());
  function open(ref: PageRef) {
    const existing = desk.isWide && desk.find(ref);
    if (existing) desk.flash(existing);
    else drawer.open([ref]);
  }
  if (station) {
    home.querySelector(".t-page-title")!.textContent = `Apps on ${station.name}`;
    inventory.before(settingsGroup(computer ?? "Base", [
      ...(!computer ? [pageRow({ name: "Computers", icon: "monitor", sub: "See where apps run or add a Windows PC" }, () => open({ kind: "peers" }))] : []),
      pageRow({ name: "Library", icon: "download", sub: "Find and install apps from GitHub" }, () => open({ kind: "library" })),
      pageRow({ name: "Development", icon: "code", sub: "Source folder and new projects" }, () => open({ kind: "computer" })),
    ]));
  }
  function draw() {
    const apps = Map.groupBy(rows.values(), row => row.name);
    if (!apps.size) {
      inventory.textContent = rehearsal ? "" : "No apps recorded in this Base home.";
      return;
    }
    const list = table("Apps", ["App", "Installed build", "Last seen", "Source"]);
    const checks: (() => Promise<void>)[] = [];
    for (const [name, entries] of apps) {
      const choose = node("select", "t-select");
      choose.setAttribute("aria-label", `${name} installation`);
      for (const item of entries) choose.add(new Option(item.id, item.id));
      const line = list.tBodies[0]!.insertRow();
      function show(row: Summary) {
        const { id, runtime } = row;
        const go = (kind: string) => open({ kind, about: id });
        line.replaceChildren();
        const app = line.insertCell();
        app.append(button(title(name), () => go("app"), "quiet"));
        if (entries.length > 1) app.append(choose);
        else if (id !== name) app.append(node("small", "t-muted", id));
        line.insertCell().textContent = build(row);
        line.insertCell().append(chip(row.sourceOnly ? "Source only" : runtime?.health ?? runtime?.state ?? "Unknown",
          runtime?.health === "healthy" ? "ok" : runtime?.health === "unhealthy" ? "danger" : "muted"));
        const status = line.insertCell();
        status.textContent = row.snapshot?.kind === "preview" ? "Generated preview" : "Not checked";
        return async () => {
          if (row.snapshot?.kind === "preview") return;
          status.setAttribute("aria-busy", "true");
          const delay = setTimeout(() => status.replaceChildren(skeleton("7rem")), 150);
          try { status.replaceChildren(...await sourceSummary(id)); }
          catch (error) { status.textContent = error instanceof CallError ? error.message : "Source unavailable."; }
          finally { clearTimeout(delay); status.removeAttribute("aria-busy"); }
        };
      }
      let check = show(entries[0]!);
      choose.onchange = () => { check = show(rows.get(choose.value)!); };
      checks.push(() => check());
    }
    const bar = node("div", "t-cluster heading");
    bar.append(node("h2", "", `${apps.size} ${apps.size === 1 ? "app" : "apps"}`), node("div", "t-spacer"));
    if (selected?.snapshot?.kind !== "preview") {
      const refresh = button("Check local sources", async () => {
        refresh.disabled = true;
        refresh.setAttribute("aria-busy", "true");
        try { for (const check of checks) await check(); }
        finally { refresh.disabled = false; refresh.removeAttribute("aria-busy"); }
      });
      bar.append(refresh);
    }
    inventory.replaceChildren(bar, list);
  }
  draw();
  if (development) drawer.open([{ kind: "app", about: development }, { kind: "source", about: development }]);
  return {
    update(app: Installation, show: boolean) {
      rows.set(app.id, app);
      selected = app;
      draw();
      refresh(app.id);
      if (show) open({ kind: "app", about: app.id });
    },
  };
}
