# spacemonkey

One shape for every self-hosted service. You declare what your app can do once, as a table of methods, and
spacemonkey makes it four things at the same time:

- a **core**: a background service with its own SQLite store, on 127.0.0.1;
- a **command line**: every method is a command, with its fields as flags;
- a **page**: your HTML, bundled and served, calling the same methods as whoever is signed in;
- **MCP tools**: every method you let agents call, over stdio or HTTP.

It is a library for [Bun](https://bun.sh), with one dependency ([zod](https://zod.dev), to describe a
method's input). Nothing runs until an app imports it.

## Start an app

```sh
bunx github:jorgeper/spacemonkey new photos
cd photos && bun install && bun link

photos setup              # makes ~/.photos and the owner's token
photos serve --as you     # the core, and the page on http://127.0.0.1:4901
```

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
import { app, tailscaleIdentity } from "spacemonkey";
import { methods, migrations } from "./methods.ts";

await app({ name: "photos", port: 4900, methods, migrations, web: new URL("./web", import.meta.url).pathname, identify: tailscaleIdentity() });
```

That is the whole program. What it is depends on how it is run:

| You run | It is |
|---|---|
| `photos serve` | The core: opens the store, runs the migrations, listens on both ports. |
| `photos album create Trips` | The command line: checks the words against `album.create` and asks the running core. |
| `photos mcp` | An MCP server over stdio, with one tool for each method agents may call. |
| `photos setup`, `help`, `version` | The kit's own. |

Every app also has `me`, `status`, and `token create`, `token list` and `token revoke`.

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

`identify` says who a request on the page port comes from. `tailscaleIdentity()` reads the headers Tailscale
Serve adds; `proxyIdentity({ id: "x-user" })` reads another proxy's; or write your own function from a request
to a person. These headers are only as true as the proxy: any program on the same machine can reach the page
port and write them itself.

`photos serve --as you` takes everyone who opens the page to be `you`, for trying an app on one computer.

## The page

`web` is a folder with an `index.html`. Its scripts and stylesheets are bundled once at start, TypeScript and
packages included. The page talks to the core with the kit's client:

```ts
import { call, events } from "spacemonkey/web";

const albums = await call("album.list");
events((event) => { /* something changed: draw again */ });
```

A new app's page uses [tofu](https://github.com/jorgeper/tofu) for its look. The kit itself does not depend on
it: any HTML works.

Requests that are not calls (an upload, a download) go in `routes`, a function from the request to a response.

## Agents

```sh
photos token create helper     # printed once
```

- **Over stdio**, for an agent on the same machine: run `photos mcp` with the token in `PHOTOS_MCP_TOKEN`.
- **Over HTTP**: `POST http://127.0.0.1:4900/mcp` with `Authorization: Bearer <token>`.

The tools are the methods with `"agent"` in `who`, and no others, whoever holds the token.

## Where things are kept

| | |
|---|---|
| `~/.photos/.env` | The owner's token. |
| `~/.photos/config.toml` | Settings. `[core] port` and `[page] port` and `origins` are the kit's; other sections are the app's, given to each method as `ctx.config`. |
| `~/.photos/state/photos.db` | The store. |
| `~/.photos/logs/core.log` | One JSON line per event; anything that looks like a secret is left out. |

`PHOTOS_HOME`, `PHOTOS_PORT` and `PHOTOS_PAGE_PORT` override the folder and the ports.

## Not built yet

- Installing an app as a service under its own user.
- A list of your apps, for a shared app switcher and for agents to find each app's tools.
- The page's fonts are written into its stylesheet, which makes a tofu page's sheet about 400 KB.
- The page of a new app has not been opened in a browser yet: only its files and its calls were checked.

## Working on it

```sh
bun test
bun run typecheck
```
