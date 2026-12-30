# spacemonkey

One shape for every self-hosted service. You declare what your app can do once, as a table of methods, and
spacemonkey makes it four things at the same time:

- a **core**: a background service with its own SQLite store, on 127.0.0.1;
- a **command line**: every method is a command, with its fields as flags;
- a **page**: your HTML, bundled and served, calling the same methods as whoever is signed in;
- **MCP tools**: every method you let agents call, over stdio or HTTP.

It is a library for [Bun](https://bun.sh). It uses [zod](https://zod.dev) for method inputs,
Cedar for permissions, OAuth 2 Server for app connections and tofu for the administration page.

## Start an app

```sh
bunx github:jorgeper/spacemonkey new photos
cd photos && git init -b main && bun install
git add -A && git commit -m "A new app"

bun src/main.ts install   # a copy in ~/.photos/app, started, with the command `photos`
```

On Windows, use a new, dedicated local folder for the app's home. Installing gives the
current account private access to a new folder. If you supply a populated folder,
check its access rules first. Its existing Windows permissions are kept.

Then, anywhere:

```sh
photos note add "milk and eggs"
photos note list
photos help
```

The new app has three sample methods, a page that lists and adds notes, and a test. Replace them with your own.
It also has what every app's repo has: an `AGENTS.md` with the table the `dev-*` skills read and a pointer to
the kit's rules, a `CLAUDE.md`, a README, a changelog, a manifest, and icons drawn from its name (its first
letter on a colour) until it has a drawing of its own under the same file names.

## The rules, and where an app departs from them

`RULES.md` ships in the package and says what every app has and how one is built. An app's `AGENTS.md` points
at it in `node_modules`, so an agent working on the app reads the rules of the version the app pins.

```sh
bun run standard                                         # in an app: `spacemonkey check`
bunx github:jorgeper/spacemonkey check ../photos         # any app's folder, against the newest kit
bunx github:jorgeper/spacemonkey check ../photos --json
```

It reads the folder's files and runs none of them. It says where the app departs from the rules, each in a
sentence with what puts it right, and ends with 1 when anything does: a kit or Tofu that is not pinned to a
release, is behind or is patched; a missing `AGENTS.md`, README, changelog, icon or manifest; a page without
the kit's settings or with no bar; a `package.json` with no version or no `standard` script; and whatever the
app does for itself that the kit does for every app (installing, a launcher in `bin`, commands under the
kit's names, the network, start at sign-in, sign-in, its own address, ports or administrator, a copy
of the list of commands that run without settings, a theme choice, a version written out, a Linux
install). As JSON it gives the same as
`{ app, folder, kit, look, findings: [{ id, says, fix }], marked: [{ id, file, line }] }`. Comments are left out
before the code is read, and `marked` is what was passed over on a line the app marks as looked at
(`// spacemonkey check: not linux. Why.`; see `RULES.md`).

## An app is one table

```ts
// src/methods.ts
import { method, RpcError, type Table } from "spacemonkey";
import { z } from "zod";

export const migrations = ["CREATE TABLE album (id INTEGER PRIMARY KEY, title TEXT NOT NULL) STRICT"];

export const methods: Table = {
  "album.list": method({
    about: "The albums.",
    who: ["member", "agent"],
    run: ({ db }) => db.query("SELECT id, title FROM album").all(),
  }),
  "album.create": method({
    about: "Make an album.",
    who: ["member"],
    changes: true,
    input: z.object({ title: z.string().min(1).describe("The album's title.") }),
    run({ db, emit }, { title }) {
      const album = db.query("INSERT INTO album (title) VALUES (?) RETURNING id, title").get(title);
      emit({ type: "album", album }); // every open page hears it
      return album;
    },
  }),
};
```

```ts
// src/main.ts
import { app } from "spacemonkey";
import { methods, migrations } from "./methods.ts";

await app({ name: "photos", title: "Photos", port: 4900, methods, migrations, web: new URL("./web", import.meta.url).pathname });
```

That is the whole program. What it is depends on how it is run:

| You run | It is |
|---|---|
| `photos serve` | The core: opens the store, runs the migrations, listens on both ports. |
| `photos album create Trips` | The command line: checks the words against `album.create` and asks the running core. A text field given as `-` is read from standard input; `--json` prints the result as JSON, `--params '{…}'` gives the whole input at once, and after `--` every word is a word. |
| `photos mcp` | An MCP server over stdio, with one tool for each method agents may call. |
| `photos setup`, `help`, `version` | The kit's own. |

Every app also has `me` (which tells the administrator where Administration is, in `administration`), `status` (which says the core's address on this computer, in `core`: where a program that holds a token sends its calls), and `token create`, `token list` and `token revoke`. An app's own
`status` takes the place of the kit's (to say the core's address too, it keeps the core `started` is handed, and gives its `coreAddress`), and its `commands` (one word or a few, like `album delete`) come
before its methods and before the kit's own commands, `serve` and `help` included. What the command line prints is made
inert first: a stored name cannot move the cursor or clear the screen.

A command line can also be signed in to someone else's app as a person: `run(def, args, io, { page: { address,
bearer } })` calls through that page, with a bearer the app's `identify` knows, and `events(def, target)` opens
the events socket of either port.

## An API that only grows

Anything written against an app (another program, a phone app, an agent's habits) keeps working as long as
the app's API only grows. A method says what it gives as well as what it takes:

```ts
const Album = z.object({ id: z.number().int(), title: z.string() });

"album.create": method({
  about: "Make an album.",
  input: z.object({ title: z.string().min(1) }),
  output: Album,
  run: ({ db }, { title }) => /* typed: must give an Album */,
}),
```

With `output`, the answer is checked like the input: a field it does not name is left out, and an answer that
does not fit is an "internal" error, logged with the field's name. Without it, the answer is whatever `run`
returns.

One test holds the app to what it has given out:

```ts
import { checkApi } from "spacemonkey";

test("the API only grows", () => {
  expect(checkApi(def, join(import.meta.dir, "..", "api.json"))).toEqual([]);
});
```

`api.json` is every method with who may call it, what it takes and what it gives, written on the first run
and kept with the code. It is also what to write a client from. After that:

| What changed | The test |
|---|---|
| Nothing | passes |
| A new method, a role let in, a new input field that may be left out, a new output field, a looser limit | fails until `SPACEMONKEY_API=write bun test` writes the file again |
| A method gone or closed to a role, a tool renamed, an input that asks for more or lost a field, an output that lost a field or changed its kind | fails, saying each one; `SPACEMONKEY_API=break bun test` keeps it, when it is meant |

So a caller should ignore fields it does not know, and a break is something you decide, not something that
slips in. `apiOf(def)` gives the API as it is written now and `breaks(before, after)` the sentences, for a
tool of your own. An app's own routes are not in the file: only its methods are.

## Who may call what

Each method says who may call it, in `who`. The check is made by the core on every call, wherever it came from.

| Caller | Is | May call |
|---|---|---|
| **owner** | Whoever holds the token in `~/.photos/.env`: the command line on the same machine. | Everything. |
| **agent** | Whoever holds an access token made with `photos token create <name>`. | Methods with `"agent"` in `who`. |
| **a person** | Whoever `identify` says is looking at the page, with the role it gives them. | Methods with their role in `who`. |
| **the administrator** | The one person who administers the app: the person who installed it, or the login `[admin] login` names. They are a `member`. | Those, and methods with `"administrator"` in `who`. |

A method with no `who` is the owner's alone, so a method you forget to decide about is closed, not open.
`"*"` in `who` means anyone who got in. To anyone but the owner, a method that does not exist is refused
exactly like one they may not call.

`"administrator"` is for what only the person who looks after the app should change from its page: where it
keeps files, a schedule. On a tailnet everyone Tailscale names is a `member`, so `who: ["member"]` opens a
setting to all of them; `who: ["administrator"]` keeps it to one. It is not a role: nobody is the
administrator by what `identify` calls them, and an app connected in their name is not either. The
administrator is always a `member`: where an app's `identify` gives that login another role, nobody on the page
is the administrator, and such a method is the owner's alone. `api.json` and
Administration's Methods show the word as they show the others.

## Two ports

Both listen on 127.0.0.1 only.

- **The core port** (`port`) is for programs on the same machine that hold a token. It has `POST /rpc`,
  `GET /events` (a WebSocket, the owner only) and `POST /mcp`. Never publish it: it refuses any request that
  came through a proxy.
- **The page port** (`port + 1`) is for people, through whatever you publish in front of it. It serves the
  page, `POST /rpc` and `GET /events`. It never accepts a token, so nothing the owner alone may do can be done
  through it. A call from another site's page is refused.

Who a request on the page port comes from is the kit's to say, unless the app gives `identify`. It goes by
`[network] mode` in config.toml:

| `mode` | Reached at | Who is looking |
|---|---|---|
| `local` (when nothing is said) | `http://127.0.0.1:<page port>` | Whoever opened a link from `photos web link` in that browser: the person who installed the app. |
| `tailscale` | `https://<host>`, the app's own name on the tailnet | Whoever Tailscale Serve names. |
| `dev-tunnel` | `https://<host>`, the tunnel's name, and still this computer | As for `local`, with a link made for the tunnel's address. |

The person who installed the app is one person to it on all three. Their id is written once, in
`[installer] id`, the first time the app is installed or started: the account on this computer, or, in a
home that was already on a tailnet, their login there. `[installer] names` lists every name that means
them, and the tailnet's set-up adds their login to it. By the link, or as any of those names, they are
signed in under that one id, so what they made stays theirs when `network` is switched, in either
direction. Everybody else on a tailnet is who Tailscale says. An app with things already filed under some
other name says so before it is first started, by writing `[installer] id` itself. None of this is read
into an app that gives `identify`: its names for people are its own.

A link works once, for five minutes, in the browser that opens it, which stays signed in until it is unused
for 90 days. `photos web sessions` lists the signed-in browsers and `photos web revoke <id>` signs one out.
`host` in `[network]` is the name alone, without a scheme or a port. A request that reaches the page some
other way than the mode says is refused.

A browser that is not signed in is shown how to sign in at whatever page it asks for, and is taken back to
that page once a link has signed it in. On a tailnet there is nothing to sign in with: a request Tailscale
names no one for is told so. Either way it gets none of the app's pages and nothing from its `routes`, only the
page's other files (an icon, the manifest, the script), which a tab or a home screen asks for first.

An app's own `identify` takes the kit's place. `tailscaleIdentity()` reads the headers Tailscale
Serve adds (with `{ nobody: "guest" }`, a request with no login is a person with that role, not nobody); `proxyIdentity({ id: "x-user" })` reads another proxy's; or write your own function from a request
to a person. These headers are only as true as the proxy: any program on the same machine can reach the page
port and write them itself.

`bun src/main.ts setup` and then `bun src/main.ts serve --as you`, in the folder the code is in, run it
there without installing it, and take everyone who opens the page to be `you`: for trying a change.

## Installing, and what runs

The folder an app's code is worked on in is never what runs. Installing copies the code into the app's home,
installs what it depends on, starts it and checks that it answers:

```sh
bun src/main.ts install            # in a worktree: its files as they are, uncommitted changes and all
bun src/main.ts install            # in the main checkout: `main`, as it is committed
photos install main                # anywhere, once installed: `main` of the folder it was installed from
photos install release             # the newest release (the highest `vX.Y.Z` tag where the code is published)
photos install release 1.4.0
photos install main --plan         # what it would do, as JSON, and nothing done
photos rollback                    # back to the build before, and to the data saved when it was replaced
photos rollback --keep-data        # back to the build before, with the data as it is now
```

- `--plan` also names the home it would install into (`home`, and `usualHome`: whether that is `~/.photos`), says
  why the app cannot start at sign-in there when it cannot (`whyNoStartup`), and gives the id the person who
  installs it has to the app (`installer`). That id is never changed once written: when `written` is false, this
  install writes it, so look at it first when the data already has rows filed under another name.
- The copy before is kept (`app.previous`), and `rollback` changes the two over: run again, it goes forward.
- `install` and `rollback` move those folders, and the data's (`state`) when saved data is put back. Windows
  does not let go of a folder someone stands in, so typed in one of them there, both say to run the command
  from another folder and change nothing.
- Whatever fails once the app is stopped, what was done is taken back, the app is started again when it ran,
  and what is said is how things then stand: a copy that could not be put back is named, and an app that did
  not start again is not said to be running.
- A build that does not start is taken out again, and what ran before runs again.
- When the new build changes the store's tables, the app's or the kit's own, the data is saved in `backups`
  first, and `rollback` puts it back (what was written since is kept beside it). `--no-backup` skips it, and
  `--remember` with `--backup` or `--no-backup` settles it for this app's later changes to the tables
  (`[install] backup` in config.toml).
- `--backup` saves the data whatever the tables do. The kit sees only the store: use it when a build changes
  what the app keeps in other files in `state`. `rollback` then puts all of that data back too;
  `rollback --keep-data` leaves it as it is now.
- The first install gives the app its command, and makes it start when you sign in to the computer
  (`--no-startup` leaves that out; `photos startup on` and `off` change it later). On Windows that is a task
  in Task Scheduler, under `Space Monkey`, that runs the app with no window. On macOS it is a
  file in `~/Library/LaunchAgents`, `spacemonkey.photos.plist`, read at the next sign-in.
- An app's ports come from its name when it is made. When another program has them on a computer, installing
  moves the app to the next free pair and writes them in config.toml.
- `photos start`, `stop` and `restart` are the installed app in the background; what it says goes to
  `logs/serve.log`. It goes on when the terminal it was started from is closed, also on Windows, where a
  terminal may end all that was started in it: the app is started outside it, and where Windows does not allow
  that, the command says that the app stops with the terminal. `photos serve` is in the terminal and ends with it.
- Stopping asks the core to stop and gives it thirty seconds. An app with something of its own to close (a
  second store, say) gives it back from `started` as a function; when that answers with a promise, the core
  waits for it before it closes the store and ends.
- Only the app's own core is ever stopped. The home's lock says which process that is, with when it started; a
  lock left behind by a core that ended badly may name a number the system has since given to another
  program, and that one is left alone. When it cannot be told which it is, `stop`, `start`, `install` and
  `rollback` change nothing and name the lock: run the command again, or delete the file when the app is not
  running.
- The installed app is run with `--no-env-file`: a `.env` in the folder the command is typed in is not read.
  An app's secrets are in the `.env` in its home.

### An app installed before the standard

An app that had an installer of its own may have left things that still act after `install`. Installing
says so when it finds the first of them; the others are looked for by hand, and taken away once the old app
is stopped:

- **A folder on the PATH** (a checkout's `bin`, say) with a command of the app's name. When it comes before
  the folder the kit writes in, `photos` still runs the old code. Installing names the file and its folder.
- **A start at sign-in**: a shortcut or script in the Startup folder, or a task in Task Scheduler outside
  `Space Monkey`. It would start the old code beside the installed copy, or in its place.
- **A program it kept running beside it**, such as a Tailscale node of its own, started the same way. The
  app can go on as that device: see `network tailscale --from`, below.

## How the page is reached

```sh
photos network                 # how it is now
photos network local           # this computer only
photos network tailscale       # https://photos.<your tailnet>.ts.net, for the people of your tailnet
photos network tailscale --from <folder>   # the same, as the device the app already has, kept in that folder
photos network dev-tunnel      # https://<tunnel>.devtunnels.ms, for the account that made the tunnel
```

Each sets up everything a program can, and writes `[network]` in config.toml. Where only you can go on (a
sign-in in a browser, approving a new device) it says what to do in one sentence and ends with exit code 3;
run it again afterwards and it goes on from there. The core and the page never listen anywhere but on this
computer.

- **Tailscale.** The app gets a device of its own on your tailnet, under its own name: a second Tailscale
  that runs beside the app, in the app's home, with no network adapter and no administrator rights. Tailscale
  says who is looking, and the login that set it up is written as the app's administrator (`[admin] login`).
  An app that already had a device, from an installer of its own, goes on as that one: stop the Tailscale
  daemon that runs on the device's folder and take away what starts it at sign-in, then give the folder with
  `--from`. What the device is, is copied into the app's home, so its name and address stay as they were and
  nobody signs in again. Two must never run as one device: nothing is copied while a daemon still runs
  there, or while one runs whose folder the system does not show (one started as administrator), and
  afterwards the old folder's `tailscaled.state` is renamed `tailscaled.state.carried`, so that nothing
  started there is that device again. A device that was signed in before is never named again: it keeps the
  name it has on the tailnet, whether or not that is the app's, and is waited for while it starts. One that
  has to be signed in again, its key having run out, is signed in under the name it had.
  When the app has already joined as a second device (`photos-1`, the old one holding the name): run
  `photos network local`, delete `~/.photos/tailnet`, run `photos network tailscale --from <folder>`, and
  remove `photos-1` in Tailscale's admin console.
- **Dev Tunnel.** The app gets a tunnel of its own, which only the account that made it can open, and the
  tunnel's host runs beside the app. In the browser, `photos web link` then signs you in to the app itself.

## What every app has

- **Administration**, at `/admin` on the page port, for its administrator: the person who installed it. With
  the sign-in link that is whoever signs in; on a tailnet it is the login `[admin] login` in config.toml
  names, and with none named only the owner, on the command line. An app that declares `permissions` gets
  roles, people and connected apps besides, at the same address and with the same administrator unless it
  names others. See `ADMIN.md`.
- **Where it is and who administers it**, for the app's own code: `installation(def)` gives `address` (the
  name on the tailnet or the tunnel, else `http://127.0.0.1:<the page's port>`; null when there is none to give
  out), `administrator` (null when there is none yet), `provider`, `network` and `ports`, by the rule the kit
  itself goes by. An app asks it for a link it prints or a member it names, in a command or while it builds
  its definition, and never reads the kit's sections of `config.toml`. It answers for the definition it is
  given: an app that asks before its definition is built gives the same `name`, `port`, `pagePort`, `env`,
  `identify` and `permissions.admin` that definition will have. In a running core they are `core.address` and
  `core.administrator` (and `core.coreAddress` is the core's own address, on this computer), and an app's `resources`, `facts` and `person` are handed both. In a home whose `config.toml`
  cannot be read it gives no address and no administrator (both null), and never refuses.
- **`about`**, a method anyone let in may call: the app's version, the Space Monkey and Tofu versions, and
  the build it runs. The build is what installing wrote in `build.json` beside the code: a release, `main` at
  a commit, or a worktree by name, marked when it had uncommitted changes. With no such file the app is run
  from its source folder.
- **Its name as people read it**: `title` in the definition (`name: "photo-box", title: "Photo Box"`). The
  sign-in page, Settings, Administration and what the commands say use it; commands, folders and the app's
  device on the tailnet keep `name`. Left out, `name` is used everywhere.
- **Settings**, for a page that uses tofu:

  ```ts
  import { settings } from "spacemonkey/settings";

  button.onclick = async () => (await settings({ groups: [/* the app's own pages */] })).open();
  ```

  It gives the theme (system, light, dark), About with the versions and the build, the way to Administration
  for the administrator, and Sign out where the kit signed the browser in. `groups` are tofu's
  `SettingsGroup`s, shown first.

## The page

For a personal installation, `new BrowserSessions(home, name, pagePort)` keeps browser
sign-ins under the app's private home, outside the data restored on rollback. After
validating a one-time link, send `sessions.issue(req, origin, owner, admin)` as
`Set-Cookie`. In the gate, check the origin and trusted proxy first, then call
`sessions.read(req, origin, owner)`. Use the verified proxy login for `owner` and
an empty string only for loopback. A missing or expired sign-in returns `null`.

The page renews the cookie on successful private responses. Sign-ins expire after
90 days of inactivity. Add `...browserCommands(home, name, pagePort)` to `commands`
for `web sessions` and `web revoke <id>` or `web revoke --all`. Close the store with
`sessions.close()` when the service stops.

`web` is a folder with an `index.html`. Its scripts and stylesheets are bundled once at start, TypeScript and
packages included. The page talks to the core with the kit's client:

```ts
import { call, events } from "spacemonkey/web";

const albums = await call("album.list");
events((event) => { /* something changed: draw again */ });
```

A new app's page uses [tofu](https://github.com/jorgeper/tofu) for its look, as Administration does. An app's
own page does not have to: any HTML works.

Requests that are not calls (an upload, a download) go in `routes`, a function from the request to a response.
It is told who is asking, and `events()` gives that person's events as server-sent events, for a page that
listens with `EventSource`. A request may carry 64 MB, or what `maxBody` says.

Where the kit signs people in, `routes` is asked only about requests from someone who is signed in. An app
with an address anyone may ask for (a page that is public, a webhook) says which in `anyone`, a function from
the request to yes or no; for those requests the caller is `null`. An app with its own `identify` is asked
about every request.

A route can also take a request as a WebSocket of its own, for a page that streams to the app (audio, say):

```ts
routes: (req, ctx) => {
  if (new URL(req.url).pathname === "/api/listen") {
    return ctx.socket(req, {
      open(ws) { /* ws.caller is who opened it */ },
      message(ws, data) { /* a string, or an ArrayBuffer */ ws.send("got it"); },
      close(ws, code, reason) {},
    });
  }
}
```

Before the upgrade the kit checks it as any request: the `gate`, then that it comes from the page itself or an
origin in `[page] origins` (a browser on another site cannot open it), then that `identify` knows the caller.
A refusal is a plain HTTP answer (401, 403), never a socket. A message over `maxMessage` bytes (1 MB unless
the handlers say more, up to `maxBody`) closes the socket with 1009, and one with no message either way for
`idleSeconds` (120) with 1001. Stopping the core closes its sockets. The log says when each opens and closes,
who opened it and for how long, never what was sent.

An app can also write its page itself: with no `web`, its routes answer every address on the page port.
`started` is where it makes what that takes (it is run by `serve` alone, before the ports open), and `gate`
is asked about every request before anything else, for what the app never serves at all.

## Agents

```sh
photos token create helper     # printed once
```

- **Over stdio**, for an agent on the same machine: run `photos mcp` with the token in `PHOTOS_MCP_TOKEN`. With
  the variable not set, it is read under the same name from `~/.photos/.env`, so that the agent's own
  configuration need not hold a token.
- **Over HTTP**: `POST http://127.0.0.1:4900/mcp` with `Authorization: Bearer <token>`.

Local tools are methods open to `"agent"` (including `"*"`), subject to the caller's permissions.
On the OAuth `/mcp` endpoint, only `remote: true` methods available to the signed-in member and the
current grant are offered.

### An interactive answer with MCP Apps

Give just the methods that have a view a `ui`. For example, Photos can show an album count in chat
without serving its whole page or giving the view the caller's token:

```ts
let page: Promise<string> | undefined;
const count = method({
  about: "How many albums there are.",
  who: ["agent"],
  ui: {
    resourceUri: "ui://photos/count-v1",
    html: () => page ??= Bun.file(new URL("./dist/count.html", import.meta.url)).text(),
    visibility: ["model", "app"],
  },
  run: ({ db }) => db.query("SELECT count(*) AS albums FROM album").get(),
});
// In the app's methods: { "album.count": count }
```

Bundle one HTML document with its styles and scripts in the app. For instance, put a `<button id="count">`
in the document and bundle this script with the [MCP Apps SDK](https://apps.extensions.modelcontextprotocol.io):

```ts
import { App } from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "Albums", version: "1.0.0" }, {});
const button = document.querySelector<HTMLButtonElement>("#count")!;
function show(count: unknown) {
  button.textContent = typeof count === "number" ? `${count} albums · Refresh` : "Try again";
}
app.ontoolresult = (result) => show(result.structuredContent?.albums);
await app.connect();
button.onclick = async () => {
  try {
    const result = await app.callServerTool({ name: "album_count", arguments: {} });
    show(result.structuredContent?.albums);
  } catch {
    show(undefined);
  }
};
```

`html()` takes no arguments and returns a string or a promise of one. Hosts can fetch and cache it
before a call. Keep credentials and user data out of it. Reuse the same loader for a shared URI and
change the URI when a cached view would no longer fit the result. `visibility` defaults to both:
the host offers `"model"` tools to the model and `"app"` tools to views on this connection.
This is not authorization: use `who` and permissions as usual. A host may decline a refresh.

On `initialize`, offer `text/html;profile=mcp-app` in
`capabilities.extensions["io.modelcontextprotocol/ui"].mimeTypes`. With a visible view the server
answers with that extension and `resources`. `tools/list` links the view in `_meta.ui.resourceUri`;
`resources/list` and `resources/read` use only this caller's tools. HTTP requests stand alone:
send the bearer token on every request; there is no session ID or saved host capability. With views, the stdio command also
asks the running core for discovery and reads, so permission changes take effect on the next request.

The host sends the sandboxed view the tool result. For a successful tool with a view, `structuredContent`
is the method's object, or `{ value: result }` for arrays, scalars and null. The usual text or formatted
JSON still works in hosts without views. Errors and tools without `ui` keep their text-only answers.

## The plugin

This repo also holds a plugin, `spacemonkey`, for Claude Code, Copilot CLI and Codex, in [`plugin/`](plugin/).
It is for a session that works in an app's repo, and has one skill: iconography, which draws the app's icons
in the family's style, the colour one for launchers and home screens and the one-ink one for trays and menu
bars. [`plugin/README.md`](plugin/README.md) says how it is used, and how it is installed, also from a clone
of the kit you already have.

The plugin is not in the package an app installs (`node_modules/spacemonkey`), and an app without it lacks
nothing: its icons stay the ones drawn from its name.

## Where things are kept

| | |
|---|---|
| `~/.photos/app` | The installed code, a copy, with `build.json` saying which build it is. |
| `~/.photos/app.previous` | The copy before it, for `rollback`. |
| `~/.photos/install.json` | What installing last did: the build, the one before, where the code comes from. |
| `~/.photos/.env` | The owner's token. Also the token `photos mcp` calls with (`PHOTOS_MCP_TOKEN`), when it is kept here and not in the environment. |
| `~/.photos/config.toml` | Settings. `[core] port`, `[page] port` and `origins`, `[network] mode`, `host` and `tunnel`, `[admin] login`, `[installer] id` and `names`, and `[install] backup` are the kit's, and the kit writes them; other sections are the app's, given to each method as `ctx.config`. When the file cannot be read, or the app says its own section is wrong, only the commands that need no setting run in that home: see below. |
| `~/.photos/state/photos.db` | The store. |
| `~/.photos/backups` | The data as it was before an install that changed its tables, or that was asked to save it (`--backup`). |
| `~/.photos/tailnet` | The app's own Tailscale device, when it is on a tailnet. |
| `~/.photos/logs/core.log` | One JSON line per event; anything that looks like a secret is left out. |
| `~/.photos/logs/serve.log` | What the app in the background says, and the programs beside it. |

`PHOTOS_HOME`, `PHOTOS_PORT` and `PHOTOS_PAGE_PORT` override the folder and the ports.

A `config.toml` that cannot be read is never taken for an empty one: the ports, the network and the person
who installed the app would all be guessed. Every command then refuses, the app's own included, naming the
file and what is wrong in it. Only `help`, `version`, `setup`, `stop` and `startup` run, by their first
word, so the app can still be stopped. From code, `start`, `open` and `call` refuse the same way.
`installation()` never refuses, so that an app that asks it while building its definition keeps those
commands: it gives no address and no administrator. An app reading its own section with `loadConfig` gets no
values and a `problem`; it need not check, since no core is started there and none of its commands is run.

An app's own section can be wrong in a file that can be read. The app says so in `configProblem`, and the
kit then refuses in the same way, with the same commands left running:

```ts
const own = z.object({ folders: z.array(z.string()) }).optional();

await app({
  name: "photos",
  configProblem: (config) => (own.safeParse(config.photos).success ? null : "`[photos] folders` takes a list of folders"),
  // …
});
```

Every other command then says that the file, by its full path, is wrong, with those words. The app keeps no
list of commands and prints no refusal. One that needs its section while it builds its definition takes a
wrong one for an empty one there, so that `help` and `stop` still have a definition to run on.
`installation()` answers as usual, since the kit's own sections can be read.

An app writes its own section, the one under its name, with `setOwnConfig`, in a method, a test or a script:

```ts
import { method, setOwnConfig } from "spacemonkey";

"folders.set": method({
  about: "Say where photos are kept.",
  who: ["administrator"],
  changes: true,
  params: z.object({ folders: z.array(z.string()) }),
  run: ({ home }, { folders }) => setOwnConfig({ name: "photos", configProblem }, home, { folders }),
}),
```

Several settings given together are written together or not at all, `null` takes one out, and every other line
stays as the person wrote it. A setting is a text, a number, a yes or no, or a list of texts. It refuses, and
changes nothing, when the file cannot be read or when `configProblem` would call the outcome wrong. In a
method that is a fault nobody is told the words of, so the method checks what it is given first. The kit's own
sections cannot be written with it, and a secret goes in `.env`, with `setEnv`. `ctx.config` is the file as it
was when the core started: a method that must see what was written since reads `loadConfig(home).values.photos`.

An app that kept such settings in `.env` moves them once: where its section has no value yet, it writes what
`readEnv(home)` gives there with `setOwnConfig`, and from then on reads the section alone.

An app with a store from before it used the kit says where it is in `store`, and makes its first migration
one that can meet the tables already there. `env` names the port variables when the app has its own.

One app calls another on the same computer with `call({ name: "photos", port: 0 }, "album.list")`: the port is
read from the other app's home, where the first install writes it, and `0` says that this app knows no usual one. When
there is no core to ask, it refuses with a `CliError` whose `code` says why: `not_set_up` (the app has no home
here), `no_port` (nothing names its port) or `not_running`. The sentence says what puts it right.

In an app's tests, `open(def, home)` is the app with no ports: `core.call(...)` for its methods and
`fetch(request)` for what the page port would answer.

## Not built yet

- Installing, the network and starting at sign-in are tried on Windows only. They are built for macOS too,
  and have not been run on a Mac yet. There, `network tailscale` needs `brew install tailscale`: the
  Tailscale app does not have the program an app's own device runs on.
- `network dev-tunnel` follows the Dev Tunnel tool's own help, and has not been run against a real tunnel
  yet: it ends by asking the page through the tunnel, and says so when that does not answer.
- The page's fonts are written into its stylesheet, which makes a tofu page's sheet about 500 KB.

## Working on it

```sh
bun test
bun run typecheck
```

### A private HTTPS address alongside local RPC

For a service with `permissions.origin` set to a loopback HTTP origin on 127.0.0.1 and `resourcePath: "/rpc"`, set `permissions.rpcProxyOrigin` to one exact HTTPS origin such as `https://notes.example.net`. Both origins use the same client registry and roles. Clients discover the issuer at the address they use. Each code, token and grant is valid only there.

Use a host-preserving reverse proxy that overwrites forwarding headers. The app must provide a `gate` that validates the proxy, session and browser origin before routing, and an `identify` function that authenticates people. The proxy must supply the configured host in both Host and X-Forwarded-Host and `https` in X-Forwarded-Proto. An address alone never grants administrative rights.
