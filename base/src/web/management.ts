import { ask, icon, settingsGroup, toast } from "tofu";
import { call, CallError, computer } from "./client.ts";
import type { Installation } from "../registry.ts";
import type { Releases, Review } from "../releases.ts";
import type { Source } from "../source.ts";
import { detail } from "./locations.ts";
import { link } from "./source.ts";
import { button, node } from "./ui.ts";

export type Perform = (action: string, trigger: HTMLElement, params?: object) => Promise<void>;

export function external(label: string, url: string) {
  const a = node("a", "t-btn small quiet", label);
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.append(icon("external-link", 14));
  return a;
}

const destinations = {
  overview: "Open Admin", people: "People", roles: "Roles", "connected-apps": "Connected apps",
  diagnostics: "Diagnostics", data: "App storage", audit: "Audit",
};

export function admin(app: Installation, ...tabs: (keyof typeof destinations)[]) {
  const origin = app.runtime?.admin;
  const address = origin === "local" && app.pagePort ? `http://127.0.0.1:${app.pagePort}`
    : origin && origin !== "local" ? origin : origin === undefined ? app.origin : null;
  const available = address && app.runtime?.state !== "stopped" &&
    (!address.startsWith("http://127.0.0.1:") || (!computer && location.hostname === "127.0.0.1"));
  const links = node("div", "t-row t-cluster");
  if (available) {
    for (const tab of tabs) links.append(external(destinations[tab], `${address.replace(/\/$/, "")}/admin${tab === "overview" ? "" : `#${tab}`}`));
  }
  return settingsGroup(`${app.name[0]!.toUpperCase() + app.name.slice(1)} Admin`, available ? [links] : [],
    available ? "Opens in a new tab. The app checks your administrator sign-in." :
      app.runtime?.state === "stopped" ? "Start the app to open Administration." : "No app administration address reported.");
}

async function review(selection: Review, machine: string, trigger: HTMLButtonElement, perform: Perform) {
  trigger.disabled = true;
  trigger.setAttribute("aria-busy", "true");
  try {
    const commit = await call<string>("app.verify", selection);
    if (await ask({
      title: `Install v${selection.version} for ${selection.id} on this computer?`,
      body: `${selection.repository} · ${machine} · ${commit.slice(0, 12)}. The package matches the published SHA-256. ` +
        `Replace ${selection.installed.slice(0, 12)}, back up app data and run the release for a health check. ` +
        "Only continue if you trust this publisher. The current code becomes the rollback build.",
      ok: "Install release",
    })) await perform("release", trigger, { ...selection, commit, confirm: true });
  } catch (error) {
    toast(error instanceof CallError ? error.message : "Could not verify this package.");
  } finally {
    trigger.disabled = false;
    trigger.removeAttribute("aria-busy");
  }
}

export async function releasePage(app: Installation, perform?: Perform) {
  const { id, snapshot } = app;
  const installed = snapshot?.commit;
  let repository: string | null;
  try {
    repository = app.repository ?? (await call<Source>("app.source", { id })).repository;
  } catch (error) {
    if (!(error instanceof CallError) || error.code !== "unavailable") throw error;
    return settingsGroup("Published releases", [], error.message);
  }
  if (!repository) return settingsGroup("Published releases", [], "No GitHub repository connected. Local commits and tags are not published packages.");
  const box = node("div", "t-stack");
  const check = button("Check GitHub", async () => {
    check.disabled = true;
    check.setAttribute("aria-busy", "true");
    try {
      const { builds, machine } = await call<Releases>("app.releases", { id, repository });
      const rows = builds.map(({ version, published, prerelease, digest, download }) => {
        if (app.repository && !download) digest = null;
        const current = snapshot?.kind === "release" && version === snapshot.version;
        const row = detail(`v${version}`, `${prerelease ? "Pre-release" : "Release"} · ${new Date(published).toLocaleDateString()}`, {
          status: current ? "Installed version" : digest ? "Package found" : "No matching package",
          help: digest ? `SHA-256 from GitHub: ${digest.slice(7)}` : "Base needs a package with a digest for this operating system and processor.",
        });
        row.querySelector(".t-row-main")!.append(link("Release notes", repository, `/releases/tag/v${version}`));
        if (perform && !current && installed && digest && machine) {
          const verify = button("Verify & review", () => review({ id, repository, version, digest, installed }, machine, verify, perform));
          row.append(verify);
        }
        return row;
      });
      box.replaceChildren(settingsGroup(`Published releases · ${machine ?? "Unsupported platform"}`, rows,
        rows.length ? "Base checks the package against GitHub's digest before offering installation." : "No recent published app versions."), bar);
    } catch (error) {
      box.replaceChildren(node("p", "problem", error instanceof CallError ? error.message : "Release check failed."), bar);
    } finally {
      check.disabled = false;
      check.removeAttribute("aria-busy");
    }
  });
  const bar = node("div", "t-cluster controls");
  bar.append(check, link("All releases", repository, "/releases"));
  box.append(settingsGroup("Published releases", [], "Check the latest 50 releases on GitHub. Nothing is installed automatically."), bar);
  return box;
}
