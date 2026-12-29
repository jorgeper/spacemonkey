/** Administration, as the browser runs it: who can do what, the apps connected to this one, and this app itself.
 *
 *  All it shows comes from `admin.inspect` and all it changes goes through `admin.change`, where the core checks who
 *  is asking. The open page is in the address after `#`, so Back works and a link can lead to one. Built once and
 *  served as `/admin.js` by `admin-page.ts`. It is laid out by classes, since its page allows no style written in it. */

import { ask, askText, during, icon, type IconName, initials, settingsGroup, toast } from "tofu";

type Role = { name: string; actions: string; builtin: number };
type Resource = { id: string; label: string; members?: string[]; myRoles: string[] };
type Client = { id: string; redirect: string; limits: string };
type Grant = { id: string; subject: string; client: string; limits: string; used: number | null; revoked: number };
type Row = { time: number; actor: string; app: string | null; operation: string; target: string; reason: string };
type Method = {
  name: string; cli: string; about: string; changes: boolean; who: string[]; actions: string[];
  tool?: string; remote: boolean; input: unknown; output: unknown;
};
type Data = {
  service: string; title: string; version?: string; kit: string; look?: string; build: string; network: string;
  actor: string; administrator: string; provider: string; storage: string; backup: string; origin?: string;
  resourcePath?: string; manage?: string; singleOwner?: boolean; creatorRoles: string[];
  names: Record<string, string>; resources: Resource[]; methods: Method[];
  routes: { path: string; action?: string; restriction?: string }[];
  actions: { id: string; label: string; methods: string[] }[];
  roles: Role[]; assignments: { subject: string; role: string; resource: string }[];
  clients: Client[]; grants: Grant[]; audit: Row[];
};
type View = { title: string; does?: HTMLElement[]; body: Node[] };
type Page = { key: string; name: string; icon: IconName; holds?: string; draw: (id?: string) => View | undefined };
type Request = { op: string; name: string } & Record<string, unknown>;

const main = document.querySelector("main")!;
let data: Data;

// ---------- Asking the core ----------

/** The address is relative: an app can be served under a path of its own. */
async function rpc<T>(method: string, params = {}): Promise<T> {
  const res = await fetch("./rpc", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method, params }) }).catch(() => null);
  const said = await res?.json().catch(() => null);
  if (!said) throw Error("The app did not answer. Check that it is running, then try again.");
  if (!said.ok) throw Error(said.error.message);
  return said.result;
}

let reads = 0;
/** Reads everything again. Of several at once, only the one that was asked last counts. */
async function read(): Promise<void> {
  const mine = ++reads;
  const got = await rpc<Data>("admin.inspect");
  if (mine === reads) data = got;
}

/** Some of a change was made and the rest was not. */
class Partly extends Error {}

/** Makes the changes one after another, then reads what is so now. */
async function send(...requests: Request[]): Promise<void> {
  let made = 0;
  try {
    for (const request of requests) {
      await rpc("admin.change", { request: JSON.stringify(request) });
      made++;
    }
  } catch (error) {
    if (!made) throw error;
    await read().catch(() => {});
    throw new Partly((error as Error).message);
  }
  await read().catch(() => {
    throw new Partly("Saved, but this page could not be read again. Reload it.");
  });
}

/** Does a change that was asked for on the page itself, and shows it. `undo` puts the control back when it fails. */
function act(on: HTMLElement, requests: Request[], said: string, then?: { go?: string; undo?: () => void }) {
  during(send(...requests), { on }).settled.then(
    () => show(said, then?.go),
    (error) => {
      if (!(error instanceof Partly)) return then?.undo?.();
      draw();
      toast(error.message, { tone: "bad" });
    },
  );
}

function show(said: string, go?: string) {
  if (go !== undefined && location.hash !== go) location.hash = go;
  else draw();
  toast(said);
}

// ---------- Words ----------

const subjectOf = (id: string) => (/^(agent|person):/.test(id) ? id : "person:" + id);
const loginOf = (subject: string) => subject.replace(/^(agent|person):/, "");
const isAgent = (subject: string) => subject.startsWith("agent:");
const isMe = (subject: string) => subject === data.actor;
const isAdministrator = (subject: string) => !!data.administrator && subject === "person:" + data.administrator;
const nameOf = (subject: string) => (subject === "owner" ? "The owner" : (isAgent(subject) ? undefined : data.names[loginOf(subject)]) ?? loginOf(subject));
const resourceOf = (id: string) => data.resources.find((r) => r.id === id);
const labelOf = (id: string) => resourceOf(id)?.label ?? id;
const lower = (words: string) => (/^[A-Z][a-z ]/.test(words) ? words[0]!.toLowerCase() + words.slice(1) : words);
const list = (words: string[]) => words.map((w, i) => (i ? lower(w) : w)).join(", ");
const mayWords = (actions: string[]) => list(actions.map((id) => data.actions.find((a) => a.id === id)?.label ?? id));
const actionsOf = (role: Role | undefined): string[] => (role ? JSON.parse(role.actions) : []);
const roleOf = (name: string) => data.roles.find((r) => r.name === name);
const limitsOf = (x: { limits: string }): { actions: string[]; resources: string[] } => JSON.parse(x.limits);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const and = (words: string[]) => words.join(", ").replace(/, ([^,]*)$/, " and $1");

function when(time: number): string {
  const at = new Date(time);
  const clock = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return clock;
  if (days === 1) return "Yesterday " + clock;
  const year = at.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return at.toLocaleDateString([], { day: "numeric", month: "short", year }) + " " + clock;
}

// ---------- Parts ----------

type Child = Node | string | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.filter((c): c is Node | string => !!c));
  return node;
}

function button(words: string, cls: string, press: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const node = el("button", `t-btn ${cls}`, words);
  node.type = "button";
  node.addEventListener("click", () => press(node));
  return node;
}

const chip = (words: string, tone = "muted") => el("span", `t-chip ${tone}`, words);
const note = (...words: Child[]) => el("p", "adm-note", ...words);
const to = (key: string, id?: string) => "#" + key + (id === undefined ? "" : "/" + encodeURIComponent(id));

function face(subject: string): HTMLElement {
  return isAgent(subject) ? el("span", "t-tile muted", icon("terminal")) : el("span", "t-avatar", initials(nameOf(subject)));
}

/** A thing in a list, which opens its own page. */
function item(href: string, title: Child, sub: string, end?: Child, lead?: Node): HTMLElement {
  const link = el("a", "t-item", lead && el("span", "t-item-lead", lead),
    el("span", "t-item-main", el("span", "t-item-title", title), sub && el("span", "t-item-sub", sub)),
    el("span", "t-item-end", end, el("span", "t-chev")));
  link.href = href;
  return el("li", "", link);
}

function items(title: string, rows: Node[]): HTMLElement {
  return el("section", "t-group", title && el("h3", "t-group-title", title), el("ul", "t-list", ...rows));
}

function row(title: string, sub: string, ...rest: Child[]): HTMLElement {
  return el("div", "t-row", el("span", "t-row-main", el("span", "", title), sub && el("span", "t-row-sub", sub)), ...rest);
}

const nothing = (words: string) => el("div", "t-row", el("span", "t-row-main t-muted", words));

/** A row that does something at the foot of a page, such as removing what the page is about. */
function risk(words: string, foot: string, press: (row: HTMLElement) => void): HTMLElement {
  const node = el("button", "t-row danger", el("span", "t-row-main", words));
  node.type = "button";
  node.addEventListener("click", () => press(node));
  return settingsGroup(undefined, [node], foot);
}

function details(title: string | undefined, rows: ([string, string, string?] | false | undefined)[], foot?: string): HTMLElement {
  const box = el("dl", "t-details", ...rows.filter((r) => !!r).map(([name, value, cls]) =>
    el("div", "", el("dt", "", name), el("dd", cls ?? "", value))));
  return settingsGroup(title, [box], foot);
}

// ---------- Dialogs ----------

function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  return el("label", "t-field", el("span", "t-label", label), control, hint && el("span", "t-hint", hint));
}

function input(value = "", placeholder = ""): HTMLInputElement {
  const node = el("input", "t-input");
  Object.assign(node, { value, placeholder, required: true, maxLength: 160, autocomplete: "off", autocapitalize: "off", spellcheck: false });
  return node;
}

function select(options: [value: string, words: string][], value?: string, cls = ""): HTMLSelectElement {
  const node = el("select", `t-select ${cls}`);
  choices(node, options, value);
  return node;
}

function choices(node: HTMLSelectElement, options: [string, string][], value?: string) {
  node.replaceChildren(...options.map(([v, words]) => new Option(words, v)));
  if (value !== undefined && options.some(([v]) => v === value)) node.value = value;
}

function ticks(label: string, options: [value: string, words: string][], on: string[] = []) {
  const boxes = options.map(([value]) => Object.assign(el("input"), { type: "checkbox", value, checked: on.includes(value) }));
  const node = el("div", "adm-ticks", el("span", "t-label", label), ...options.map(([, words], i) => el("label", "t-check", boxes[i], words)));
  node.role = "group";
  node.ariaLabel = label;
  return { node, values: () => boxes.filter((b) => b.checked).map((b) => b.value) };
}

/** Asks for several things at once. `run` does it and says what was done, and where to go then. Without one there is
 *  nothing to answer. A failure is said in the dialog, which stays open with what was typed. */
function dialog(title: string, body: Node[], ok: string, run?: () => Promise<{ said: string; go?: string }>): HTMLButtonElement {
  const box = el("dialog", "t-dialog adm-dialog");
  const yes = el("button", "t-btn primary", ok);
  const form = el("form", "", el("h2", "t-dialog-title", title), ...body,
    el("div", "t-dialog-acts", run && button("Cancel", "", () => box.close()), yes));
  box.append(form);
  box.ariaLabel = title;
  let busy = false;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!run) return box.close();
    if (busy) return;
    busy = true;
    during(run(), { on: yes }).settled.then(
      ({ said, go }) => {
        box.close();
        show(said, go);
      },
      (error) => {
        busy = false;
        if (error instanceof Partly) draw();
      },
    );
  });
  box.addEventListener("close", () => box.remove());
  document.body.append(box);
  box.showModal();
  (form.querySelector<HTMLElement>("input:not([type=checkbox]), select, input") ?? yes).focus();
  return yes;
}

function some(values: string[], words: string): string[] {
  if (!values.length) throw Error(words);
  return values;
}

// ---------- People ----------

const rolesHeld = (subject: string) => data.assignments.filter((x) => x.subject === subject);
const isMember = (r: Resource, subject: string) => !r.members || isAgent(subject) || r.members.includes(loginOf(subject));
/** The roles someone can be given on one thing. The administrator has only those the app lets them take there. */
const rolesFor = (subject: string, r: Resource) => {
  const held = rolesHeld(subject).filter((x) => x.resource === r.id).map((x) => x.role);
  return (isMe(subject) ? r.myRoles : data.roles.map((x) => x.name)).filter((name) => !held.includes(name));
};
const changesMembers = () => !!data.manage && !data.singleOwner;

function everyone(): string[] {
  const all = new Set<string>();
  if (data.administrator) all.add("person:" + data.administrator);
  for (const r of data.resources) for (const m of r.members ?? []) all.add(subjectOf(m));
  for (const x of data.assignments) all.add(x.subject);
  for (const g of data.grants) all.add(subjectOf(g.subject));
  return [...all].sort((a, b) => Number(isAdministrator(b)) - Number(isAdministrator(a)) || nameOf(a).localeCompare(nameOf(b)));
}

function personItem(subject: string): HTMLElement {
  const held = rolesHeld(subject);
  const member = data.resources.filter((r) => r.members?.includes(loginOf(subject)));
  const sub = held.length ? held.map((x) => `${x.role} in ${labelOf(x.resource)}`).join(", ")
    : isAdministrator(subject) ? "Runs Administration"
    : member.length && !isAgent(subject) ? `Member of ${member.map((r) => r.label).join(", ")}, with no role` : "No role";
  return item(to("people", subject), nameOf(subject), sub, isAdministrator(subject) && chip("Administrator", "accent"), face(subject));
}

function people(): View {
  const all = everyone(), agents = all.filter(isAgent);
  const other = el("button", "t-row add", el("span", "t-row-main", "Someone who is not in the list"));
  other.type = "button";
  other.addEventListener("click", async () => {
    const login = await askText({ title: "Whose access?", placeholder: "A login, or agent: and a name", ok: "Show", required: true });
    if (login?.trim()) location.hash = to("people", subjectOf(login.trim()));
  });
  return {
    title: "People",
    does: [button("Give access", "primary small", () => give())],
    body: [items("", all.filter((s) => !isAgent(s)).map(personItem)), agents.length ? items("Agents", agents.map(personItem)) : "", settingsGroup(undefined, [other])].filter((n): n is HTMLElement => !!n),
  };
}

function person(subject: string): View {
  const held = rolesHeld(subject), name = nameOf(subject), me = isMe(subject);
  const rows = held.map((x) => {
    const r = resourceOf(x.resource);
    const line = row(labelOf(x.resource), mayWords(actionsOf(roleOf(x.role))));
    line.classList.add("role");
    if (!r) {
      line.append(chip("No longer there"), x.role);
      return line;
    }
    if (!isMember(r, subject)) line.append(chip("Not a member", "warn"));
    if (me && !r.myRoles.includes(x.role)) {
      line.append(el("span", "t-row-value", x.role));
      return line;
    }
    const role = select([x.role, ...rolesFor(subject, r)].map((n) => [n, n]), x.role);
    role.ariaLabel = `Role in ${r.label}`;
    // The new one first, so that there is no moment with neither.
    role.addEventListener("change", () => act(role, [
      { op: "assign", subject, name: role.value, resources: [r.id] }, { op: "remove", subject, name: x.role, resources: [r.id] },
    ], `${name} is ${role.value} in ${r.label}.`, { undo: () => (role.value = x.role) }));
    line.append(role, button("Remove", "small quiet danger", (b) =>
      act(b, [{ op: "remove", subject, name: x.role, resources: [r.id] }], `${name} is no longer ${x.role} in ${r.label}.`)));
    return line;
  });
  const add = el("button", "t-row add", el("span", "t-row-glyph", icon("add")), el("span", "t-row-main", "Add a role"));
  add.type = "button";
  add.addEventListener("click", () => give(subject));
  const canAdd = data.resources.some((r) => rolesFor(subject, r).length);
  const bare = isAgent(subject) ? [] : data.resources.filter((r) => r.members?.includes(loginOf(subject)) && !held.some((x) => x.resource === r.id));
  const grants = shownGrants(data.grants.filter((g) => subjectOf(g.subject) === subject));
  const real = held.filter((x) => resourceOf(x.resource));
  return {
    title: name,
    does: data.resources.length ? [button("Check access", "small", (b) => checkAccess(subject, b))] : [],
    body: [
      ...(isAdministrator(subject) ? [note(chip("Administrator", "accent"))] : isAgent(subject) ? [note(chip("Agent"))] : []),
      ...(name !== loginOf(subject) ? [note(loginOf(subject))] : []),
      settingsGroup("Roles", [...(rows.length ? rows : [nothing("No role yet")]), ...(canAdd ? [add] : [])],
        me ? "You cannot give yourself a role" + (data.creatorRoles.length ? ", except on what you made for yourself here." : ".") : undefined),
      ...(bare.length ? [items("A member, with no role", bare.map((r) => data.manage ? item(to("resources", r.id), r.label, "") : el("li", "t-item", r.label)))] : []),
      ...(grants.length ? [settingsGroup("Apps they let in", grants.map((g) => grantRow(g, g.client)))] : []),
      ...(real.length && !me ? [risk("Remove all roles", "", async (on) => {
        if (!await ask({ title: `Remove all roles of ${name}?`, body: `They lose what these gave them: ${real.map((x) => `${x.role} in ${labelOf(x.resource)}`).join(", ")}.`, ok: "Remove", danger: true })) return;
        act(on, real.map((x) => ({ op: "remove", subject, name: x.role, resources: [x.resource] })), `${name} has no role now.`);
      })] : []),
    ],
  };
}

function give(subject?: string, resource?: string) {
  const who = input("", "ana@example.com");
  const known = el("datalist", "", ...everyone().filter((s) => !isMe(s)).map((s) => new Option("", isAgent(s) ? s : loginOf(s))));
  known.id = "adm-known";
  who.setAttribute("list", known.id);
  const places = data.resources.filter((r) => !subject || rolesFor(subject, r).length);
  const place = select(places.map((r) => [r.id, r.label]), resource);
  const role = select([]);
  const may = el("span", "t-hint"), said = el("p", "t-dialog-body");
  said.role = "status";
  const chosen = () => {
    const typed = who.value.trim();
    return { s: subject ?? (typed && subjectOf(typed)), r: resourceOf(place.value) };
  };
  /** Whether the role would do nothing until they are a member, which this can see to where the app's members are kept here. */
  const missing = (s: string, r: Resource) => !isMember(r, s);
  const update = () => {
    const { s, r } = chosen();
    if (!r) return;
    choices(role, (s ? rolesFor(s, r) : data.roles.map((x) => x.name)).map((n) => [n, n]), role.value);
    may.textContent = role.value ? mayWords(actionsOf(roleOf(role.value))) : "There is no other role to give here.";
    said.textContent = !s || !missing(s, r) ? ""
      : changesMembers() ? `${nameOf(s)} is not a member of ${r.label} yet. This makes them one.`
      : `${nameOf(s)} is not a member of ${r.label}, so the role does nothing until they are.`;
    said.hidden = !said.textContent;
    yes.disabled = !role.value;
  };
  for (const control of [who, place, role]) control.addEventListener("input", update);
  const roleField = field("Role", role);
  roleField.append(may);
  const yes = dialog(subject ? `Add a role for ${nameOf(subject)}` : "Give access", [
    ...(subject ? [] : [field("Who", who, "Their login, or agent: and an agent's name"), known]),
    field("In", place), roleField, said,
  ], subject ? "Add" : "Give access", async () => {
    const { s, r } = chosen();
    if (!s || !r) throw Error("Say who, and in what.");
    const join: Request[] = missing(s, r) && changesMembers() ? [{ op: "resource", name: r.id, members: [...r.members!, loginOf(s)] }] : [];
    const name = role.value;
    await send(...join, { op: "assign", subject: s, name, resources: [r.id] });
    return { said: `${nameOf(s)} is ${name} in ${r.label}.`, go: to("people", s) };
  });
  update();
}

/** What the core answers for someone, thing by thing: only where there is something they may do, or a role or a membership. */
function checkAccess(subject: string, on: HTMLElement) {
  type Answer = { id: string; action: string; allowed: boolean; reason: string };
  const work = rpc<Answer[]>("admin.change", { request: JSON.stringify({ op: "preview", name: subject, resources: data.resources.map((r) => r.id) }) });
  during(work, { on }).done((answers) => {
    const shown = data.resources.filter((r) => rolesHeld(subject).some((x) => x.resource === r.id) ||
      r.members?.includes(loginOf(subject)) || answers.some((x) => x.id === r.id && x.allowed));
    dialog(`What ${nameOf(subject)} can do`, shown.length ? shown.map((r) => {
      const lines = answers.filter((x) => x.id === r.id);
      const why = [...new Set(lines.filter((x) => !x.allowed).map((x) => refusal(x.reason)))];
      return el("div", "adm-ticks", el("span", "t-label", r.label),
        ...lines.map((x) => el("span", "adm-answer", mayWords([x.action]), x.allowed ? chip("Yes", "ok") : chip("No"))),
        why.length > 0 && el("span", "t-hint", `No: ${why.join("; ")}.`));
    }) : [el("p", "t-dialog-body", "Nothing: no role, and not a member of anything.")], "Done");
  });
}

// ---------- Roles ----------

function roles(): View {
  return {
    title: "Roles",
    does: [button("New role", "primary small", () => newRole())],
    body: data.roles.length ? [items("", data.roles.map((r) =>
      item(to("roles", r.name), r.name, mayWords(actionsOf(r)), r.builtin ? chip("Built in") : chip("Yours", "accent"))))]
      : [empty("No roles", "Make one to say what someone may do.")],
  };
}

function role(name: string): View | undefined {
  const r = roleOf(name);
  if (!r) return undefined;
  const holders = data.assignments.filter((x) => x.role === name);
  const mine = holders.some((x) => isMe(x.subject)), fixed = !!r.builtin || mine;
  const can = actionsOf(r);
  const switches = data.actions.map((a) => {
    const flip = el("input", "t-switch");
    flip.type = "checkbox";
    flip.checked = can.includes(a.id);
    flip.disabled = fixed;
    flip.addEventListener("change", () => {
      const actions = data.actions.map((x) => x.id).filter((id) => (id === a.id ? flip.checked : can.includes(id)));
      if (!actions.length) {
        flip.checked = true;
        return void toast("A role lets someone do at least one thing. Retire it instead.", { tone: "bad" });
      }
      act(flip, [{ op: "role", name, actions }], `Saved ${name}.`, { undo: () => (flip.checked = !flip.checked) });
    });
    return el("label", "t-row", el("span", "t-row-main", el("span", "", a.label), a.methods.length > 0 && el("span", "t-row-sub", a.methods.join(", "))), flip);
  });
  return {
    title: name,
    does: [button("Copy", "small", () => newRole(r))],
    body: [
      settingsGroup("What it lets someone do", switches, r.builtin ? "This role comes with the app. Copy it to make one you can change."
        : mine ? "You have this role yourself, so you cannot change it." : undefined),
      ...(holders.length ? [items("Who has it", holders.map((x) => item(to("people", x.subject), nameOf(x.subject), labelOf(x.resource), undefined, face(x.subject))))] : []),
      ...(fixed ? [] : [risk("Retire this role", holders.length ? "Whoever has it loses what it gave them." : "", async (on) => {
        const who = [...new Set(holders.map((x) => nameOf(x.subject)))];
        if (!await ask({ title: `Retire ${name}?`, body: who.length ? `${and(who)} ${who.length === 1 ? "loses" : "lose"} what it gave them.` : "Nobody has it.", ok: "Retire", danger: true })) return;
        act(on, [{ op: "retire", name }], `Retired ${name}.`, { go: "#roles" });
      })]),
    ],
  };
}

function newRole(from?: Role) {
  const name = input("", "Contributor");
  const may = ticks("Lets someone", data.actions.map((a) => [a.id, a.label]), actionsOf(from));
  dialog(from ? `Copy ${from.name}` : "New role", [field("Name", name), may.node], "Save", async () => {
    const called = name.value.trim();
    if (roleOf(called)) throw Error("There is already a role with this name.");
    await send({ op: "role", name: called, actions: some(may.values(), "Choose at least one thing it lets someone do.") });
    return { said: `Saved ${called}.`, go: to("roles", called) };
  });
}

// ---------- What roles are given on, where the app lets it be managed here ----------

function resources(): View {
  const title = data.manage!;
  return {
    title,
    does: [
      ...(data.creatorRoles.length ? [button("Create for me", "small", createForMe)] : []),
      button("New", "primary small", newResource),
    ],
    body: data.resources.length ? [items("", data.resources.map((r) =>
      item(to("resources", r.id), r.label, r.members ? count(r.members.length, "member", "members") : "")))]
      : [empty("Nothing here yet", "Press New to make the first one.")],
  };
}

function resource(id: string): View | undefined {
  const r = resourceOf(id);
  if (!r) return undefined;
  const line = (subject: string) => {
    const held = data.assignments.filter((x) => x.subject === subject && x.resource === id).map((x) => x.role);
    return item(to("people", subject), nameOf(subject), "", held.length ? held.join(", ") : chip("No role"), face(subject));
  };
  const members = (r.members ?? []).map(subjectOf);
  const outside = [...new Set(data.assignments.filter((x) => x.resource === id && !members.includes(x.subject)).map((x) => x.subject))];
  return {
    title: r.label,
    does: changesMembers() && r.members ? [button("Edit members", "small", () => editMembers(r))] : [],
    body: [
      members.length ? items("Members", members.map(line)) : settingsGroup("Members", [nothing(r.members ? "No members" : "The app does not say who they are")]),
      ...(outside.length ? [items(r.members ? "A role, and not a member" : "Who has a role", outside.map(line))] : []),
    ],
  };
}

const logins = (typed: string) => typed.split(",").map((x) => x.trim()).filter(Boolean);

/** The members to choose from. The administrator cannot be added here, only kept or taken out. */
function memberTicks(on: string[]) {
  const known = everyone().filter((s) => !isAgent(s) && (!isMe(s) || on.includes(loginOf(s)))).map(loginOf);
  const box = ticks("Members", known.map((login) => [login, nameOf("person:" + login)]), on);
  const more = input("", "ana@example.com");
  more.required = false;
  return {
    nodes: [...(known.length ? [box.node] : []), field(known.length ? "Someone else" : "Members", more, "Logins, with a comma between two")],
    values: () => [...new Set([...box.values(), ...logins(more.value)])],
  };
}

function editMembers(r: Resource) {
  const members = memberTicks(r.members ?? []);
  dialog(`Members of ${r.label}`, members.nodes, "Save", async () => {
    await send({ op: "resource", name: r.id, members: members.values() });
    return { said: `Saved ${r.label}.` };
  });
}

/** Saving under a name that is there would change that one. */
function fresh(name: string): string {
  if (data.resources.some((r) => r.id === name || r.label === name)) throw Error("There is already one with this name.");
  return name;
}

function newResource() {
  const name = input();
  const owner = input("", "ana@example.com");
  const members = memberTicks([]);
  dialog(`New in ${data.manage}`, [field("Name", name), ...(data.singleOwner ? [field("Owner", owner, "Their login")] : members.nodes)], "Create", async () => {
    const called = fresh(name.value.trim());
    await send({ op: "resource", name: called, members: data.singleOwner ? logins(owner.value) : members.values() });
    return { said: `Created ${called}.` };
  });
}

function createForMe() {
  const name = input();
  const role = select(data.creatorRoles.map((n) => [n, n]));
  const may = el("span", "t-hint");
  const update = () => (may.textContent = mayWords(actionsOf(roleOf(role.value))));
  role.addEventListener("input", update);
  const roleField = field("Your role", role);
  roleField.append(may);
  update();
  dialog("Create for me", [
    el("p", "t-dialog-body", "Only you will be a member. The role you choose is the most you can give yourself in it later."),
    field("Name", name), roleField,
  ], "Create", async () => {
    const called = fresh(name.value.trim());
    await send({ op: "createForMe", name: called, role: role.value });
    return { said: `Created ${called}.` };
  });
}

// ---------- Connected apps ----------

const offered = () => data.actions.filter((a) => data.methods.some((m) => m.remote && m.actions.includes(a.id)));
const live = (client: string) => data.grants.filter((g) => g.client === client && !g.revoked);

/** Those that hold, and for someone who has none left with that app, the last one that was revoked. */
function shownGrants(grants: Grant[]): Grant[] {
  const here = grants.filter((g) => data.clients.some((c) => c.id === g.client));
  const same = (a: Grant, b: Grant) => a.client === b.client && a.subject === b.subject;
  return here.filter((g, i) => !g.revoked || (!here.some((x) => same(x, g) && !x.revoked) && !here.slice(i + 1).some((x) => same(x, g))));
}

function grantRow(g: Grant, title: string, lead?: Node): HTMLElement {
  const limits = limitsOf(g), who = nameOf(subjectOf(g.subject));
  const line = row(title, `${mayWords(limits.actions)} in ${limits.resources.map(labelOf).join(", ")} · ${g.used ? "used " + lower(when(g.used)) : "not used yet"}`,
    g.revoked ? chip("Revoked") : button("Revoke", "small", async (b) => {
      if (await ask({ title: `Revoke ${g.client} for ${who}?`, body: `It is signed out at once. ${who} can let it in again.`, ok: "Revoke", danger: true }))
        act(b, [{ op: "revoke", name: g.id }], `${g.client} is signed out for ${who}.`);
    }));
  if (lead) line.prepend(lead);
  return line;
}

function apps(): View {
  const none = !offered().length;
  return {
    title: "Connected apps",
    does: none ? [] : [button("Connect an app", "primary small", () => editApp())],
    body: [
      note(`Other apps that may use ${data.title} for someone who let them in.`),
      data.clients.length ? items("", data.clients.map((c) => {
        const limits = limitsOf(c), used = new Set(live(c.id).map((g) => g.subject)).size;
        return item(to("connected-apps", c.id), c.id, `${mayWords(limits.actions)} in ${limits.resources.map(labelOf).join(", ")}`,
          used ? chip(`Used by ${used}`, "ok") : chip("Not in use"), icon("link"));
      })) : none ? empty("Nothing for other apps", `${data.title} has nothing that another app may do.`)
        : empty("No connected apps", `Connect one to let it use ${data.title}.`),
    ],
  };
}

function app(id: string): View | undefined {
  const c = data.clients.find((x) => x.id === id);
  if (!c) return undefined;
  const limits = limitsOf(c), grants = shownGrants(data.grants.filter((g) => g.client === id));
  const signedIn = () => [...new Set(live(id).map((g) => nameOf(subjectOf(g.subject))))];
  return {
    title: id,
    does: [button("Edit", "small", () => editApp(c))],
    body: [
      details("What it may do", [["May", mayWords(limits.actions)], ["In", limits.resources.map(labelOf).join(", ")], ["Sends people back to", c.redirect, "mono wide"]]),
      settingsGroup("Who let it in", grants.length ? grants.map((g) => grantRow(g, nameOf(subjectOf(g.subject)), face(subjectOf(g.subject)))) : [nothing("Nobody yet")],
        grants.some((g) => !g.revoked) ? "Revoke signs the app out for that person. They can let it in again." : undefined),
      risk("Remove this app", "Signs it out for everyone, and forgets it.", async (on) => {
        const who = signedIn();
        if (!await ask({ title: `Remove ${id}?`, body: `${who.length ? `It is signed out for ${and(who)}, and` : "Nobody uses it now. It"} has to be connected again to come back.`, ok: "Remove", danger: true })) return;
        act(on, [{ op: "removeClient", name: id }], `Removed ${id}.`, { go: "#connected-apps" });
      }),
    ],
  };
}

function editApp(c?: Client) {
  const limits = c ? limitsOf(c) : { actions: [], resources: [] };
  const id = input("", "photo-frame");
  id.pattern = "[\\w.\\-]+";
  id.title = "Letters, digits, dots, dashes and underscores";
  const back = input(c?.redirect, "https://frame.example.net/back");
  back.type = "url";
  back.maxLength = 2000;
  const may = ticks("It may", offered().map((a) => [a.id, a.label]), limits.actions);
  const where = ticks("In", data.resources.map((r) => [r.id, r.label]), limits.resources);
  dialog(c ? `Edit ${c.id}` : "Connect an app", [
    ...(c ? [] : [field("Name", id, "What the app calls its client ID")]),
    field("Address it sends people back to", back, "What the app calls its callback or redirect address, exactly as it shows it"),
    may.node, where.node,
    ...(c && live(c.id).length ? [el("p", "t-dialog-body", "Saving a change signs it out for everyone. They let it in again.")] : []),
  ], c ? "Save" : "Connect", async () => {
    const name = c?.id ?? id.value.trim(), at = new URL(back.value.trim());
    if (at.protocol !== "https:" && at.hostname !== "127.0.0.1") throw Error("The address has to start with https://.");
    if (!c && data.clients.some((x) => x.id === name)) throw Error("There is already an app with this name.");
    await send({ op: c ? "editClient" : "client", name, redirect: back.value.trim(),
      actions: some(may.values(), "Choose at least one thing it may do."), resources: some(where.values(), "Choose at least one thing it may do that in.") });
    return { said: c ? `Saved ${name}.` : `${name} is known now. Go back to it to sign in.`, go: to("connected-apps", name) };
  });
}

function address(): View {
  if (!data.origin) return { title: "Address for apps", body: [empty("No address yet", `Other apps cannot reach ${data.title} yet. Set up its network on the command line, with ${data.service} network.`)] };
  const value = el("input", "t-input t-copy-value");
  value.readOnly = true;
  value.value = data.origin + (data.resourcePath || "/mcp");
  value.ariaLabel = "Address to connect to";
  const copy = el("button", "t-btn small quiet", icon("copy"), "Copy");
  copy.type = "button";
  copy.dataset.copy = "";
  return {
    title: "Address for apps",
    body: [note(`Give this to an app that asks where ${data.title} is. Each person is asked before an app is let in.`), el("div", "t-copy", value, copy)],
  };
}

// ---------- This app ----------

function signin(): View {
  return {
    title: "Sign-in",
    body: [details(undefined, [
      ["People sign in with", data.provider],
      ["Administrator", data.administrator ? nameOf("person:" + data.administrator) : "The owner, on the command line"],
      ["You are signed in as", nameOf(data.actor)],
    ], "How people sign in and who the administrator is are set when the app is installed.")],
  };
}

const CHANGES: Record<string, (target: string) => string> = {
  create: (t) => `Created ${labelOf(t)}`,
  resource: (t) => `Saved ${labelOf(t)}`,
  role: (t) => `Saved the role ${t}`,
  retire: (t) => `Retired the role ${t}`,
  assign: (t) => `Gave the role ${t}`,
  remove: (t) => `Took away the role ${t}`,
  client: (t) => `Connected ${t}`,
  editClient: (t) => `Changed ${t}`,
  removeClient: (t) => `Removed ${t}`,
  revoke: (t) => {
    const g = data.grants.find((x) => x.id === t);
    return g ? `Revoked ${g.client} for ${nameOf(subjectOf(g.subject))}` : "Revoked an app";
  },
};
const REFUSED: Record<string, string> = {
  "missing role": "no role that allows it", "not a member": "not a member", "outside grant": "more than the app was let do",
  "unknown resource": "it is not there", "missing role or membership": "no role or not a member", "no eligible resource or grant": "nothing it is allowed on",
};
const refusal = (reason: string) => REFUSED[reason] ?? reason;

let filter: "all" | "changes" | "refused" = "all";

function activity(): View {
  // An app may name an action of its own as one of Administration's changes is named: then it is about one of the app's things.
  const isChange = (x: Row) => Object.hasOwn(CHANGES, x.operation) && !(data.actions.some((a) => a.id === x.operation) && resourceOf(x.target));
  const rows = data.audit.filter((x) => filter === "all" || (filter === "changes" ? isChange(x) : x.reason !== "allowed"));
  const seg = el("div", "t-seg small", ...([["all", "All"], ["changes", "Changes"], ["refused", "Refused"]] as const).map(([key, words]) => {
    const b = el("button", "", words);
    b.type = "button";
    b.ariaPressed = String(filter === key);
    b.addEventListener("click", () => {
      filter = key;
      draw();
    });
    return b;
  }));
  seg.role = "group";
  seg.ariaLabel = "Show";
  const line = (x: Row) => {
    const through = data.grants.find((g) => g.id === x.app)?.client;
    const no = x.reason !== "allowed";
    const [what, where] = isChange(x) ? [CHANGES[x.operation]!(x.target)]
      : x.operation === "consent" ? [`Let ${x.target} in`]
      : x.operation === "renew" ? [`${x.target} renewed its sign-in`]
      : x.operation === "discovery" ? ["Asked what it may do", labelOf(x.target)]
      : [mayWords([x.operation]), x.target === "-" ? undefined : labelOf(x.target)];
    return el("li", "t-item wrap",
      el("span", "t-item-main", el("span", "t-item-title", what),
        el("span", "t-item-sub", [nameOf(x.actor), where, through && through !== x.target && `through ${through}`, no && refusal(x.reason)].filter(Boolean).join(" · "))),
      el("span", "t-item-end", no && chip("Refused", "danger"), el("span", "", when(x.time))));
  };
  return {
    title: "Activity",
    body: [seg, rows.length ? items("", rows.map(line)) : empty("Nothing to show", filter === "all" ? "Nothing was asked yet." : "None among the last 100."),
      ...(rows.length ? [note("Among the last 100 things that were asked.")] : [])],
  };
}

const WHO: Record<string, string> = { "*": "Anyone let in", owner: "The owner", member: "Members", agent: "Agents", administrator: "The administrator" };

function methods(): View {
  return {
    title: "Methods",
    body: [
      note(`Everything ${data.title} can be asked to do, for whoever writes scripts or agents.`),
      items("", data.methods.map((m) => item(to("methods", m.name), el("code", "", m.name), m.about, chip(m.changes ? "Changes" : "Reads")))),
      ...(data.routes.length ? [settingsGroup("Other addresses", data.routes.map((r) => row(r.path, r.action ? mayWords([r.action]) : r.restriction ?? "")))] : []),
    ],
  };
}

function methodPage(name: string): View | undefined {
  const m = data.methods.find((x) => x.name === name);
  if (!m) return undefined;
  const allowing = data.roles.filter((r) => m.actions.length && m.actions.every((a) => actionsOf(r).includes(a)));
  return {
    title: name,
    body: [
      note(m.about),
      details("How it is called", [
        ["Command line", `${data.service} ${m.cli}`, "mono"], ["Over HTTP", m.name, "mono"], m.tool ? ["Tool for agents", m.tool, "mono"] : undefined,
        ["From connected apps", m.remote ? "Yes" : "No"], ["Who may", list(m.who.map((w) => WHO[w] ?? w))],
        m.actions.length ? ["Needs", mayWords(m.actions)] : undefined,
      ]),
      ...(allowing.length ? [items("Roles that may", allowing.map((r) => item(to("roles", r.name), r.name, "")))] : []),
      el("details", "adm-schema", el("summary", "", "What it takes and gives back"), el("pre", "", JSON.stringify({ input: m.input, output: m.output }, null, 2))),
    ],
  };
}

const NETWORKS: Record<string, string> = { local: "This computer only", tailscale: "Tailscale", "dev-tunnel": "Dev Tunnel" };

function about(): View {
  return {
    title: "About",
    does: [button("Check again", "small", (b) => during(read(), { on: b }).done(() => show("It answers.")))],
    body: [
      note(chip("Running", "ok")),
      details("Versions", [[data.title, data.version || "No version"], ["Space Monkey", data.kit], data.look ? ["Tofu", data.look] : undefined, ["Build", data.build]]),
      details("Where it runs", [["Address", data.origin || location.origin, "mono wide"], ["Network", NETWORKS[data.network] ?? data.network]]),
      details("Data", [["Kept in", data.storage], ["Backed up", data.backup]]),
    ],
  };
}

function empty(title: string, words: string): HTMLElement {
  return el("div", "t-empty", el("b", "", title), words);
}

// ---------- The whole ----------

/** The sections there are. An app that declares no permissions has no roles to give, and nothing for another app to be allowed. */
function sections(): { title: string; pages: Page[] }[] {
  const shared = data.actions.length > 0;
  const refused = data.audit.filter((x) => x.reason !== "allowed").length;
  const one = (key: string, name: string, glyph: IconName, holds: string | number | undefined, all: () => View, single?: (id: string) => View | undefined): Page =>
    ({ key, name, icon: glyph, holds: holds === undefined ? undefined : String(holds), draw: (id) => (id === undefined ? all() : single?.(id)) });
  const how = one("sign-in", "Sign-in", "lock", data.provider, signin);
  return [
    { title: "Who can do what", pages: [
      ...(shared ? [one("people", "People", "users", everyone().filter((s) => !isAgent(s)).length, people, person), one("roles", "Roles", "shield", data.roles.length, roles, role)] : []),
      ...(data.manage ? [one("resources", data.manage, "folder", data.resources.length, resources, resource)] : []), ...(shared ? [how] : []),
    ] },
    { title: "Other apps (OAuth)", pages: shared ? [one("connected-apps", "Connected apps", "link", data.clients.length, apps, app), one("address", "Address for apps", "code", undefined, address)] : [] },
    { title: "This app", pages: [
      ...(shared ? [] : [how]), one("activity", "Activity", "activity", refused ? `${refused} refused` : undefined, activity),
      one("methods", "Methods", "terminal", undefined, methods, methodPage), one("about", "About", "info", data.version, about),
    ] },
  ].filter((g) => g.pages.length);
}

/** Where the pages were before they were put together, for links and bookmarks from then. */
const MOVED: Record<string, string> = { audit: "activity", interfaces: "methods", diagnostics: "about", data: "about" };

function asked(): { key: string; id?: string } {
  const [, key = "", id] = /^#?([^/]*)(?:\/(.*))?$/.exec(location.hash) ?? [];
  try {
    return { key: MOVED[key] ?? key, id: id ? decodeURIComponent(id) : undefined };
  } catch {
    return { key };
  }
}

const page = el("div", "adm-page");

/** The first page: a row for each of the others, with what it holds. */
function front(): View {
  return {
    title: "Administration",
    body: sections().map((g) => settingsGroup(g.title, g.pages.map((p) => {
      const link = el("a", "t-row", el("span", "t-row-glyph", icon(p.icon)), el("span", "t-row-main", p.name),
        p.holds !== undefined && el("span", "t-row-value", p.holds), el("span", "t-chev"));
      link.href = to(p.key);
      return link;
    }))),
  };
}

function draw() {
  const { key, id } = asked();
  const open = sections().flatMap((g) => g.pages).find((p) => p.key === key);
  const single = id === undefined ? undefined : open?.draw(id);
  const view = single ?? open?.draw() ?? front();

  const back = el("a", "adm-back", icon("chevron-left"), single ? open!.name : open ? "Administration" : data.title);
  back.href = single ? to(open!.key) : open ? "#" : "./";
  const title = el("h1", "", view.title);
  title.tabIndex = -1;
  const lost = page.contains(document.activeElement);
  page.replaceChildren(back, el("div", "adm-head", title, ...(view.does ?? [])), ...view.body);
  if (!page.isConnected) main.replaceChildren(page);
  document.title = open ? `${view.title} · ${data.title} Administration` : `${data.title} Administration`;
  if (lost) title.focus({ preventScroll: true });
}

/** Someone may have let an app in, or been refused, since this was read. Nothing is drawn over what is being done. */
async function freshen() {
  if (!data || document.hidden) return;
  const before = JSON.stringify(data);
  await read().catch(() => {});
  if (JSON.stringify(data) !== before && !document.querySelector("dialog[open], [data-wait]") && !document.activeElement?.matches("select")) draw();
}

/** How far down each page was when another was opened from it, so that going back leads to the same row. */
const places = new Map<string, number>();
page.addEventListener("click", (event) => {
  if ((event.target as Element).closest('a[href^="#"]')) places.set(location.hash, scrollY);
});

let last = location.hash;

addEventListener("hashchange", () => {
  const up = !location.hash || last.startsWith(location.hash + "/");
  last = location.hash;
  if (!data) return;
  draw();
  scrollTo(0, up ? places.get(location.hash) ?? 0 : 0);
  page.querySelector("h1")?.focus({ preventScroll: true });
  void freshen();
});
document.addEventListener("visibilitychange", () => void freshen());

function start() {
  main.replaceChildren(page);
  during(read(), { on: page, words: "Reading who can do what…", again: start }).done(draw);
}
start();
