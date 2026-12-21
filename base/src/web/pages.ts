import { Desk, Drawer, type Frame, pageRow, type PageLookup, type PageRef, settingsGroup } from "tofu";
import { call, CallError } from "../../../src/web/client.ts";
import type { Activity } from "../activity.ts";
import type { Locations } from "../locations.ts";
import type { Installation } from "../registry.ts";
import { detail, locationGroups } from "./locations.ts";
import { type Filters, issuesPage, sourcePage, sourceSummary } from "./source.ts";
import { button, chip, load, node, table } from "./ui.ts";

export type Summary = Pick<Installation, "id" | "name" | "snapshot" | "runtime" | "sourceOnly">;
const title = (name: string) => name[0]!.toUpperCase() + name.slice(1);

function activity(id: string) {
  return load(async () => {
    const events = await call<Activity[]>("app.logs", { id });
    const rows = events.map(({ at, action, result }) => {
      const row = detail(title(action), new Date(at).toLocaleString());
      row.append(chip(result.replaceAll("_", " "), ["healthy", "completed", "stopped"].includes(result) ? "muted" : "danger"));
      return row;
    });
    return [settingsGroup("Recent Base operations", rows, events.length ? "Newest first. Base keeps the last 50 operations." : "No activity yet.")];
  });
}

function recorded(row: Summary, frame: Frame) {
  const go = (kind: string) => frame.push({ kind, about: row.id });
  return settingsGroup("On this computer", [
    detail(row.sourceOnly ? "Source ID" : "Installation", row.id),
    detail("Installed build", build(row)),
    detail("Last observation", row.runtime ? `${row.runtime.state} · ${new Date(row.runtime.observedAt).toLocaleString()}` : "Not checked"),
    pageRow({ name: "Source", icon: "code", sub: "Clone, branches and worktrees" }, () => go("source")),
    pageRow({ name: "Issues", icon: "inbox", sub: "Search this app's GitHub issues" }, () => go("issues")),
    pageRow({ name: "Locations & versions", icon: "folder" }, () => go("locations")),
  ], row.sourceOnly ? "This checkout is connected without an installation." : "Use Manage to control a local trial.");
}

function build({ snapshot }: Summary) {
  return [snapshot?.kind, snapshot?.version && `v${snapshot.version}`, snapshot?.commit && `Commit ${snapshot.commit.slice(0, 10)}`]
    .filter(Boolean).join(" · ") || "Not installed";
}

export function workspace(initial: Summary[], controls: (app: Installation, frame: Frame) => HTMLElement, rehearsal: boolean, development?: string) {
  const home = document.getElementById("home")!;
  const inventory = document.getElementById("inventory")!;
  const rows = new Map(initial.map(row => [row.id, row]));
  const filters = new Map<string, Filters>();
  let selected: Installation | undefined;
  const pages: PageLookup = ({ kind, about }) => {
    if (kind === "apps") return { title: "Apps", icon: "home", draw: () => home };
    const row = about && rows.get(about);
    if (!row) return null;
    const { id, name } = row;
    const label = title(name);
    if (kind === "app") return { title: label, icon: "server", draw: frame =>
      selected?.id === id ? controls(selected, frame) : recorded(row, frame) };
    if (kind === "source") return { title: `${label} · Source`, icon: "code",
      draw: frame => sourcePage(id, frame, rehearsal, development === id || rehearsal) };
    if (kind === "issues") return { title: `${label} · Issues`, icon: "inbox", draw(frame) {
      const saved = filters.get(id) ?? { query: "", state: "OPEN", label: "", page: 1 };
      filters.set(id, saved);
      return issuesPage(id, frame, rehearsal, saved);
    } };
    if (kind === "locations") return { title: `${label} · Locations & versions`, icon: "folder",
      draw: () => load(async () => locationGroups(await call<Locations>("app.locations", { id }))) };
    if (kind === "activity" && selected?.id === id) return { title: `${label} · Activity`, icon: "activity", draw: () => activity(id) };
    return null;
  };
  const desk = new Desk({ element: document.getElementById("desk")!, pages, fixed: { kind: "apps" }, key: "base.desk" });
  const drawer = new Drawer({ pages, desk });
  document.getElementById("arrange")!.append(desk.arrangeButton());
  function open(ref: PageRef) {
    const existing = desk.isWide && desk.find(ref);
    if (existing) desk.flash(existing);
    else drawer.open([ref]);
  }
  function draw() {
    const apps = Map.groupBy(rows.values(), row => row.name);
    if (!apps.size) {
      inventory.textContent = rehearsal ? "" : "No apps recorded in this Base home.";
      return;
    }
    const list = table("Apps", ["App", "Installed build", "Last seen", "Source", "Pages"]);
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
        const actions = node("div", "t-cluster");
        if (row.snapshot?.kind !== "preview") {
          actions.append(button("Source", () => go("source")), button("Issues", () => go("issues")));
        }
        actions.append(button("Locations & versions", () => go("locations")));
        line.insertCell().append(actions);
        return async () => {
          if (row.snapshot?.kind === "preview") return;
          try { status.replaceChildren(...await sourceSummary(id)); }
          catch (error) { status.textContent = error instanceof CallError ? error.message : "Source unavailable."; }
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
  if (development) open({ kind: "source", about: development });
  return {
    update(app: Installation, show: boolean) {
      rows.set(app.id, app);
      selected = app;
      draw();
      const affected = (ref: PageRef) => ref.about === app.id && ref.kind !== "issues";
      desk.redraw(affected);
      if (drawer.frame?.top && affected(drawer.frame.top)) drawer.redraw();
      if (show) open({ kind: "app", about: app.id });
    },
  };
}
