# Space Monkey Base

Base is a Space Monkey app. Its host runs on each computer you manage. Each
home owns its own settings, authorization, data, installation registry and backups.

## Windows Base Engine

**Trial without Setup.** Run **Space Monkey Base Engine.exe** from the prepared
Base folder and start at step 2 below. Keep it beside `bun.exe` and `base`.
This does not add a shortcut or register the tray for sign-in. To prepare the
folder from a committed Windows checkout with dependencies cached, run
`bun .\base\src\installer.ts --folder C:\Tools\BaseTrial` with a new destination.

1. Sign in to Tailscale. Run **Space Monkey Base Setup.exe**. It installs for
   your Windows account, adds a Start menu entry and starts the tray app at
   sign-in. No administrator account, Git clone or separate Bun install is needed.
2. Wait for **Running**. On the PC that hosts Base choose **This PC hosts Base**.
   Otherwise paste the same private Base HTTPS address you use on the host.
   Only enter an address you trust to install and run code on this PC.
3. Choose **Open Base**. On the host this signs you in. On another PC, sign in
   once in your default browser with a `station link` from the host, then choose
   **Open Base** again and confirm the engine address. Sign in to GitHub CLI on
   this PC to install apps. Git is needed only for development.

Base Engine starts the same Windows host described below if it isn't already
running. Closing the status window leaves the tray and engine running. Exit
tray closes the controls but not the host. To remove this first build, exit the
tray, stop the host if you started it here, and remove the **Space Monkey Base
Engine** shortcuts in `shell:startup` and `shell:programs` and the program folder
`%LOCALAPPDATA%\Programs\SpaceMonkeyBaseEngine`. Setup never replaces an existing
installation. The separate private home and any existing scheduled task remain.

To build the installer from a committed checkout with dependencies cached,
run `bun .\base\src\installer.ts ".\Space Monkey Base Setup.exe"` on Windows.
This packages the same-architecture runtime and uses Windows' .NET Framework
compiler for the tray and setup programs. Keep the unsigned build private.

**Distribution plan.** Base Engine is an app, separate from the library's
tag-only releases. Its GitHub Releases will carry versioned Windows tray and
macOS menu bar installers. Both use the same Base address and browser handoff.
Only the Windows local trial is built today.

## Run the Windows host manually

From the kit root, use `bun .\base\src\main.ts` in place of `.\base.cmd` below.
To prepare a private folder for a machine without a checkout, run
`bun .\base\src\pack.ts C:\Tools\Base` on the build machine with the dependencies
cached. It packages the current **committed** code and Windows Bun runtime for
the same architecture. Use a new folder. No home, accounts or settings travel
with it. Keep it separate from app data. GitHub operations need GitHub CLI
signed in on the target. Only development needs Git.

1. Run `.\base.cmd setup` once. To choose the installation root, set
   `SPACEMONKEY_BASE_HOME` to an absolute private folder before setup and use
   the same setting for the CLI. Apps live under `state\app-<id>` in that home.
2. Run `.\base.cmd host local` for loopback only, `.\base.cmd host tailscale`
   for a private Serve route, or `.\base.cmd host dev-tunnel` for an authenticated
   development tunnel. Sign in to the provider first. Only the page is shared;
   the owner core stays on loopback. Each browser needs a one-time link.
3. Open the five-minute link privately. Use `.\base.cmd station link` to make
   another, `station link --local` for local recovery, or `station revoke --confirm`
   to sign out all browsers. The operator can install and run code as this OS
   user. Grant access only to people you trust with this computer.
4. To run at sign-in use `.\base.cmd station startup scheduled-task --confirm`.
   Keep the program folder in place. Remove the matching task with
   `station startup manual --confirm` while hosting the same way. To stop the
   current host, use `station stop --confirm` or Ctrl+C. Apps keep running;
   host-owned routes end. Recheck addresses after a restart.

**Dedicated tailnet name.** If you already have a private Tailscale node for Base,
set `tailnet_host = "base.example.ts.net"` under `[web]` in the home’s `config.toml`,
using the actual DNS name of that node. With this setting `host tailscale` trusts
only that HTTPS name for remote access and leaves Serve to the separate node.
Point its private HTTPS route at the loopback page (default port 4891), never
the core. Verify the address before opening a link. Remove the setting and
restart to return to automatic machine Serve.

**One address, one computer per browser.** Use **Open Base** in the Windows
engine to identify this PC. A browser alone cannot detect a local service.
The Mac installer isn't available yet. The first connection uses a five-minute
invitation and requires approval in the signed-in browser. This authorizes
one controller, not the whole tailnet. The controller stores its client
credential in its private `.env`; the target stores a hash bound to the
controller's Tailscale login. Base uses the target's own GitHub account and
folders. The destination is a browser preference, not an access restriction.
**This computer → Forget** resets the preference without disconnecting the PC.
**Disconnect** unpairs it for all browsers. Disconnect while online or run `computer revoke --confirm` on the target
and `computer unpair --forget` with matching details on the controller.
Pairing requires Tailscale HTTPS; independent local and Dev Tunnel hosts do not
need to pair. Keep home and work separate.

**Library** installs stopped. Setup leads to Start, startup, networking and an
optional clone. Development sets a source root directly under the user folder.
Use **Change** to pick a folder or the folder icon to open it in Explorer.
**Create a new app** asks for a name and shows the GitHub account and local
destination before creating a private repository and cloning it. The clone
is empty: no starter files, commits, pushes or app installation. Open that
folder in your coding agent to set up the project. The separate CLI commands
`project create` and `project repository` still support the starter workflow.

**Automation.** Base ships two skills in `base\skills`. The same methods back
the CLI, browser and MCP. For an agent you trust to install and run code, create
a dedicated Base token and explicitly list its name under `[automation]` in
the private `config.toml`, for example `agents = ["helper"]`. Restart the host.
Use `.\base.cmd mcp` with `SPACEMONKEY_BASE_MCP_TOKEN` supplied privately.
Revoke the token and remove its grant when no longer needed. Sign-in links,
invitations, pairing and host control are not agent tools.

## Try Base on Windows

### Rehearse an installation

Double-click **`Rehearse.cmd`** in this folder. Use a Git checkout of Space
Monkey with its dependencies installed and still in Bun's cache. The launcher
creates a separate temporary Base home and a generated Notes checkout with two
local commits. Nothing is pushed or tagged. It does not use your normal registry.

1. Choose **Install Notes**, then **Start** and **Open app**. Use only test
   notes: anyone on this computer can use this temporary copy.
2. Add a note, choose **Backups → Back up now** in Base, then add a second note.
3. Go back to Notes and open **Installation**. Compare the checkout's commit with the
   installed v0.1.0 copy. The checkout has advanced to a second commit for
   v0.2.0. These are trial builds, not releases.
4. Choose **Check local update** and confirm. Refresh Notes. Both notes
   remain, but the v0.1.0 backup is now marked **Other build**.
5. **Roll back** to v0.1.0. Both notes remain. In **Backups**, **Restore** the manual backup
   and refresh Notes. Only the first note remains.
6. Optionally choose **Installation → Uninstall**. The code is removed and
   Base shows the retained paths. Restart the rehearsal to begin again.
   Rehearsals never create or remove Windows sign-in tasks.

Press **Ctrl+C** in the terminal to stop Notes and delete the rehearsal,
including its checkout and backups. Closing a browser tab alone does not stop
it. Unlike this rehearsal, **Manage.cmd** leaves an installed trial running.

Open **Source** to see the main clone and an extra worktree. **Issues**
shows sample data in this disconnected rehearsal. Try searching for `12`,
switching between open and closed issues and filtering by label. On a wide
screen, pop both pages out and use **Arrange** to move them.

### Preview without installing

With the repository's dependencies installed, double-click `Preview.cmd` in
this folder. It opens Base in your browser. Alternatively, from the repository
root, run `bun base/src/main.ts preview` and open the one-time link within
five minutes. No setup or permanent installation is needed.

1. Choose **Notes** in the Apps table, then **Open app** to open Notes in another tab and add a note. You can
   also copy its local HTTP address. **Settings** changes Base's theme and motion.
   **Locations** shows the generated code, temporary app home,
   state and backup paths. This preview has no Git checkout or installed release.
   **Installation → Generator HEAD** identifies the Space Monkey commit used to generate
   the preview when available. It is not a commit of the generated app.
2. In Base, choose **Backups → Back up now**. Add a second note in Notes.
3. Restart the app and refresh Notes. Both notes should still be there.
4. Restore the first backup and refresh Notes. The second note is gone.
   Restore the newest backup to bring it back. Open **Activity** to see the
   operations and their results, newest first.

Leave the terminal open while trying the preview. **Ctrl+C** stops both
processes and removes their temporary homes, including the backups. Closing
a browser tab alone does not stop the preview. Use only disposable data:
the Notes page uses a test identity for anyone on this computer.

The preview starts its own Base and a separate app process on loopback ports.
It uses this checkout's generator, framework and Tofu. Only the signed-in
preview operator can manage the generated app through the page. The dashboard
cannot see the normal registry, browse arbitrary folders or install software. Its
start, stop, backup and restore controls are for the preview only.

### Where backups go

Under **Backups**, copy the folder for all backups or the full path on an
individual row. The list grows to five rows, then scrolls. It never discards
an older backup to make room. Each folder contains a `state` copy and a
`backup.json` recording the installation, backup ID, creation time, app version,
format version and whether the copy was manual or made before a restore.

Base stops Notes while copying its state. Configuration, owner credentials,
browser sessions and the Base registry stay outside the copy. Restore requires
the same installation, app version and format, and keeps the replaced state as
a new backup. **These copies disappear when you stop the preview.**

Backup and restore are intended to be standard Base operations. This preview
only covers the generated app's default store. Before managing another app,
identify all the data it owns, how to pause writes and which versions it can
restore. A copy of `state` alone may not cover external files or custom stores.

## Use the normal owner CLI

From the repository root with the framework dependencies installed, run
`bun base/src/main.ts setup` once, then `bun base/src/main.ts serve`.
Choose a new, dedicated home so setup can make it private. The owner core
listens on loopback port 4890 by default. Use `SPACEMONKEY_BASE_HOME`
and `SPACEMONKEY_BASE_PORT` to select a different home and port in both terminals.

## Apps, Source and Issues

**Dashboard.cmd** opens the read-only Apps table. Each app has one row;
use the selector to switch between records for the same app. Choose the app
name for its status card and grouped pages. Pages open in
a drawer. On wide screens pop a page out beside the table, resize the gap
or choose **Arrange**. On phones use Back and Close. **Manage.cmd** still
controls only the chosen installation; opening Source there does not grant Git writes.

- **On this computer**: Installation, Network and Backups. These are absent for a
  checkout that was connected without installing the app.
- **Development**: Source and Issues. Switch Source between **On this computer**
  and **GitHub**. Repository and issue links open in a new tab.
- **Across the app**: Locations combines the folders shown on each page.
  Activity combines the last 50 operations, including source changes. Each
  section shows its own entries from that same history.

**Check local sources** reads Git on this computer. Changes count modified
paths and untracked entries, not ignored files. The main clone is listed
separately from additional worktrees. A branch is a name; a commit ID is a
particular revision. The installed commit can be different from both the
current checkout and the latest release. Clean does not mean nobody is working.

**Source** compares branches against their *last fetched* tracking refs.
**Check GitHub** checks the main clone's tracked branch on `origin` without
fetching or modifying files. When a comparison is unavailable, fetch first.
**Issues** reads up to 500 recent issues, not pull requests, from the app's
GitHub repository. Search title, number, label or branch and filter by state
and label. `work/12-14-search` links to both issues. These GitHub reads need
the GitHub CLI signed in on this computer and a plain github.com HTTPS or
SSH origin without embedded credentials.

### Change a trusted checkout

Close the other normal Base terminal and open **Source.cmd**. Select an ID
or type `+` to record the main clone of a Space Monkey app without installing
it. Choose a separate ID for a later installation. The owner CLI equivalents
are `source connect <id> <folder>` against the running core, and
`develop <id> --open` instead of `serve`. `app source <id> --json` reports
the local source details. No directory is discovered or connected automatically.

Only the selected checkout has source controls, also available on disposable
data in **Rehearse.cmd**. The main clone must be on `main` or `master`.

- **Fetch** refreshes that branch's tracking ref from GitHub without changing
  files. **Pull** fast-forwards a clean, behind-only clone to the reviewed,
  fetched commit. Neither changes the installed copy. No push or release.
- **New worktree** creates `work/<slug>` in `<clone>-work\<slug>` beside
  the clone. This only creates the Git checkout; it runs no project setup.
- Review `work/` branches already included in the local main branch. Check
  that nobody is working there before removing anything. Worktree removal
  refuses local changes, ignored files, nonstandard paths and registered
  install sources. Removing a worktree keeps the branch. Deleting a local
  branch is a separate confirmation. Base never force-deletes or removes
  a remote branch.

## Locations and installed versions

After setup, double-click `Dashboard.cmd` on Windows or run
`bun base/src/main.ts dashboard` **instead of** `serve`. This starts the
normal owner core and a read-only local page. Open the one-time link, then
choose an app, then **Locations** for paths or **Installation** for versions. The browser cannot
install, update or control these apps. **Settings → About Base** shows
which Base home is open. Ctrl+C stops Base, not the installed apps.

The owner CLI equivalent is `app locations <id>`. Unlike `app status`, it
checks paths on disk and asks Git for local metadata when opened. It does
not fetch, run the app, read settings or scan the disk for other clones.
Hover over an info icon or tap it for an explanation. Paths beginning with
`.\` or `./` start at the group's root. Hover for the full path; Copy always
copies the full path. Use
the folder button to open an existing folder in Explorer on Windows or Finder
on macOS. For a file, Base selects it instead of opening its contents. Missing
paths have no folder button and are never silently recreated.

| Location | What belongs there |
| --- | --- |
| Main clone | The primary Git checkout, for example `C:\Source\Notes`. Its current branch and commit can differ from what is installed. |
| Worktrees | Separate checkouts for changes, for example `C:\Source\Notes-work\12-search`. Git supplies the actual paths. Base marks which checkout supplied the installed code. |
| Installed code | For a trial, `state\app-<id>\snapshot` under Base's home. Only committed files are staged. The app runs here, not from the clone. |
| Rollback code | The preceding build alongside `snapshot`. This is code, not a data backup. |
| App home | `state\app-<id>\home` for a trial. Settings live in `config.toml`, data in `state`, and logs in `logs`. Updates keep this home. |
| Backups | `state\app-<id>\backups`, created on the first backup. Uninstall keeps this folder and the app home. |
| Base home | `SPACEMONKEY_BASE_HOME` or `~\.spacemonkey-base`. Its private `state\installations.json` records the actual paths. |

These are Base's trial conventions, not guesses about existing installations.
A standalone app normally uses `<NAME>_HOME` or `~\.<name>`. Base neither
moves that home nor takes over a clone. Keep the Base home even if you remove
Base's program files.

### Release versus installation

1. Develop in a worktree. For a local trial, install or update from a
   committed change. Two commits can both declare `1.2.0`, so Base also
   records the exact commit. Uncommitted edits never ship with the trial.
2. Land the change on `main`. Separately, cutting a release gives a commit
   a version tag, such as `v1.2.0-rc.1` or `v1.2.0`. Promotion can give the
   same commit both tags. Base itself uses `base-vX.Y.Z`, independently of
   the framework's `vX.Y.Z`.
3. Publishing a release does **not** update any computer. Installation is a
   separate choice of version and machine. In **Manage**, open **Installation →
   Releases → Check GitHub**. Base matches the operating system and processor,
   not just the version. **Verify & review** reproduces the package from the
   trusted local tag and checks its SHA-256 against GitHub. Confirming repeats
   the check before staging those exact files outside the clone. The existing
   installation keeps its home, ports, backup and rollback protections.

The first install is still a local trial. For an app publisher, the command
`bun base/src/releases.ts <checkout> <app-name> 1.2.0 windows-x64` builds
`<app-name>-v1.2.0-windows-x64.sm.json` in the current directory. The four
targets are `windows-x64`, `windows-arm64`, `macos-x64` and `macos-arm64`.
These are reproducible source packages, not standalone binaries. Each contains
the target, commit and Base's normal allowlist of app files, including the
frozen Bun lockfile. It needs Bun and cached dependencies on the target. Review
the contents before separately publishing an asset on the app's GitHub release.
The builder does not create tags or publish. A digest checks correspondence
with the published asset, not the trustworthiness of its publisher.

The dashboard shows the highest stable app tag in the local clone, tags on
the installed commit, the installed build and the last observed runtime.
Local tags do not prove publication or turn a trial into a release. Run
`app health <id>` to refresh a trial's observation.

## Inspect a checkout

In a second terminal, run `bun base/src/main.ts source inspect <folder>` with the
absolute path to an app checkout. Add `--json` for a machine-readable report.
Only the local owner can inspect folders. Base reads the checkout's `package.json`
as data, without loading its code or running install scripts.

The report describes the declared app version, a recognized framework release tag
(or `null` for other dependency sources), and whether the manifest declares a
framework patch. It cannot tell which code is installed or running.

## Read this computer's inventory

In the second terminal, run `bun base/src/main.ts` followed by one of these
owner-only commands. Add `--json` for structured output.

| Command | What it reports |
| --- | --- |
| `app list` | Installation IDs, installed snapshots and last observed states. |
| `app status <id>` | Source, installed and last running builds, persistent home, startup, ports, network, health and recorded backups. |
| `app diagnostics` | Missing information, conflicting folders, ports or HTTPS origins, failed health checks and differences between installed and last running builds. |

These are **recorded observations**, not live probes. These commands read only
`state/installations.json` in its own home. It does not search for checkouts,
open the listed folders, contact an app or change a route. Two installations
may share source, but need distinct IDs, snapshots and homes.

An absent registry means no installations are recorded. For a disposable
example, put this version 1 registry in a private test home after setup:

```json
{
  "version": 1,
  "installations": [{
    "id": "notes-work",
    "name": "notes",
    "source": { "folder": "C:\\Source\\Notes", "declaredVersion": "1.2.0" },
    "snapshot": { "folder": "C:\\Apps\\Notes", "kind": "trial", "version": "1.1.0", "commit": "1234abc" },
    "home": "C:\\Data\\Notes",
    "startup": "manual",
    "corePort": 4900,
    "pagePort": 4901,
    "network": "tailscale",
    "origin": "https://notes.example.net",
    "runtime": {
      "observedAt": "2026-01-01T12:00:00Z", "state": "running",
      "version": "1.1.0", "commit": "1234abc", "health": "healthy"
    },
    "backups": [{ "id": "before-update", "createdAt": "2026-01-01T11:00:00Z" }]
  }]
}
```

Use absolute local folders for the current OS. Only `id` and `name` are
required per installation. Omit unknown details: `backups: []` means no
backups were found, while an omitted inventory means nobody checked.
Snapshots are `release` or `trial` (`preview` in the disposable workspace);
startup is `manual`, `scheduled-task`
or `launch-agent`. Network is `local` (no origin), `tailscale` or `dev-tunnel`.
A stopped observation needs only `observedAt` and `state: "stopped"`.

Keep credentials out of the registry. Use a bare HTTPS origin, never a URL
with credentials, a path or a query. Base rejects unknown fields, duplicate
installation IDs and malformed registries rather than guessing which record to use.

## Install a new local trial

Only for a trusted app, run `bun base/src/main.ts app install trial <id> <folder> <corePort> <pagePort>`
as the owner. Give a new ID, the full path to the checkout root and two distinct,
free loopback ports. This installs **the local HEAD commit**, not uncommitted edits.
It does not push, tag, launch the app, change startup or publish a route.

Commit `package.json`, `bun.lock` and `src/main.ts` first. Base copies regular
files from `src`, `patches` and `vendor`, plus the manifest, lockfile and optional
`tsconfig.json`. Links and private files in that set are refused. This first
installer supports at most 4096 files and 64 MiB before dependencies. Production
dependencies must already be in Bun's local cache or vendored in the commit.
Base uses the frozen lockfile offline, without running install scripts.

Base creates separate `snapshot` and `home` folders under `state/app-<id>` in
its private home. Keep that directory when removing Base's code. The trial can
outlive its checkout. An existing installation or folder is never replaced.

## Network and app administration

**Network** separates Local, Tailscale and Dev Tunnel. The page and private
core stay on loopback. The read-only dashboard shows recorded routes as
recorded, not live. An existing Serve handler for the page is not an invitation
to replace it. Change routes created outside Base with their original provider.

**Manage** can connect a running app for the lifetime of this management
session. Both providers can run together. Sign in with the respective CLI
first. Review the installation and confirm on the provider's page. Tailscale
Serve uses a free HTTPS port, not Funnel. Dev Tunnel creates a temporary,
authenticated development tunnel, not an anonymous or permanent address.
**Disconnect** ends only that provider's foreground process. Closing Manage
ends both temporary routes, not the installed app. Don't use temporary tunnels
as permanent app-to-app addresses.

Only opt in a build that checks its users. Set `pageProxies: ["tailscale"]`
on the app definition for an app with `identify: tailscaleIdentity()`. Add
`"dev-tunnel"` only if the app also has a `gate` and authenticates users
independently of Tailscale. The bridge forwards page requests and events,
not core calls. It requires the Serve login for Tailscale and strips proxy
identity headers on Dev Tunnel. While stopped or on an unsupported build,
forwarding pauses. Preview and Rehearse cannot share a page.

**App Admin** links open the app's own portal, not a second permission editor.
The app must enable permissions and recognize your administrator sign-in.
Older app versions may open the portal overview instead of a particular tab.

## Manage a Windows installation

To control **one installed app** from the browser, close the Base `serve`
or dashboard terminal first. Double-click `Manage.cmd` and type a listed
installation ID, or run `bun base/src/main.ts manage <id> --open`. This is not
the disposable preview. The one-time link grants control of that app until
you close Base. Opening the page checks health without starting a stopped
app. The normal `Dashboard.cmd` remains read-only.

- Start, restart or stop the trial, check health and inspect Activity.
- Back up its state. Backups from a different version or commit are marked
  **Other build**. Restore only after switching to the corresponding build.
- **Installation** shows the installed version, last observation, committed
  version at the recorded checkout, and previous build. Installation history
  records up to 50 successful build changes, newest first, starting with this
  version of Base. Failed changes appear in Activity, not installation history.
  Older records are not reconstructed from local tags.
- **Check local update** compares the installed commit with the recorded
  checkout's HEAD. Review the checkout path and both commits before confirming.
  Base refuses the change if either commit has moved. No fetch, tag or push.
- **Roll back** switches to the previous code, not the previous data. Both
  operations take a backup and run a health check.
- **Start at sign-in** and **Switch to manual** change this user's Windows
  scheduled task only after confirmation. Neither starts or stops the app now.
- **Uninstall** requires manual startup. Confirm the installed code to remove
  and the paths to keep. Save the paths from the final screen before closing
  Base. A new trial cannot overwrite the retained folder.

Manage cannot choose a new source folder or install another app.
If the original worktree is gone, the trial can still run and
roll back. Use the owner CLI to update from another trusted checkout.

For new trials installed by this version of Base, use the owner CLI:

| Command | What it does |
| --- | --- |
| `app start <id>` | Start the installed build on its assigned ports, unless it is already running. |
| `app startup <id> scheduled-task --confirm` | Start at this Windows user's sign-in, without a running Base or a saved password. |
| `app startup <id> manual --confirm` | Remove this trial's sign-in task without stopping the running app. |
| `app health <id>` | Check the local process and page, updating the recorded observation. |
| `app logs <id>` | Show the last 50 Base operations and outcomes for this trial, not the app's raw log or request data. |
| `app restart <id>` | Stop and start the installed build. |
| `app stop <id>` | Ask this particular launch to shut down. Keep the home and backups. |
| `app backup <id>` | Save a copy under `state/app-<id>/backups` in Base's private home. |
| `app restore <id> <backup> --confirm` | Replace app state with a saved copy from the same commit and version, keeping a recovery copy. |
| `app update <id> <folder> --confirm` | Stage a trusted checkout's local HEAD, back up state and switch builds. |
| `app candidate <id>` | Compare the installed commit and the recorded checkout's HEAD. |
| `app apply <id> <folder> <installed> <commit> --confirm` | Apply only the exact checkout and commit pair reported by `app candidate`. |
| `app rollback <id> <commit> --confirm` | Switch to the full previous commit shown by `app status`, keeping current data. |
| `app uninstall <id> --confirm` | Stop a manual trial and remove its builds and registration, keeping its home and backups. |

The installed app runs independently. Quitting Base does **not** stop it.
Restart Base and use `app health` to reconnect. Only the trial's own host
responds to a stop request. An inventory entry alone never grants control.
Startup is manual unless you explicitly enable it. The scheduled task uses
the current Bun executable and a launcher in the trial folder, not the source
checkout. A conflicting task is never replaced. Trials have no test identity.

The snapshot must export `def` from `src/app.ts`, have a web page and use
the default SQLite store. The app name and version must match its package.
Newly generated apps declare `backup: "state"`: all data to restore lives
under `state`, with no external stores or links. Remove the declaration if
that stops being true. Base checks this opt-in after the first successful
start. Backups survive Base restarts but are on the same disk, not off-site.
Use `app status <id>` for backup IDs. Restore checks a staged database before
stopping the app and leaves a previously stopped app stopped.

Updates require a trial that has started successfully with state backups.
Base compares SQL migrations in separate processes before stopping the app.
Changed or function-based migrations require a separate migration plan.
Base checks disk space, saves a backup, tries the replacement on the same
ports and checks its page. A failed start or health check puts back the old
code. A stopped trial is briefly started for this check and stopped again.
Rollback switches code, **not data**. One previous build is kept.

Switch startup to manual before uninstalling. Record the home and backup
paths first. Their parent folder stays reserved: reinstalling with the same
ID will not silently adopt or overwrite retained data.

## Release bundles

On the build computer, with a trusted tagged app and its frozen production dependencies cached, run
`bun base/src/releases.ts <checkout> notes 0.1.0 windows-x64 --bundle` from the kit root.
Build separately on each target OS and architecture. This only writes the package. Review its contents
before separately publishing it on the matching GitHub Release. Set the `spacemonkey-app` repository topic.

On the target, Base uses its own Bun runtime and a signed-in GitHub CLI. `library list` finds accessible
repositories; `library releases` reads the default branch manifest and recent releases. `app install`
requires the repository, app name, installation ID, version, exact GitHub SHA-256 digest and confirmation.
Base verifies the bytes, platform and manifest and installs stopped. No Git clone, package install or
install scripts run on the target. A digest checks integrity, not publisher trust: starting or updating
executes the publisher's code as your OS account. Only install from trusted repositories.

Uninstall keeps the home and backups. To reconnect them, choose the same ID, repository and exact release
with reuse confirmed. If it isn't available, keep the old home and choose a new ID for a fresh installation.
