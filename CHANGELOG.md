# Changelog

## Unreleased

### Added

- The kit's repo holds a plugin, `spacemonkey`, for Claude Code, Copilot CLI and Codex, in `plugin/`. It has one skill, iconography: it draws an app's icons in the family's style, the colour one for launchers and home screens and the one-ink one for trays and menu bars. `plugin/README.md` says how it is used and installed, also from a clone of the kit. It is not part of the package an app installs, and nothing changes for an app without it.

## 0.16.0 - 2026-12-28

### Added

- The administrator can remove a connected app, on the app's own page in Administration or with `photos admin change '{"op":"removeClient","name":"?"}'`. It is signed out for everyone and forgotten. Before, an app could be edited and never taken away.

### Changed

- Administration is arranged anew. Its first page has a row for each section, in three groups: "Who can do what", "Other apps (OAuth)" and "This app". Each person, role, connected app and method has a page of its own, with what can be done to it there: a role is given and taken away on the person's page, and an app is revoked for one person or removed on the app's page. A row opens its page, and the link above the title leads back; it is the same on a phone. Interfaces is called Methods, Audit is Activity, and Diagnostics and Data are in About; links to the old places still work. An app changes nothing for this.
- A new app's `AGENTS.md` puts its worktrees in `src-worktrees/<app>/`, one folder beside the one the clones are in, and no longer in a `<app>-work` folder beside the app. An app that is there already keeps its own row.

### Fixed

- On Windows, an app started by `install`, `start`, `restart`, `rollback` or `network` goes on when the terminal, the tab or the agent's session it was started from is closed. Before, a terminal that ends all that was started in it when it closes ended the app too, with its tailnet node or its tunnel and with nothing in the log. Where Windows does not let the app be started outside the terminal, the command says that it stops with it. An app that is running already keeps the fault until it is started again by a kit that has this: move its pin and install it, or restart it once it is installed.

## 0.15.0 - 2026-12-23

### Added

- An app gives its name as people read it once, as `title` in its definition (`title: "Photo Box"`). The sign-in page, Settings, Administration, the page that approves a connected app and what the commands say then use it, where they said the command's name in small letters; `about` and `status` answer it as `title`. Commands, folders and the device on the tailnet keep `name`, and an app with no `title` is called by it as before. `settings()` no longer needs `name`. `spacemonkey check` says when an app has no `title` (`title`), so an app that passed before may have that finding now.
- `photos mcp` reads its access token from the `.env` in the app's home (`PHOTOS_MCP_TOKEN=…` in `~/.photos/.env`) when the variable of that name is not set, so an agent's own configuration need not hold a token. The variable still comes first. With a token in neither place, it says both.
- `photos status` says the core's address on this computer as well (`Core: http://127.0.0.1:4900`, and `core` with `--json`), so a README or a program can name a command for where to send, in place of a line in `config.toml`. An app with a `status` of its own has it in `coreAddress`, on the core its `started` is handed.
- `install --plan` says which id the person who installs the app would have and whether it is written already (`installer: { id, written }`), and which home it would install into and whether that is the usual one (`home`, `usualHome`).
- An app's `permissions.person` is handed where the app is and who administers it (`person(db, id, at)`), as `resources` and `facts` are, so an app whose people depend on either no longer asks `installation()` for them first.
- A method can be kept to the app's administrator: `who: ["administrator"]`. The owner and the administrator may call it and no other member may, the kit checks it with the rest of `who`, and `api.json` and Administration's Interfaces show it (`ADMINISTRATOR` from `spacemonkey` is the word). Before, a setting's method had to be open to every member and check for the administrator itself. An app with such a method changes its `who` and drops the check (a change `checkApi` reports as a break, which it is for the other members).
- An app can say what is wrong in its own section of `config.toml`: `configProblem(config)` in its definition answers a few words, or null. The kit then refuses as it does for a file it cannot read: `help`, `version`, `setup`, `stop` and `startup` run, and every other command names the file, says what is wrong and changes nothing. `start`, `open` and `call` refuse the same way from code. An app that kept its own copy of that list of commands, and printed the refusal itself, removes both; `spacemonkey check` finds such a copy (`own-refusal`).
- An app can write its own section of `config.toml`: `setOwnConfig(app, home, { folders: ["one"], depth: 3 })` writes `[photos]`, the section under the app's name, and leaves every other line as it was; `null` takes a setting out. All of them are written or none: a change that `configProblem` would call wrong is refused. An app that wrote TOML by hand, or kept a setting that is no secret in `.env`, can use this instead. The kit's own sections stay the kit's to write. `spacemonkey check` finds an app that writes the file itself (`own-config`), so an app that passed before may have that finding now.
- On macOS an app can start when you sign in: `startup on` and `off`, and by default on the first install. Built, and not yet tried on a Mac.

### Changed

- A new app starts on Tofu 0.34.0, and the kit uses it too, so `spacemonkey check` says so of an app on an older one (`look-behind`).
- The rule that no size is written out in an app can be kept: Tofu 0.34.0 has tokens for how wide a small thing is (`--t-short-w`, `--t-label-w`, `--t-note-w`, `--t-cell-w`), and the rules name them, say what to do when none is near, and say that `spacemonkey check` does not look for a colour, a size or a font written out. A new app's own style no longer writes one.
- The rules say which file names are only a new app's: `src/main.ts`, `src/app.ts`, `src/methods.ts`, and the page's `app.ts` and `app.css`. An app that has the same things under other names keeps them, and `spacemonkey check` says nothing of it, as before.

### Fixed

- What a method's command, `web link`, `call` and `events` say when an app is not running or not set up names the commands people use, `photos start` and `photos install`, where it named `photos serve` and `photos setup`.
- `install --plan` no longer says `startup: true` where the app cannot start at sign-in, such as in a home that is not the usual one. `whyNoStartup` says why.
- `install --backup` saves the data whatever the store's tables do. Before, it saved nothing unless they changed, so an app that keeps files of its own in `state` could not ask for a copy. With no data there yet, it says that none is saved.
- An install that only adds the kit's own tables to the store counts as a change to it: the plan says `database: "changes"`, and the data is saved first. Before, a store made by an older kit got new tables with nothing saved.
- A required field that is a yes or no can be typed as the word `true` or `false`, as `help` shows it: `photos schedule set true` for `photos schedule set <paused>`. Before, only `--paused` and `--no-paused` worked. Any other word is refused with a sentence that says what it takes.
- A yes-or-no flag typed with a value takes only `true` or `false`: `photos schedule set --paused=no` is refused with a sentence that says what it takes. Before, any word but `false` was taken as yes, so `--paused=no` and a mistyped `--paused=flase` turned it on with no message.
- In Settings, About, a long build name wraps beside "Build". Before, it was drawn over the label and cut at the row's edge.
- On macOS, installing an app that was linked with `bun link` no longer writes its command into the app's own code, and no `.cmd` file is left beside the command.
- On macOS, `network tailscale` no longer asks Tailscale for something only Windows has, which made it fail at the sign-in. Where only the Tailscale app is installed, it says to `brew install tailscale`.

### Breaking

- `call` and `events` refuse with the code `no_port` when nothing names the other app's port, where they said `not_running`. An app that calls another with `port: 0` and looks for `not_running` looks for `no_port` as well; one whose tests hold the sentences "Start it with `photos serve`" or "Run `photos setup`" puts `start` and `install` there. The README says how one app calls another.
- `"administrator"` in a method's `who` now means the app's administrator, and is no longer a role of an app's own. An app whose `identify` gives someone the role `"administrator"` gives them another word; a person with that role is no longer signed in.
- `admin.inspect` and `admin.change` say `"administrator"` in `who`, where they said `"member"` and refused everyone else anyway. Nobody loses anything, but the `checkApi` test of an app says `"member" may no longer call it` for both: run the tests once with `SPACEMONKEY_API=break` to take the new `api.json`.

## 0.14.1 - 2026-12-22

### Fixed

- An app is no longer started on a `config.toml` that cannot be read. Before, it started with every setting at its default, on the app's usual ports and under the wrong administrator. Now every command refuses, the app's own included, naming the file and what is wrong in it; only `help`, `version`, `setup`, `stop` and `startup` still run, so the app can be stopped. `start`, `open` and `call` refuse the same way from code. `installation()` gives no address and no administrator there (both null), where it said "this computer, administered by the computer's account". An app need not check the file itself.
- On Windows, `rollback` and `install` typed in a folder they move (the installed copy, the copy kept beside it, the data's folder) no longer stop the app and leave it stopped with a trace: they say to run the command from another folder, and change nothing.
- Whatever fails in `install` or `rollback` once the app is stopped, what was done is taken back and the app is started again when it ran. What is said is one or two sentences and never more than is so: a copy that could not be put back is named, and an app that did not start again is not said to be running. A copy of the data made for an install that never started is not left in `backups`.

## 0.14.0 - 2026-12-22

### Added

- `spacemonkey check` finds more of what an app does itself: a launcher in `bin` (`own-launcher`), commands under the kit's names such as `start` and `stop` (`own-commands`), a start through the Startup folder, scripts named `setup`, `trial` or `try`, a theme menu written in the page, a page with no `<tofu-shell>` (`bar`), a version written out in the code (`own-version`), the ports read from config.toml, and a `package.json` with no version or no `standard` script. The page's `index.html` is read as its code is. An app that passed before may have findings now; each says what puts it right.
- What an app's `started` gives back may answer with a promise. Stopping then waits for it before the store is closed and the program ends, so an app with a store of its own can finish what it is writing. `stop()` of a started or opened app answers with that promise; an app that closes at once is stopped at once, as before.
- `network tailscale --from <folder>` goes on as a device the app already has on the tailnet, from an installer of its own: what the device is, is copied from that folder into the app's home, so its name and address stay and nobody signs in again. Nothing is copied while a Tailscale daemon still runs on the folder, and afterwards the folder's `tailscaled.state` is renamed, so that nothing started there is the same device again.
- Installing says when another command of the app's name comes first on the PATH, with the folder to take off it: until then the app's command runs that one, not the installed copy. The README lists what an installer from before the standard may have left behind.

### Changed

- The rules say what an app whose icon is a picture does: its `icon.svg` carries the picture inside it, as data.
- A core is given thirty seconds to stop, up from ten, before it is ended the hard way.
- Installing or going back writes the task that starts an app at sign-in again when there is one, so it starts the app as this version does.

### Fixed

- `spacemonkey check` no longer takes a page that hears the theme change (the `tofu-theme` event) for one with a theme choice of its own, nor one that only reads which theme is on, and no longer says a bar shows a letter when its picture is in the bar's `logo` slot: it says the picture is not named as `logo="/icon.svg"`.
- `stop`, `restart`, `install` and `rollback` no longer take whatever process a leftover lock names for the app. On Windows the lock's process is now checked by when it started and what it runs, so a number the system gave to another program after a core ended badly is not stopped, and no longer keeps the app from starting. When it cannot be told whether the process the lock names is the app, those commands, and `start`, change nothing and say so, with the file to delete when the app is not running.
- `network tailscale` no longer signs in again, or names again, a device that was signed in before and is still starting: it waits for it, and says so when a minute was not enough. The device keeps the name it has on the tailnet, whether or not that is the app's, also when its sign-in ran out and it is signed in again. When Tailscale does not bring a device up, what it said is repeated.
- A Tailscale node or a tunnel's host is ended only when the process written down for it still is that program.
- `network local` names the device to remove in Tailscale's console by the name it has there, which need not be the app's.

### Breaking

- The installed app is run with `--no-env-file`, from its command, in the background and at sign-in: a `.env` in the folder the command is typed in, or beside the app's code, is no longer read. An app that counted on it reads the `.env` in its home (`readEnv`), where an app's secrets already are.

## 0.13.0 - 2026-12-22

### Added

- `installation()` and the core say who installed the app (`installer`): one id, the same on every network setting.

### Fixed

- The person who installed an app is one person to it, however they come in. Their id is written once in config.toml (`[installer] id`), with every name that means them (`names`): by the sign-in link, or under their login on a tailnet, they are signed in under that id. Switching `network` between this computer, a tailnet and a Dev Tunnel no longer makes them a stranger to what they made, in either direction. Other people on a tailnet are who Tailscale says, as before.

### Breaking

- In a home that has an administrator's login written (`[admin] login`) and is reached on this computer or through a tunnel, the sign-in link now signs in that login and no longer the Windows account name, and that person is the administrator. What was filed under the Windows account name there stays under it: to keep that name as the id, write `[installer] id` in config.toml before the app is started on this version.

## 0.12.0 - 2026-12-22

### Added

- `anyone` in an app's definition names the requests its `routes` also answer for someone who is not signed in: a page that is public, a webhook.
- `me` tells the administrator where Administration is (`administration`), for a page that links to it.
- An app marks a line that only names a word the check looks for, in a message or a list: `// spacemonkey check: not linux. Why.`, on that line or the one above. The check passes over it and says that it did, in words and in `marked` as JSON.
- `installation()` tells an app where it is and who administers it (`address`, `administrator`, `provider`, `network`, `ports`), by the rule the kit itself goes by, so an app no longer reads `[network]`, `[admin]` or the ports from `config.toml`. A running core has them as `core.address` and `core.administrator`, and an app's `resources` and `facts` are handed both. `spacemonkey check` finds an app that still reads those sections itself (`own-address`).
- An app that declares `permissions` may leave out `admin` and `provider`: they are then the installation's.

### Changed

- Where the kit signs people in, a browser that is not signed in is shown how at any page it asks for, not only at `/`, and is taken back to that page once a link has signed it in. On a tailnet, a request Tailscale names no one for is told why nothing is shown.

### Fixed

- The settings' link to Administration works from every page of an app, not only from one at the top of the site.
- `spacemonkey check` no longer takes what is said in a comment for something the app does: comments are left out before the code is read, in TypeScript, JavaScript, HTML and scripts alike. A product named in a sentence ("Tailscale Funnel") is not taken for the command either, and a bar named in an HTML comment is not read as the bar.
- Administration no longer says that an app which signs people in itself uses the kit's sign-in link or Tailscale: it says "The app's own sign-in", unless the app names a provider.

### Breaking

- Where the kit signs people in, an app that declares `permissions` and names no `origin` now has the address of the network it is set up on, so it has connected apps there: `/authorize`, `/token`, `/revoke`, `/mcp` and `/.well-known/*` are the kit's at that address, and Administration answers at that address only (on this computer alone `http://127.0.0.1:<the page's port>`, not `localhost`), as it already did for an app that names one. An app with routes of its own at those paths moves them. An app that signs people in itself (`identify`) is not changed: it still names its own `origin`.
- Where the kit signs people in, an app's `routes` are no longer asked about a request from someone who is not signed in, and such a request gets none of the app's pages: only the page's other files. An app whose `routes` answered an address for anyone (a public page, a webhook, an icon it serves itself) names those requests in `anyone: (req) => …`, or they are refused. An app with its own `identify` is asked about every request, as before.

## 0.11.0 - 2026-12-22

### Added

- `RULES.md` says what to do when Tofu has no part for a view: stop, say what is missing, and ask whether to add it to Tofu (with an issue there) or build it in the app this once.
- `spacemonkey check` says when an app's bar names no logo.

### Changed

- `spacemonkey check` lets an app pin a newer Tofu than the kit's, so a part added to Tofu can be used without waiting for a kit release. It still says when the app's Tofu is older.

### Fixed

- A new app's bar shows its icon beside its name. It showed the first letter of the name whatever icon the app had. In an app made before this, add `logo="/icon.svg"` to `<tofu-shell>` in `src/web/index.html`.

## 0.10.0 - 2026-12-21

### Added

- Every app has Administration at `/admin`, whether or not it declares `permissions`. The administrator is the person who installed the app; on a tailnet, the login `[admin] login` in config.toml names. Administration shows the app's version, the Space Monkey and Tofu versions, the build and the network.
- Every app has an `about` method, for anyone let in: its version, the Space Monkey and Tofu versions, and the build it runs (a release, `main` at a commit, or a worktree by name), read from the `build.json` installing leaves beside the code.
- An app that leaves `identify` out gets the kit's sign-in for the network `[network] mode` in config.toml names: Tailscale's word on a tailnet, and otherwise a link from `<app> web link` that signs one browser in, once, within five minutes. `<app> web sessions` and `<app> web revoke` list the browsers and sign them out.

- `<app> install` installs an app on the computer: a copy of its code in the app's home, from the worktree it is run in (uncommitted changes included), from `main`, or from a release (`install release [<version>]`). It installs what the code depends on, starts it, checks it answers and records the build. The copy before is kept, `<app> rollback` goes back to it, and a build that does not start is taken out again by itself. `--plan` says what an install would do without doing it.
- An install that changes the store's tables saves the data first, in `backups` in the app's home, and `rollback` puts it back (`rollback --keep-data` goes back to the code alone). `--backup` and `--no-backup` decide it for one install, and `--remember` for every one after.
- `<app> start`, `stop` and `restart` run the installed app in the background, and `<app> startup on` and `off` say whether it starts when you sign in to Windows. The first install turns that on unless it is given `--no-startup`.
- `<app> network local`, `network tailscale` and `network dev-tunnel` set up how the page is reached and write it in config.toml: a device of the app's own on your tailnet, under its name, or a Dev Tunnel of its own. Where only you can go on, such as a sign-in in a browser, it says what to do and ends with exit code 3; run again, it goes on from there.
- A new app is given ports from its name instead of the same two as every other, and installing moves an app whose ports are taken on a computer.
- `spacemonkey new` writes a whole app: an `AGENTS.md` with the table the `dev-*` skills read and a pointer to the kit's rules, a `CLAUDE.md`, a README, a changelog, a manifest so the page can be put on a home screen, and icons drawn from the app's name until it has its own.
- The rules for building an app ship in the package, as `RULES.md`: what every app has, the files of an app, how its page and its settings are laid out. An app's `AGENTS.md` points at the copy in `node_modules`, which is always the one for the version it pins.
- `spacemonkey check [folder]` says where an app departs from those rules, each in a sentence with what puts it right, or as JSON with `--json`. A new app runs it as `bun run standard`.
- A page that uses tofu gets its settings from `settings()` in `spacemonkey/settings`: the theme, About with the versions and the build, the way to Administration for the administrator, and Sign out. An app adds its own pages with `groups`. A new app has a Settings button in its bar that opens them.

### Changed

- A new app leaves sign-in to the kit, where it used to read Tailscale's headers whatever network it was on.
- A new app starts on Tofu 0.33.0, and the kit uses it too. From now on a new app is pinned to whichever Tofu the kit itself uses.
- A new app reads its version from `package.json` alone, and no longer has the sample permissions that were switched on by `NOTES_ADMIN` and `NOTES_ORIGIN` whatever the app was called. `ADMIN.md` shows how to declare them.

### Breaking

- `install`, `rollback`, `start`, `stop`, `restart`, `startup` and `network` are the kit's commands now. An app's own command of one of those names still takes its place, but a method with one of those names is no longer reached from the command line: rename it.
- A new app is installed with `bun src/main.ts install`, not with `bun link`. Installing removes the command `bun link` made for the app, which ran the folder the code is worked on in.
- `about` and every name starting with `admin.` are the kit's own: rename a method of your app that uses one.
- An app with no `identify` used to let nobody call through the page port. It now uses the kit's sign-in. To keep the page closed, give `identify: () => null`.
- Every app listens on its page port, the one after the core's, even with no page of its own.

## 0.9.0 - 2026-12-21

### Added

- Administration has Diagnostics and Data pages, showing whether the app answers, its address, where it stores its data and whether it declares a backup. Each Administration page can be linked to directly.
- Windows apps can keep browser sign-ins across restarts with `BrowserSessions`. Add `browserCommands` to let the owner list and sign out individual browsers.

- In Connected apps, edit a registered callback, permissions or resources. Changing a registration ends that app's existing connections and pending approvals so people can consent again.
- Give selected methods an MCP Apps view with `ui`. Hosts can show an interactive answer over stdio,
  local HTTP or OAuth, and clients without views still get text.

### Changed

- A new app starts on Tofu 0.32.0, and Administration uses it too.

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
