# Changelog

## Unreleased

### Added

- Base shows tool installation, computer readiness and connection status in labeled pills.
- Base supports a dedicated tailnet name for its private Windows page.
- Run Base as a Windows host and manage installations from the browser, CLI or authorized MCP tools. Computers checks whether the named PC is ready to install apps and create projects, with manual setup for additional PCs under Advanced.
- Set up development clones and new projects separately from installed code. Pairing, installation and development forms show labels above their inputs so they stay readable in narrow panels.
- Base can discover apps by GitHub topic and install a release with its dependencies, without a checkout. Reinstall the same bundle to reconnect retained data and backups.
- Apps can opt in to temporary, independent Tailscale Serve and authenticated Dev Tunnel routes in Base. Network keeps the local page available and links to the app's own access controls.
- Review published app packages in Base, verify a local tag against the matching GitHub release, and switch between releases and trials with a backup and rollback. App Admin links open diagnostics, storage, permissions and audit in the app itself.
- Browse apps, source and GitHub issues side by side in Base. Connect an app without installing it, compare commits and manage a selected checkout.
- Open an app's grouped pages in Base to compare installed versions, see paths and activity, change Windows sign-in or uninstall a trial without removing its data. The app list follows the header width, and slower pages show a preview of their layout while loading.
- Rehearse a Windows installation, update, rollback and restore in Base with a disposable app and a separate temporary home.
- Manage one local trial from Base's browser page, including backups, confirmed updates from the recorded checkout and code rollback.
- See where each app's development checkouts, installed code, data and backups live, open locations in Explorer or Finder, and compare installed and last running builds in Base.
- Update a Windows trial from a commit, roll back its code without reverting data, or uninstall while keeping data and backups.
- Base can start a trial at Windows sign-in when the owner opts in, even if Base is not running.
- See recent Base operations and their outcomes per app, without showing private app logs.
- Try Space Monkey Base on Windows with a disposable app. Change Base's appearance, copy the app address and manage versioned temporary backups from the browser.
- Space Monkey Base can install and manage Windows trials that keep running after Base stops. Generated apps declare their state folder for persistent backups and same-build restores.
- Space Monkey Base can show this computer's recorded installations and flag missing information, conflicting assignments and differences between installed and last running builds.
- Space Monkey Base can inspect an app checkout for its declared version, framework tag and patches without running the app.

- Windows apps can keep browser sign-ins across restarts with `BrowserSessions`. Add `browserCommands` to let the owner list and sign out individual browsers.

- In Connected apps, edit a registered callback, permissions or resources. Changing a registration ends that app's existing connections and pending approvals so people can consent again.
- Give selected methods an MCP Apps view with `ui`. Hosts can show an interactive answer over stdio,
  local HTTP or OAuth, and clients without views still get text.

## 0.8.0 - 2026-12-19

### Added

- A local RPC service can also serve Administration and OAuth on one private HTTPS address. Each address accepts only its own codes and tokens.

## 0.7.0 - 2026-12-19

### Added

- Services can select `permissions.resourcePath: "/rpc"` for delegated calls to remote methods.
  The existing MCP audience remains the default. Credentials are bound to the selected endpoint.
  Apps can mark single-owner resources so Administration shows only creation and ownership.

## 0.6.0 - 2026-12-19

### Fixed

- Windows setup makes a new home private to the account running setup before writing the owner’s token.

- On Windows, services starting together retry briefly when another process is still removing a lock file.

- When a browser connection fails, people see the reason and how to retry. Administrators can open Connected apps directly to check registration.

### Added

- Apps can let administrators choose a built-in role when they create a resource for themselves. Existing resources stay private.

- Apps can require permissions on individual resources and check the same live roles in methods, lists, routes and events.

- Administrators can set up roles and connected apps from the browser or command line. People can approve limited MCP access in their browser and grants can be withdrawn live. Clients can recognize token prefixes for redaction.

## 0.5.0 (2026-12-07)

For an app whose page streams to it: a route can take a WebSocket on the page port.

### Added

- `ctx.socket(req, { open, message, close })` in a route: the request becomes a WebSocket on the app's own
  page port, so a page can stream to the app without a port of its own. The gate, the page's origin and the
  caller are checked before the upgrade (`ws.caller` is who opened it), and a refusal is a plain 401 or 403.
  Each socket has a biggest message (`maxMessage`, 1 MB) and an idle time (`idleSeconds`, 120), closes when
  the core stops, and is logged when it opens and closes, never with what was sent.
- `core.hold(close)`: a connection of the app's own that the core closes when it stops.

### Changed

- On the page port, any WebSocket upgrade from another site's page is refused (403) before the app's routes
  are asked, not only one to `/events`.

## 0.4.0 (2026-11-30)

For whatever is written against an app: its API says what it gives, and only grows unless a break is meant.

### Added

- `output` on a method: what it gives, as a zod schema. `run` must return it, the answer is checked as the
  input is (a field `output` does not name is left out; an answer that does not fit is "internal", logged
  with the field's name), and a method without it works as before.
- `checkApi(def, file)`, for one test: `file` is the app's API (every method, who may call it, what it takes
  and gives), written on the first run. The test fails when the app no longer matches it:
  `SPACEMONKEY_API=write` keeps an API that only grew, and only `SPACEMONKEY_API=break` keeps one that would
  stop a caller working. `apiOf(def)` and `breaks(before, after)` are exported too. A new app has the test.

## 0.3.0 (2026-11-30)

For a second app: a messenger, with its own sign-in, events and command line.

### Added

- The core logs one line per call: the method, who called (their kind, and the person's id and role or the token's name) and whether it failed, with the error's code. Never the parameters or the answer.
- `ctx.end(match)` in a method ends the open connections whose caller `match` picks, once the method has
  returned and after the events it emitted first; `core.end(match)` ends them at once, for what happens
  outside a method.
- `hello` in an app's description: the first event every new connection gets. One that throws refuses the
  connection (a WebSocket closes with 1008).
- `personOf` in an app's description: whose events a caller's connections hear, for an app whose owner is
  also one of its people.
- A person may carry `data`, what the app keeps about how they came in (a sign-in's id, say). `me` leaves it
  out.
- `ctx.call(method, params)` runs another of the app's methods as the same caller, checked as theirs; its
  events go out with the call's.
- `open` and `start` take a `clock`, and `open` a `log`, for an app's tests.
- `tool` on a method: its name as an MCP tool, when that is not the method's name with `_` for `.`, so an app
  that had tools before keeps their names.
- `headers` in an app's description: added to every answer on the page port, refusals and the events socket
  included.

- On the command line `--json` prints a method's result as JSON, and after `--` every word is a word.
- A list that is the last required field takes every word left on the command line (an empty list when
  none is left).
- An app's `commands` may be named by several words (`album delete`), and one named `setup`, `version` or
  `mcp` takes the kit's place. They are given `events()` and the `target` too.
- A command line can call as a person through an app's page: `target.page` is its address and a bearer the
  app's `identify` knows. `events(def, target)` opens the events socket, on either port.
- `instructions`: what agents are told about the app, when it is more than `about`.
- A method's `show` is given the input it was called with, as well as the result.
- `inert` and `safeJson`: text and JSON made safe to print to a terminal.
- `gate` is told the address a request came from. `start` takes a `log`, and the core's `log` can be read.
- `ensureHome`, `ensureToken`, `readEnv`, `setEnv`, `loadConfig` and `jsonLogger` are exported, for an app's
  own setup.
- `openStore(file, migrations)`: the store as the core opens it, for an app's own setup that writes to it
  before any core has run.
- `core.callNow(caller, method, params)`: `call` for a method that answers at once, with its events sent
  before it returns, for an app whose methods are all synchronous.
- `refused` in an app's description: the sentence a caller is told when they may not call a method.
- `started` is given `say`, which writes a line where `serve` writes, for what the running core tells whoever
  watches it.

### Changed

- The sentence for parameters a method does not take ends with a full stop.
- An app's own command may take the place of the kit's `serve` and `help` too, as it already could of `setup`,
  `version` and `mcp`.
- A call whose `params` is there but not an object is refused with 400, as a body that is no call is.
- An app may have a method named `status`: it takes the place of the kit's.
- Everything the command line prints is made inert: control characters and the characters that reorder
  text are shown as U+FFFD.

### Fixed

- An events socket's 101 says `cache-control: no-store`, as every other answer of the kit does.
- Ports given to `start` win over the environment and config.toml, as a test asking for port 0 expects.

### Breaking

- `--json` no longer gives a method's whole input: use `--params '{…}'`.

## 0.2.0 (2026-11-30)

For an app that was there before it used the kit.

### Added

- `store` in an app's description: the file its store is, when it is not `state/<name>.db` in its home.
- A migration may be a function given the store, for what SQL alone cannot say, such as adding a column only
  where it is missing. A store with tables made before the kit has had no migration run: make its first one
  able to meet them.
- `maxBody`: the most a request to the app's own routes may carry (64 MB when left out). A call stays 1 MB.
- `gate`: asked first about every request on the page port, before a call, the events or a route. What it
  answers is the answer.
- `started`: called once when the core starts, before it listens, and not by the other commands. What it
  returns is called when the core stops.
- `env`: the names of the variables that set the two ports, for an app whose `<NAME>_PORT` already means
  something else.
- A route is given `events()`: the caller's events as server-sent events, to answer with at an address of the
  app's own, for a page that listens with `EventSource`.
- `proxyIdentity` and `tailscaleIdentity` take `{ nobody: "<role>" }`: a request the proxy names nobody for
  is then a person with that role and the id `""`, who may call the methods with that role in `who`.
- `open(def, home)`: an app with no ports, for its tests. `fetch` answers as the page port would.
- On the command line a text field given as `-` is read from standard input: `photos note add - < list.txt`.
- `headerWords`: a header's words with the mail-header encoding (`=?utf-8?q?…?=`) undone.

### Changed

- `GET /events` on the page port is the kit's only when a WebSocket is asked for. Any other request for it
  goes to the app's routes and the page's files, like every other address.
- `tailscaleIdentity` gives the login in lower case. An app that kept people by their login as Tailscale
  wrote it finds them under the lower-case one.

### Fixed

- `tailscaleIdentity` decodes a name with letters outside ASCII, which Tailscale sends encoded.

## 0.1.0 (2026-11-30)

### Added

- The first version. An app declares its methods once and is a core with a SQLite store, a command line, a
  page and MCP tools (over stdio and HTTP), with the owner's token, access tokens for agents, people known
  through a sign-in proxy, and live events.
- `spacemonkey new <name>` writes a new app with sample methods, a page and a test.
