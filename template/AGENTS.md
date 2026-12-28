# Working on __Name__

For any agent (Claude Code, Codex, Copilot) changing this repo. `CLAUDE.md` brings this file in. The README says
what __Name__ is and how it is used.

## What it is

A Space Monkey app. `src/methods.ts` is the table of everything __Name__ can do; the command line
(`__name__ …`), the page (`src/web`) and the tools an agent gets are all read from it.

## Rules

- **Read the kit's rules first:** `node_modules/spacemonkey/RULES.md`. They say what every Space Monkey app has
  and how one is built, for the version of the kit this app pins. Before building or restyling a view, read
  `node_modules/tofu/skills/building-with-tofu/SKILL.md` as well.
- **This repo holds only what is __Name__'s own.** Installing, the network, sign-in, start at sign-in, settings,
  the theme and Administration are the kit's. When one of them is not right, it is changed in the kit, never
  copied or patched here.
- **`bun run standard` says where __Name__ departs from the standard.** It says nothing when nothing does.
- Comments say what a thing is for, in plain sentences.

## Checks

```sh
bun run typecheck
bun test
bun run standard
```

## Every change a person using __Name__ would notice goes in the changelog

In the same commit as the change, add a line under `## Unreleased` in `CHANGELOG.md`, under `### Added`,
`### Changed` or `### Fixed`, in words that person understands.

## How work is done here

This project follows the `dev-*` skills (dev-start, dev-review, dev-address, dev-done, dev-issues, dev-status, dev-release).
They read this table. Change a row by hand when it is wrong.

| | |
|---|---|
| Worktrees | `../../src-worktrees/__name__/<slug>` (beside the folder the clones are in), on the branch `work/<slug>` |
| After making a worktree | `bun install --frozen-lockfile` |
| Check a change | `bun run typecheck`, then the nearest test file |
| Check before landing | `bun run typecheck`, then `bun test`, then `bun run standard` |
| Try a change | `bun src/main.ts install` in the worktree: this computer then runs the worktree's files as they are. `__name__ install main` puts `main` back when the try is over |
| Version is kept in | the tag, `package.json` and the heading in `CHANGELOG.md` |
| Release | push the tag `vX.Y.Z` and make the GitHub release with that version's changelog section as its notes; nothing is built: the tag is what `__name__ install release` installs |
