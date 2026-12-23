# __Name__

__Name__ keeps short notes. Replace this paragraph with what __Name__ is for and who uses it.

It is a Space Monkey app: one table of methods that is at once a background service, a command line, a page
and the tools an agent gets.

## Install it

With [Bun](https://bun.sh) and Git on the computer, in this folder:

```sh
bun install
bun src/main.ts install      # a copy in ~/.__name__/app, started, with the command `__name__`
```

What runs is that copy, never this folder. After that, from anywhere:

```sh
__name__ help                # everything it can do
__name__ web link            # a link that signs a browser in to the page
__name__ network             # how the page is reached: this computer, Tailscale or a Dev Tunnel
__name__ install main        # the newest `main` of this folder
__name__ install release     # the newest release
__name__ rollback            # back to the build before
```

## Use it from an agent

```sh
__name__ token create helper     # printed once
```

Run `__name__ mcp` as an MCP server over stdio, with that token in the variable the command names: set where
the agent starts it, or written under that name in `~/.__name__/.env`.

## Where things are kept

Everything is in `~/.__name__`: the installed code (`app`), the data (`state`), settings (`config.toml`), the
owner's token and an agent's token kept there for `__name__ mcp` (`.env`), backups and logs.

## Work on it

`AGENTS.md` says how. In short: `bun run typecheck`, `bun test`, and `bun run standard`, which says where
__Name__ departs from what every Space Monkey app has.
