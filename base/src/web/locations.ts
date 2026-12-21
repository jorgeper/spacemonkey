import { icon, settingsGroup, Sheet } from "tofu";
import type { Locations } from "../locations.ts";

const sheet = new Sheet({ tall: true });

export function detail(label: string, value: string, copy?: string) {
  const row = document.createElement("div");
  row.className = "t-row detail";
  const main = document.createElement("div");
  main.className = "t-row-main";
  main.textContent = label;
  const sub = document.createElement("span");
  sub.className = "t-row-sub";
  sub.textContent = value;
  main.append(sub);
  row.append(main);
  if (copy) {
    const button = document.createElement("button");
    button.className = "t-btn quiet icon";
    button.setAttribute("aria-label", `Copy ${label}`);
    button.dataset.copy = copy;
    button.append(icon("copy"));
    row.append(button);
  }
  return row;
}

function build(version?: string | null, commit?: string | null) {
  return [version ? `v${version}` : "Version unknown", commit].filter(Boolean).join(" / ");
}

function pathRow({ label, path, state, branch, commit }: Locations["files"][number]) {
  const description = [label, branch, commit?.slice(0, 10), state].filter(Boolean).join(" / ");
  return detail(description, path, path);
}

export function showLocations(report: Locations) {
  const { id, snapshot, runtime, previous, source, releases, development, files } = report;
  const preview = snapshot?.kind === "preview";
  const builds = [
    detail(preview ? "Temporary preview" : `Installed / ${snapshot?.kind ?? "unknown"}`,
      build(snapshot?.version, snapshot?.commit), snapshot?.commit ?? undefined),
    detail(runtime ? `Last observed / ${new Date(runtime.observedAt).toLocaleString()}` : "Last observed",
      !runtime ? "Not checked" : runtime.state === "stopped" ? "Stopped" :
        `Running / ${runtime.health ?? "health unknown"} / ${build(runtime.version, runtime.commit)}`),
  ];
  if (previous) builds.push(detail("Rollback available", build(previous.version, previous.commit), previous.commit));
  if (!preview) {
    const tags = releases?.installedTags;
    builds.push(detail("Local tags on installed commit", tags ? tags.join(", ") || "None" : "Unknown"),
      detail("Latest local stable tag", releases ? releases.latest ?? "None" : "Unknown"));
  }
  const code = development.map(pathRow);
  if (!code.length) code.push(detail("Source", preview ? "Generated here, without a clone or worktrees." : "Not recorded"));
  if (source) code.push(detail("Source version at install", build(source.declaredVersion)));
  if (source && !development.some(p => p.commit)) code.push(detail("Git", "Checkout information unavailable"));
  sheet.open({
    title: `${id} / Locations & versions`,
    draw: () => [
      settingsGroup("Builds", builds, preview ? "This preview is not an installation or a release." :
        "A release tag names a commit. Publishing it does not change this computer. A trial stays a trial even if its commit has a tag."),
      settingsGroup("Development", code, preview ? undefined :
        "Branches and commits are local Git records. Editing a checkout does not change the installed copy."),
      settingsGroup("On this computer", files.map(pathRow), preview
        ? "Closing the preview from its terminal removes all of these paths."
        : "Updating replaces code, not the app home. The backup folder is created on the first backup."),
    ],
  });
}
