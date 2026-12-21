# Space Monkey Base

Base is a separate app built against the framework in this checkout. It currently
inspects source folders only. It does not register, install or update apps.

From the repository root with the framework dependencies installed, run
`bun base/src/main.ts setup` once, then `bun base/src/main.ts serve`.
The owner core listens on loopback port 4890 by default. Use `SPACEMONKEY_BASE_HOME`
and `SPACEMONKEY_BASE_PORT` to select a different home and port in both terminals.

In a second terminal, run `bun base/src/main.ts source inspect <folder>` with the
absolute path to an app checkout. Add `--json` for a machine-readable report.
Only the local owner can inspect folders. Base reads the checkout's `package.json`
as data, without loading its code or running install scripts.

The report describes the declared app version, a recognized framework release tag
(or `null` for other dependency sources), and whether the manifest declares a
framework patch. It cannot tell which code is installed or running.
