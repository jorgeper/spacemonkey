# Working on spacemonkey

For any agent (Claude Code, Codex, Copilot) changing this repo. `CLAUDE.md` is a link to this file. The README
says what spacemonkey is and how an app uses it.

## What it is

A library that gives every self-hosted service the same shape: a table of methods becomes a core, a command
line, a page and MCP tools. Apps depend on it by git tag (`github:jorgeper/spacemonkey#vX.Y.Z`), so a change
here reaches an app only when that app's tag is bumped.

## Rules

- **The table is the only description of an app.** The command line, the tools and the checks are all read
  from it. Nothing an app must keep in step with its table by hand goes in.
- **Closed unless decided.** A method with no `who` is the owner's alone. The core checks who is calling on
  every call; a front never decides it, and a request never says who it is.
- **The page port never makes anyone the owner or an agent.** Those hold a token, on the core port.
- **Nothing secret in an answer, an error or the log.** A token is shown once, when made, and kept as a hash.
- **Spacemonkey knows nothing about the apps that use it.** No app's name, wording or setup goes in the code,
  the comments, the tests or the docs. Examples use made-up apps (Photos, Albums, Notes) and `example.net`.
- **One dependency, zod.** Anything else needs a reason written in the commit.
- **`template/` is what `spacemonkey new` writes.** It is not run in place: `__name__` and `__Name__` are
  put in when it is copied. After changing it, make an app from it and run that app's tests.
- Comments say what a thing is for, in plain sentences, as the rest of the code does.

## Checks

```sh
bun test
bun run typecheck
```

## Every change an app would notice goes in the changelog

In the same commit as the change, add a line under `## Unreleased` in `CHANGELOG.md`, under `### Added`,
`### Changed`, `### Fixed` or `### Breaking`, in words a person writing an app understands. Anything that makes
an app change its code to keep working goes under `### Breaking`, with what to change.

Versions, while it is 0.x: the middle number for anything added, changed or breaking, the last for fixes only.
Never release without the owner's yes.
