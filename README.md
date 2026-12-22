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
cd photos && bun install && bun link

photos setup              # makes ~/.photos and the owner's token
photos serve --as you     # the core, and the page on http://127.0.0.1:4901
```

On Windows, use a new, dedicated local folder for the app's home. Setup gives the
current account private access to a new folder. If you supply a populated folder,
check its access rules first. Setup preserves the existing Windows permissions.

In another terminal:

```sh
photos note add "milk and eggs"
photos note list
photos help
```

The new app has three sample methods, a page that lists and adds notes, and a test. Replace them with your own.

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

await app({ name: "photos", port: 4900, methods, migrations, web: new URL("./web", import.meta.url).pathname });
```

That is the whole program. What it is depends on how it is run:

| You run | It is |
|---|---|
| `photos serve` | The core: opens the store, runs the migrations, listens on both ports. |
| `photos album create Trips` | The command line: checks the words against `album.create` and asks the running core. A text field given as `-` is read from standard input; `--json` prints the result as JSON, `--params '{…}'` gives the whole input at once, and after `--` every word is a word. |
| `photos mcp` | An MCP server over stdio, with one tool for each method agents may call. |
| `photos setup`, `help`, `version` | The kit's own. |

Every app also has `me`, `status`, and `token create`, `token list` and `token revoke`. An app's own
`status` takes the place of the kit's, and its `commands` (one word or a few, like `album delete`) come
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

A method with no `who` is the owner's alone, so a method you forget to decide about is closed, not open.
`"*"` in `who` means anyone who got in. To anyone but the owner, a method that does not exist is refused
exactly like one they may not call.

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

A link works once, for five minutes, in the browser that opens it, which stays signed in until it is unused
for 90 days. `photos web sessions` lists the signed-in browsers and `photos web revoke <id>` signs one out.
`host` in `[network]` is the name alone, without a scheme or a port. A request that reaches the page some
other way than the mode says is refused.

An app's own `identify` takes the kit's place. `tailscaleIdentity()` reads the headers Tailscale
Serve adds (with `{ nobody: "guest" }`, a request with no login is a person with that role, not nobody); `proxyIdentity({ id: "x-user" })` reads another proxy's; or write your own function from a request
to a person. These headers are only as true as the proxy: any program on the same machine can reach the page
port and write them itself.

`photos serve --as you` takes everyone who opens the page to be `you`, for trying an app on one computer.

## What every app has

- **Administration**, at `/admin` on the page port, for its administrator: the person who installed it. With
  the sign-in link that is whoever signs in; on a tailnet it is the login `[admin] login` in config.toml
  names, and with none named only the owner, on the command line. An app that declares `permissions` names
  its administrator there, and gets roles, people and connected apps besides. See `ADMIN.md`.
- **`about`**, a method anyone let in may call: the app's version, the Space Monkey and Tofu versions, and
  the build it runs. The build is what installing wrote in `build.json` beside the code: a release, `main` at
  a commit, or a worktree by name, marked when it had uncommitted changes. With no such file the app is run
  from its source folder.
- **Settings**, for a page that uses tofu:

  ```ts
  import { settings } from "spacemonkey/settings";

  button.onclick = async () => (await settings({ name: "Photos", groups: [/* the app's own pages */] })).open();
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

- **Over stdio**, for an agent on the same machine: run `photos mcp` with the token in `PHOTOS_MCP_TOKEN`.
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

## Where things are kept

| | |
|---|---|
| `~/.photos/.env` | The owner's token. |
| `~/.photos/config.toml` | Settings. `[core] port`, `[page] port` and `origins`, `[network] mode` and `host`, and `[admin] login` are the kit's; other sections are the app's, given to each method as `ctx.config`. |
| `~/.photos/state/photos.db` | The store. |
| `~/.photos/logs/core.log` | One JSON line per event; anything that looks like a secret is left out. |

`PHOTOS_HOME`, `PHOTOS_PORT` and `PHOTOS_PAGE_PORT` override the folder and the ports.

An app with a store from before it used the kit says where it is in `store`, and makes its first migration
one that can meet the tables already there. `env` names the port variables when the app has its own.

In an app's tests, `open(def, home)` is the app with no ports: `core.call(...)` for its methods and
`fetch(request)` for what the page port would answer.

## Not built yet

- An install command: copying an app's code into its home from a worktree, `main` or a release, recording
  the build, checking it answers, and rolling back to the copy before it.
- A command that sets an app's network (it is written in config.toml by hand for now, and the Tailscale or
  Dev Tunnel side is set up by hand), and starting the app at Windows sign-in.
- A new app gets no `AGENTS.md`, README, changelog or icons, and every new app is given the same ports.
- The page's fonts are written into its stylesheet, which makes a tofu page's sheet about 500 KB.

## Working on it

```sh
bun test
bun run typecheck
```

### A private HTTPS address alongside local RPC

For a service with `permissions.origin` set to a loopback HTTP origin on 127.0.0.1 and `resourcePath: "/rpc"`, set `permissions.rpcProxyOrigin` to one exact HTTPS origin such as `https://notes.example.net`. Both origins use the same client registry and roles. Clients discover the issuer at the address they use. Each code, token and grant is valid only there.

Use a host-preserving reverse proxy that overwrites forwarding headers. The app must provide a `gate` that validates the proxy, session and browser origin before routing, and an `identify` function that authenticates people. The proxy must supply the configured host in both Host and X-Forwarded-Host and `https` in X-Forwarded-Proto. An address alone never grants administrative rights.
