import { ask, askText, drawPager, type Frame, icon, settingsGroup, toast } from "tofu";
import { call, CallError } from "../../../src/web/client.ts";
import type { Locations } from "../locations.ts";
import type { Issue, Live, Source } from "../source.ts";
import { detail, locationGroups } from "./locations.ts";
import { button, chip, load, node, table } from "./ui.ts";

export function link(title: string, repository: string, path = "") {
  const a = node("a", "", title);
  a.href = `https://github.com/${repository}${path}`;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = "Open on GitHub in a new tab";
  a.append(icon("external-link", 14));
  return a;
}

function sync(counts: Live["comparison"]) {
  if (!counts) return chip("Unknown");
  const { ahead, behind } = counts;
  if (!ahead && !behind) return chip("Up to date", "ok");
  return chip([ahead && behind && "Diverged", ahead && `${ahead} ahead`, behind && `${behind} behind`].filter(Boolean).join(" · "), "warn");
}

function current(s: Source) {
  return s.branches.find(b => b.name === s.trees[0]?.branch);
}

function totals(s: Source) {
  const n = s.trees.filter(tree => !tree.main).length;
  return `${s.branches.length} local ${s.branches.length === 1 ? "branch" : "branches"} · ${n} additional worktree${n === 1 ? "" : "s"}`;
}

function edits(count: number | null) {
  return count === null ? chip("Unavailable") : count ? chip(`${count} local change${count === 1 ? "" : "s"}`, "warn") : chip("Clean", "ok");
}

export async function sourceSummary(id: string) {
  const s = await call<Source>("app.source", { id });
  const branch = current(s);
  const line = node("div", "t-cluster");
  line.append(edits(s.trees[0]!.changes), branch?.upstream ? sync(branch.comparison) : chip("No upstream"));
  return [line, node("small", "t-muted", totals(s)), node("small", "t-muted", branch?.upstream ? `Local tracking: ${branch.upstream}` : "Not compared")];
}

function issueLinks(branch: Source["branches"][number], repository: string | null) {
  return branch.issues.map(n => repository ? link(`#${n}`, repository, `/issues/${n}`) : chip(`#${n}`));
}

function comparison(id: string, s: Source) {
  const branch = current(s);
  const repository = s.repository;
  const row = detail("GitHub", repository ? `Tracking: ${branch?.upstream ?? "no upstream"}` : "No supported GitHub origin");
  if (!repository) {
    row.append(chip("Not connected"));
    return row;
  }
  const main = row.querySelector(".t-row-main")!;
  main.prepend(link(repository, repository));
  const status = node("div", "t-cluster");
  main.append(status);
  if (!branch?.upstream?.startsWith("origin/")) return row;
  status.append(node("small", "t-muted", "Local tracking only"), sync(branch.comparison));
  const check = button("Check GitHub", async () => {
    check.disabled = true;
    check.setAttribute("aria-busy", "true");
    try {
      const live = await call<Live>("app.github", { id, repository });
      status.replaceChildren(live.comparison ? sync(live.comparison) : chip("Remote changed · fetch needed", "warn"),
        node("small", "t-muted", `${live.branch} · checked ${new Date(live.checked).toLocaleString()}`));
    } catch (error) {
      status.replaceChildren(node("small", "problem", error instanceof CallError ? error.message : "GitHub unavailable."));
    } finally {
      check.disabled = false;
      check.removeAttribute("aria-busy");
    }
  });
  main.append(check);
  return row;
}

function sourceActions(id: string, refresh: () => void, s: Source, github: boolean) {
  const main = s.trees[0]!;
  const base = current(s);
  const group = node("section", "t-stack");
  if (!base || base.name !== s.base) {
    group.append(node("p", "t-muted", "Switch the main clone to main or master locally to enable source controls."));
    return group;
  }
  const actions = node("div", "t-cluster");
  const message = node("div", "problem");
  message.role = "alert";
  const run = async (trigger: HTMLButtonElement, request: object, result: string) => {
    const buttons = group.querySelectorAll<HTMLButtonElement>("button:enabled");
    buttons.forEach(b => b.disabled = true);
    trigger.setAttribute("aria-busy", "true");
    try {
      await call("source.change", { request: { ...request, id, root: s.root, commit: base.commit, confirm: true } });
      toast(result);
      refresh();
    } catch (error) {
      message.textContent = error instanceof CallError ? error.message : "Git could not complete the operation.";
    } finally {
      trigger.removeAttribute("aria-busy");
      buttons.forEach(b => b.disabled = false);
    }
  };
  if (github && s.repository && base.upstream === `origin/${base.name}`) {
    const repository = s.repository;
    const fetch = button("Fetch", async () => {
      if (await ask({ title: `Fetch ${base.name} from ${repository}?`, body: `Refresh the tracking branch in ${s.root}. This does not change your files.`, ok: "Fetch" })) {
        await run(fetch, { action: "fetch", repository }, "Tracking branch refreshed.");
      }
    });
    const pull = button("Pull", async () => {
      if (await ask({ title: `Fast-forward ${base.name}?`,
        body: `Move ${s.root} to the last fetched commit ${base.upstreamCommit?.slice(0, 10)} from ${repository}. This changes source files only.`, ok: "Pull" })) {
        await run(pull, { action: "pull", repository, target: base.upstreamCommit }, "Source updated. Installed code is unchanged.");
      }
    });
    pull.disabled = main.changes !== 0 || !base.upstreamCommit || !base.comparison?.behind || !!base.comparison.ahead;
    actions.append(fetch, pull);
    group.append(node("small", "t-muted", "Fetch first. Pull is available for a clean main clone that is only behind."));
  }
  if (github) {
    if (actions.childElementCount) group.append(actions, message);
    return group;
  }
  const create = button("New worktree", async () => {
    const slug = await askText({ title: "New worktree", placeholder: "12-search", required: true,
      body: `Use an issue number and a short name. Base creates work/<name> from ${base.name} under ${s.root}-work.`, ok: "Create" });
    if (slug) await run(create, { action: "create", slug: slug.trim() }, "Worktree created.");
  });
  actions.append(create);
  group.append(actions, message);
  for (const b of s.branches) {
    const tree = s.trees.find(t => t.branch === b.name);
    if (!/^work\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(b.name) || !b.merged || b.comparison?.ahead || (b.upstream && !b.comparison) ||
      (tree && (tree.main || tree.installedFrom || tree.changes !== 0))) continue;
    const line = detail(b.name, tree?.path ?? `Included in ${base.name}`);
    const label = tree ? "Remove worktree" : "Delete branch";
    const remove = button(label, async () => {
      if (await ask({ title: `${label}?`, danger: true, ok: label,
        body: tree ? `Remove ${tree.path} and keep ${b.name}. Check that nobody is working there.`
          : `Delete local ${b.name} at ${b.commit.slice(0, 10)}. Nothing on GitHub will be deleted.` })) {
        await run(remove, { action: tree ? "remove" : "delete", path: tree?.path, branch: b.name, tip: b.commit },
          tree ? "Worktree removed. Branch retained." : "Local branch deleted.");
      }
    }, "quiet");
    line.append(remove);
    group.append(line);
  }
  return group;
}

export async function sourcePage(id: string, editable: boolean, remote: Set<string>, refresh: () => void) {
  const [s, report] = await Promise.all([call<Source>("app.source", { id }), call<Locations>("app.locations", { id })]);
  const panel = node("div", "t-stack");
  function draw() {
    const branch = current(s);
    const main = s.trees[0]!;
    const bar = node("div", "t-cluster heading");
    const tabs = node("div", "t-seg");
    const github = remote.has(id);
    for (const [name, online] of [["On this computer", false], ["GitHub", true]] as const) {
      const tab = button(name, () => {
        if (online === github) return;
        if (online) remote.add(id);
        else remote.delete(id);
        panel.replaceChildren(...draw());
      });
      tab.setAttribute("aria-pressed", String(online === github));
      tabs.append(tab);
    }
    bar.append(tabs, node("div", "t-spacer"), button("Refresh", refresh));
    const actions = editable ? sourceActions(id, refresh, s, github)
      : node("small", "t-muted", "To change this checkout, open Source.cmd and select its ID.");
    if (github) return [bar, settingsGroup("Repository", [comparison(id, s)],
      "Local tracking uses the last fetch. Checking GitHub does not pull code or update your installation."), actions];
    const latest = detail(branch?.subject || "Latest commit", [
      branch && new Date(branch.date).toLocaleString(),
      main.commit && `Commit ${main.commit.slice(0, 10)}`,
    ].filter(Boolean).join(" · "), { copy: main.commit, help: "A commit ID identifies a revision of the source, not an app version." });
    const head = detail("Checked-out branch", main.branch ?? "Unknown");
    head.append(edits(main.changes));
    const summary = settingsGroup(totals(s), [head, latest],
      "Local tracking uses the last fetch. Editing a checkout does not change the installed copy.");
    const branches = table("Local branches", ["Branch", "Latest commit", "Status"]);
    for (const b of s.branches) {
      const row = branches.tBodies[0]!.insertRow();
      const labels = node("div", "t-cluster");
      labels.append(node("strong", "", b.name), ...issueLinks(b, s.repository));
      row.insertCell().append(labels);
      const revision = row.insertCell();
      revision.append(node("div", "", b.subject), node("small", "t-muted", `${new Date(b.date).toLocaleDateString()} · Commit ${b.commit.slice(0, 10)}`));
      const state = node("div", "t-cluster");
      if (b.name === main.branch) state.append(chip("Main clone"));
      if (b.merged) state.append(chip(b.commit === branch?.commit ? `Same as ${s.base}` : `Merged into ${s.base}`, "ok"));
      if (b.commit === s.installed) state.append(chip("Installed commit"));
      if (b.upstream) state.append(sync(b.comparison), node("small", "t-muted", b.upstream));
      else state.append(chip("No upstream"));
      row.insertCell().append(state);
    }
    const review = s.branches.filter(b => b.merged && b.commit !== branch?.commit && !s.trees.some(t =>
      t.branch === b.name && (t.main || t.installedFrom || t.changes !== 0)));
    const locations = locationGroups(report, "development", path => {
      const tree = s.trees.find(t => !t.main && t.path === path);
      return tree && edits(tree.changes);
    });
    const sections = [bar, summary, node("h3", "t-section-title", "Local branches"), branches, ...locations];
    if (!editable) sections.push(settingsGroup("Cleanup review", review.map(b => detail(b.name, `Merged into local ${s.base}`)),
      review.length ? "Review these branches before removing anything. No files or branches have been deleted." : "No merged branches to review."));
    sections.push(node("h3", "t-section-title", "Source controls"), actions);
    return sections;
  }
  panel.append(...draw());
  return panel;
}

const sample: Issue[] = [
  { number: 12, title: "Search notes by text", labels: ["Feature"], state: "OPEN", updatedAt: "2026-01-03T12:00:00Z" },
  { number: 11, title: "Handle an empty note", labels: ["Bug"], state: "OPEN", updatedAt: "2026-01-02T12:00:00Z" },
  { number: 10, title: "Show the newest notes first", labels: ["Feature"], state: "CLOSED", updatedAt: "2026-01-01T12:00:00Z" },
];

export type Filters = { query: string; state: string; label: string; page: number };

export function issuesPage(id: string, frame: Frame, rehearsal: boolean, saved: Filters) {
  return load(frame, async () => {
    const { repository, branches } = await call<Source>("app.source", { id });
    if (!repository && !rehearsal) return [node("p", "t-muted", "No GitHub origin is connected to this checkout.")];
    const issues = repository ? await call<Issue[]>("app.issues", { id, repository }) : sample;
    const filters = node("div", "t-cluster filters");
    const search = node("input", "t-input");
    search.type = "search";
    search.value = saved.query;
    search.placeholder = "Search title, number, label or branch";
    search.setAttribute("aria-label", "Search issues");
    const state = node("select", "t-select");
    state.setAttribute("aria-label", "Issue state");
    for (const name of ["Open", "Closed", "All states"]) state.add(new Option(name, name === "All states" ? "" : name.toUpperCase()));
    state.value = saved.state;
    const label = node("select", "t-select");
    label.setAttribute("aria-label", "Issue label");
    label.add(new Option("All labels", ""));
    for (const name of [...new Set(issues.flatMap(issue => issue.labels))].sort()) label.add(new Option(name, name));
    if (issues.some(issue => issue.labels.includes(saved.label))) label.value = saved.label;
    filters.append(search, state, label, button("Refresh", () => frame.redraw()));
    const count = node("div", "t-muted");
    count.role = "status";
    const list = table("Issues", ["Issue", "State", "Updated"]);
    const pager = node("nav");
    const items = issues.map(issue => ({ ...issue, work: branches.filter(b => b.issues.includes(issue.number)).map(b => b.name) }));
    function draw(page = 1) {
      const query = search.value.trim().toLowerCase();
      const filtered = items.filter(item => (!state.value || item.state === state.value) && (!label.value || item.labels.includes(label.value)) &&
        [`#${item.number}`, item.title, ...item.labels, ...item.work].some(v => v.toLowerCase().includes(query)));
      const pages = Math.max(1, Math.ceil(filtered.length / 20));
      page = Math.min(page, pages);
      Object.assign(saved, { query: search.value, state: state.value, label: label.value, page });
      count.textContent = filtered.length ? `${filtered.length} of ${items.length} issues` : "No matching issues.";
      list.hidden = !filtered.length;
      const body = list.tBodies[0]!;
      body.replaceChildren();
      for (const item of filtered.slice((page - 1) * 20, page * 20)) {
        const row = body.insertRow();
        const text = `#${item.number} ${item.title}`;
        const cell = row.insertCell();
        cell.append(repository ? link(text, repository, `/issues/${item.number}`) : node("strong", "", text));
        cell.append(node("small", "t-muted", [...item.labels, ...item.work].join(" · ")));
        row.insertCell().append(item.state === "OPEN" ? chip("Open", "ok") : chip("Closed"));
        row.insertCell().textContent = new Date(item.updatedAt).toLocaleDateString();
      }
      pager.hidden = filtered.length <= 20;
      drawPager(pager, { page, pages, onPage: draw });
    }
    search.oninput = state.onchange = label.onchange = () => draw();
    draw(saved.page);
    const heading = repository ? link(`${repository} · View all on GitHub`, repository, "/issues")
      : node("p", "t-muted", "Sample issues for this rehearsal. No GitHub connection.");
    if (issues.length === 500) heading.append(" · Showing the latest 500");
    return [heading, filters, count, list, pager];
  });
}
