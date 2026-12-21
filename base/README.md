# Space Monkey Base

Base is a separate app built against the framework in this checkout. It inspects
source folders, reads this computer's installation inventory and installs local
trials on request.

From the repository root with the framework dependencies installed, run
`bun base/src/main.ts setup` once, then `bun base/src/main.ts serve`.
Choose a new, dedicated home so setup can make it private. The owner core
listens on loopback port 4890 by default. Use `SPACEMONKEY_BASE_HOME`
and `SPACEMONKEY_BASE_PORT` to select a different home and port in both terminals.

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
Snapshots are `release` or `trial`; startup is `manual`, `scheduled-task`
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
