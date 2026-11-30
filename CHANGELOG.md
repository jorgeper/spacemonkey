# Changelog

## Unreleased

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
