import { type IconName, settingsGroup } from "tofu";
import { call, CallError, computer } from "./client.ts";
import type { Locations } from "../locations.ts";

function iconButton(name: IconName, title: string) {
  const button = document.createElement("button");
  button.className = "t-btn quiet small icon";
  button.title = title;
  button.setAttribute("aria-label", title);
  const image = document.createElement("tofu-icon");
  image.setAttribute("name", name);
  button.append(image);
  return button;
}

type Detail = { copy?: string; help?: string; status?: string; tone?: "ok" | "warn" | "danger" | "muted" };

export function addHelp(heading: HTMLElement, main: HTMLElement, text: string) {
  const info = iconButton("info", text);
  const hint = document.createElement("span");
  hint.id = crypto.randomUUID();
  hint.className = "t-row-sub";
  hint.textContent = text;
  hint.hidden = true;
  info.setAttribute("aria-controls", hint.id);
  info.setAttribute("aria-expanded", "false");
  info.onclick = () => {
    hint.hidden = !hint.hidden;
    info.setAttribute("aria-expanded", String(!hint.hidden));
  };
  heading.append(info);
  main.append(hint);
  return hint;
}

export function detail(label: string, value: string, options: Detail = {}) {
  const row = document.createElement("div");
  row.className = "t-row detail";
  const main = document.createElement("div");
  main.className = "t-row-main";
  const heading = document.createElement("div");
  heading.className = "t-cluster";
  heading.textContent = label;
  main.append(heading);
  if (options.help) addHelp(heading, main, options.help);
  if (options.status) {
    const chip = document.createElement("span");
    chip.className = `t-chip ${options.tone ?? "muted"}`;
    chip.textContent = options.status;
    heading.append(chip);
  }
  const sub = document.createElement("span");
  sub.className = "t-row-sub value";
  sub.textContent = value;
  main.append(sub);
  row.append(main);
  if (options.copy) {
    const button = iconButton("copy", `Copy ${label}`);
    button.dataset.copy = options.copy;
    row.append(button);
  }
  return row;
}

function build(version?: string | null, commit?: string | null) {
  return [version ? `v${version}` : "Version unknown", commit?.slice(0, 12)].filter(Boolean).join(" / ");
}

const descriptions: Record<string, string> = {
  "Root folder": "The paths below start here. Copy always uses the full path.",
  "Main clone": "This is the primary Git checkout, not the copy Base runs.",
  "Worktree": "This separate checkout lets you develop a change without altering the main clone.",
  "Install source": "Base copied the installed commit from this checkout.",
  "Generated preview": "Base runs this temporary copy of the generated app.",
  "Installed code": "Base runs this copy, independently of the development folders.",
  "Rollback code": "This is the previous build, not a backup of your data.",
  "App home": "The app keeps its settings, data and logs here, separate from its code.",
  "Configuration": "This optional file overrides the app's default settings.",
  "State": "This folder holds the app's database and other data.",
  "Logs": "The app writes its own diagnostic logs here.",
  "Backups": "Base creates this folder when it saves the first backup.",
  "Base home": "Base stores its own settings and installation records here.",
  "Registry": "This file records the installations that Base knows about on this computer.",
};

function pathRow({ label, path, state, branch, commit }: Locations["files"][number], report: Locations, root?: string) {
  const { id, fileManager } = report;
  const row = detail(label, compactPath(path, root), {
    copy: path, help: descriptions[label.split(" / ")[0]!], status: state,
    tone: state === "present" ? "ok" : state === "missing" ? "muted" : "warn",
  });
  row.querySelector<HTMLElement>(".value")!.title = path;
  row.querySelector<HTMLElement>("[data-copy]")!.title = `Copy full path: ${path}`;
  if (branch || commit) {
    const git = document.createElement("span");
    git.className = "t-row-sub";
    git.textContent = [branch === "Detached HEAD" ? "No branch checked out" : branch && `Branch: ${branch}`,
      commit && `Commit: ${commit.slice(0, 10)}`].filter(Boolean).join(" · ");
    row.querySelector(".value")!.before(git);
  }
  if (state === "present" && fileManager && !computer && location.hostname === "127.0.0.1") {
    const open = iconButton("folder", `Open in ${fileManager}`);
    open.setAttribute("aria-label", `Open ${label} in ${fileManager}`);
    open.onclick = async () => {
      open.disabled = true;
      open.setAttribute("aria-busy", "true");
      row.querySelector('[role="alert"]')?.remove();
      try {
        await call("app.reveal", { id, path });
      } catch (error) {
        const alert = document.createElement("span");
        alert.setAttribute("role", "alert");
        alert.textContent = error instanceof CallError ? error.message : "Could not open this location.";
        row.querySelector(".t-row-main")!.append(alert);
      } finally {
        open.removeAttribute("aria-busy");
        open.disabled = false;
      }
    };
    row.append(open);
  }
  return row;
}

export function compactPath(path: string, root?: string) {
  if (!root) return path;
  const prefix = root + (root.startsWith("/") ? "/" : "\\");
  return path.startsWith(prefix) ? "." + path.slice(root.length) : path;
}

function sharedRoot(paths: string[]) {
  const first = paths[0];
  if (!first || paths.length < 2) return;
  const sep = first.startsWith("/") ? "/" : "\\";
  const parts = first.split(sep);
  parts.pop();
  while (parts.length > 1) {
    const root = parts.join(sep);
    if (paths.every(path => path.startsWith(root + sep))) return root;
    parts.pop();
  }
}

type Section = "installation" | "backups" | "development" | "base" | "all";
export function locationGroups(report: Locations, section: Section = "all", badge?: (path: string) => HTMLElement | undefined) {
  const groups: HTMLElement[] = [];
  function add(title: string, places: Locations["files"], compact = true) {
    if (!places.length) return;
    const root = compact ? sharedRoot(places.map(p => p.path)) : undefined;
    const rows = places.map(place => {
      const row = pathRow(place, report, root);
      const status = badge?.(place.path);
      if (status) row.querySelector(".t-cluster")!.append(status);
      return row;
    });
    if (root) rows.unshift(detail("Root folder", root, { copy: root, help: descriptions["Root folder"] }));
    groups.push(settingsGroup(title, rows));
  }
  const base = (p: Locations["files"][number]) => p.label === "Base home" || p.label === "Registry";
  if (section === "all" || section === "installation" || section === "backups") {
    const files = report.files.filter(p => !base(p) && (section === "all" || (p.label === "Backups") === (section === "backups")));
    add(section === "all" ? "Installation & backups" : section === "backups" ? "App data" : "Code & app home", files);
  }
  if (section === "all" || section === "development") add("Main clone & worktrees", report.development);
  if (section === "all" || section === "base") add("Base", report.files.filter(base), false);
  return groups;
}

export function buildGroup(report: Locations) {
  const { snapshot, runtime, previous, source, releases, development } = report;
  const preview = snapshot?.kind === "preview";
  const builds = [detail("Installed copy", preview ? "Not installed in this preview" :
    snapshot ? build(snapshot.version, snapshot.commit) : "Not recorded", {
    copy: preview ? undefined : snapshot?.commit ?? undefined, status: preview ? undefined : snapshot?.kind ?? undefined,
    help: "This is the build installed on this computer, even when the app is stopped.",
  })];
  if (preview) {
    builds.push(detail("Temporary preview", build(snapshot.version, snapshot.commit), {
      copy: snapshot.commit ?? undefined,
      help: "This generated app runs in a temporary folder until you close the preview.",
    }));
    if (snapshot.generatorCommit) builds.push(detail("Generator HEAD", snapshot.generatorCommit, {
      copy: snapshot.generatorCommit, help: "This is the Space Monkey checkout's commit when it generated the preview, not an app commit.",
    }));
  }
  if (source) {
    const entry = development.find(p => p.path === source.folder || p.label.endsWith(" / install source"));
    const available = entry?.state === "present" && entry.commit ? entry : undefined;
    builds.push(detail(entry?.label.startsWith("Main clone") ? "Available from main clone" : "Recorded checkout",
      available ? build(available.version, available.commit) : "Unavailable", {
        copy: available?.commit,
        status: available && snapshot?.commit ? available.commit === snapshot.commit ? "Same commit" : "Different commit" : undefined,
        help: "This is the committed code at the install source, not uncommitted edits or a published release.",
      }));
  }
  builds.push(detail("Last observed", runtime ? [
    runtime.state === "running" && build(runtime.version, runtime.commit), new Date(runtime.observedAt).toLocaleString(),
  ].filter(Boolean).join(" / ") : "Not checked", {
    status: runtime ? [runtime.state, runtime.health].filter(Boolean).join(" / ") : undefined,
    tone: runtime?.health === "healthy" ? "ok" : runtime?.health === "unhealthy" ? "danger" : "muted",
    help: "This is what Base found the last time it checked the app, not a live reading.",
  }));
  if (previous) builds.push(detail("Rollback available", build(previous.version, previous.commit), {
    copy: previous.commit, help: "You can switch back to this build without reverting your data.",
  }));
  if (!preview) {
    const tags = releases?.installedTags;
    builds.push(detail("Local tags on installed commit", tags ? tags.join(", ") || "None" : "Unknown",
      { help: "These local version tags name the exact commit installed here." }),
      detail("Latest local stable tag", releases ? releases.latest ?? "None" : "Unknown",
        { help: "This is the highest stable version in the clone, without checking online." }));
  }
  if (source) builds.push(detail("Source version at install", build(source.declaredVersion),
    { help: "The checkout's manifest can differ from the committed version Base installed." }));
  return settingsGroup("Builds", builds, preview ? "This preview is not an installation or a release." :
    "Editing a checkout or publishing a release does not update this computer. A trial stays a trial even if its commit has a tag.");
}
