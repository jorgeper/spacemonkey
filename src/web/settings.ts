// The settings every app has, for its page: `import { settings } from "spacemonkey/settings"`. The theme, what
// the app is and runs on, the way to Administration for its administrator, and signing out; an app's own
// pages go before them. Runs in a browser, and draws with tofu.
import { type IconName, Settings, type SettingsGroup, settingsGroup, themePicker } from "tofu";
import { call } from "./client.ts";

/** What `about` answers. */
export type About = {
  name: string;
  /** The app's name as people read it. */
  title: string;
  version: string | null;
  kit: string;
  look: string | null;
  build:
    | { kind: "release"; version: string }
    | { kind: "main"; commit: string }
    | { kind: "worktree"; name: string; commit: string; dirty: boolean }
    | { kind: "source" };
  network: "local" | "tailscale" | "dev-tunnel";
  signIn: "app" | "tailscale" | "link";
};

/** What `me` answers. Only the administrator is told where Administration is. */
type Me = { kind: string; administration?: string; name?: string; id?: string; picture?: string };

export type AppSettings = {
  /** Only for an app that gives no `title` in its definition: its name as people read it. Left out, that title is used. */
  name?: string;
  /** The app's own pages, in their groups, shown before the kit's. */
  groups?: SettingsGroup[];
};

const NETWORKS: Record<About["network"], string> = { local: "This computer only", tailscale: "Tailscale", "dev-tunnel": "Dev Tunnel" };

/** A build in a few words, as Administration says it. */
export function buildWords(build: About["build"]): string {
  switch (build.kind) {
    case "release":
      return `Release ${build.version}`;
    case "main":
      return `main at ${build.commit.slice(0, 7)}`;
    case "worktree":
      return `Worktree ${build.name} at ${build.commit.slice(0, 7)}${build.dirty ? ", with uncommitted changes" : ""}`;
    case "source":
      return "Run from its source folder";
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}

/**
 * A row that says one thing: its name, and its value at the end. A long value, such as a worktree's build,
 * wraps beside the name: Tofu's row keeps a value on one line and lets the name give way to it.
 */
function valueRow(name: string, value: string): HTMLElement {
  const row = el("div", "t-row");
  const label = el("span", "t-row-main", name);
  const said = el("span", "t-row-value", value);
  Object.assign(label.style, { flex: "1 1 auto", minWidth: "min-content" });
  Object.assign(said.style, { minWidth: "0", whiteSpace: "normal", overflowWrap: "anywhere", textAlign: "right" });
  row.append(label, said);
  return row;
}

function appearance(): Node {
  const row = el("div", "t-row");
  row.append(el("span", "t-row-main", "Theme"), themePicker());
  return settingsGroup(undefined, [row], "System follows this device's light or dark setting. The choice is kept in this browser.");
}

function aboutPage(name: string, about: About): Node[] {
  return [
    settingsGroup("Versions", [
      valueRow(name, about.version ?? "No version"),
      valueRow("Space Monkey", about.kit),
      ...(about.look === null ? [] : [valueRow("Tofu", about.look)]),
    ]),
    settingsGroup("This installation", [valueRow("Build", buildWords(about.build)), valueRow("Network", NETWORKS[about.network])]),
  ];
}

/** The way to Administration, at the address the core gave: the same from every page of the app. */
function administration(at: string): Node {
  const link = el("a", "t-row");
  link.href = at;
  link.append(el("span", "t-row-main", "Open Administration"), el("span", "t-chev"));
  return settingsGroup(undefined, [link], "Who may do what, the apps connected to this one, what was done and how it runs. Only you, as the administrator, see this.");
}

async function signOut(): Promise<void> {
  await fetch("/_logout", { method: "POST" }).catch(() => null);
  location.reload();
}

/**
 * The app's settings, ready to open: `(await settings()).open()`. Asks the core who is looking and what the
 * app runs on, once; a page that wants them afresh makes the settings again.
 */
export async function settings(options: AppSettings = {}): Promise<Settings> {
  const [me, about] = await Promise.all([call<Me>("me").catch((): Me => ({ kind: "nobody" })), call<About>("about")]);
  const name = options.name ?? about.title;
  const page = (title: string, icon: IconName, sub: string, draw: () => Node | Node[]) => ({ name: title, icon, sub, draw });
  const own: SettingsGroup = {
    title: name,
    pages: [
      page("Appearance", "palette", "Theme", appearance),
      page("About", "info", about.version === null ? buildWords(about.build) : `Version ${about.version}`, () => aboutPage(name, about)),
      ...(me.administration === undefined ? [] : [page("Administration", "shield", "People, connected apps, activity", () => administration(me.administration!))]),
    ],
  };
  return new Settings({
    ...(me.kind === "person" ? { me: { name: me.name ?? me.id ?? "", sub: me.name !== undefined && me.id !== me.name ? me.id : undefined } } : {}),
    groups: [...(options.groups ?? []), own],
    ...(about.signIn === "link" ? { foot: { name: "Sign out", act: () => void signOut() } } : {}),
  });
}
