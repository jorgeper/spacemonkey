# Building a Space Monkey app

For any agent or person changing an app built on Space Monkey. This file ships inside the kit, so what you
read here is true of the version the app pins (`node_modules/spacemonkey/RULES.md`). The kit's README, beside
it, is the reference for each thing named here; this file says what every app has and what none has.

Two packages make an app the same as the others. **Tofu** holds the parts a view is built from, and how each
is used: `node_modules/tofu/skills/building-with-tofu/SKILL.md`. **Space Monkey** holds the sets: what every
app has, how it is installed and reached, and how its settings are laid out. An app's own repo holds only
what is its own.

`bun run standard` (`spacemonkey check`) reads the app's folder and says where it departs from this file.
Run it before landing a change. It says nothing when nothing departs.

It reads the app's code without its comments, and finds a thing the kit does by the words it is done with
(`tailscale serve`, `systemctl`). Code that only names such a word, in a message or a list, is marked on that
line or the one above, with the finding's name and why. The check passes over it and says that it did:

```ts
// spacemonkey check: not linux. The names of commands people type, to tell one from a sentence.
const KNOWN = ["git", "systemctl", "docker"];
```

Never mark a line to get past the check, and never respell a word for it: when the app really does the
thing, the kit's own way replaces it.

## The table is the app

- Everything the app can do is a method in one table (`src/methods.ts` in a new app). The command line,
  the page's calls and an agent's tools are read from it; nothing is written a second time.
- A method with no `who` is the owner's alone. Decide `who` for each method, and add `"agent"` only where an
  agent should be able to do it unasked.
- A method that only the administrator may call says so in `who` (`who: ["administrator"]`). It is never
  opened to a role and then checked in `run`: `api.json` would say every member may call it.
- A method says what it gives (`output`), and the `checkApi` test holds the app to `api.json`. A change that
  would stop a caller working is a decision (`SPACEMONKEY_API=break bun test`), never a slip.
- The store's tables are `migrations`. One that has been run is never changed: the change is a new one at
  the end. Installing saves the data first when the tables change. It sees only the store:
  a build that changes what the app keeps in other files in `state` is installed with `--backup`.
- Each method is tried in a test on the core itself: a caller, a name, an input.

## What every app has, from the kit

Not written in the app, not copied into it, and not patched there. When one of these is wrong for an app, it
is changed in the kit, released, and the app's pin is moved.

| | It is | The app's part |
|---|---|---|
| Installing | `<app> install` from a worktree, `main` or a release; `rollback`; `start`, `stop`, `restart` | none: no install, set-up, trial, update or deploy script, no launcher in `bin`, and no command of its own under one of these names, or `setup`, `startup`, `network` or `serve` |
| Start at sign-in | `<app> startup on` and `off` | none: no scheduled task of its own, and nothing put in the Startup folder or, on macOS, in `LaunchAgents` |
| The network | `<app> network local`, `tailscale` or `dev-tunnel` | none: no Tailscale or tunnel set-up of its own. An app that had one goes on as that device with `network tailscale --from <folder>` |
| Sign-in | Tailscale's word on a tailnet, else a one-time link (`<app> web link`) and a browser session. Someone not signed in is shown how at any page, and the app's `routes` are not asked about them | none: no `identify`, unless the app sits behind a sign-in proxy of its own. An address anyone may ask for is named in `anyone` |
| Administration | `/admin`, for whoever installed the app | `permissions`, only when it has roles, people or connected apps; its `admin`, `origin` and `provider` are left out, unless the app signs people in itself |
| Its address and its administrator | `installation()` from `spacemonkey`, `core.address` and `core.administrator`, and what `resources`, `facts` and `person` are handed | none: it never reads `[network]`, `[admin]` or the ports from `config.toml` |
| The person who installed it | one id on every network setting (`installation().installer`, `core.installer`), whichever way they sign in | none: it files what is theirs under the id it is given, and never renames rows when `network` is switched |
| Versions and the build | the `about` method, shown in Settings and in Administration | the version, in `package.json` alone |
| Its name as people read it | on the sign-in page, in Settings and Administration, and in what the commands say | `title`, in its definition. Its own page and manifest say it too |
| Settings | `settings()` from `spacemonkey/settings` | its own pages, in `groups` |
| Ports | given from the name when the app is made, moved at install when taken. `<app> status` says the core's address, for a README or a program that must name it | none: no port written anywhere else |

The app's home is `~/.<app>`: the installed code (`app`), the copy before (`app.previous`), `state`,
`config.toml`, `.env`, `backups`, `logs`. The folder the code is worked on in is never what runs.

Windows now, macOS later. Nothing for Linux goes in an app.

## The files of an app

| | |
|---|---|
| `package.json` | The app's version, the `standard` script, and Space Monkey and Tofu pinned to a release each (`github:<owner>/<package>#vX.Y.Z`), Tofu to the one the kit itself uses or a newer one. Never a commit, a branch or a patch |
| `src/main.ts`, `src/app.ts`, `src/methods.ts` | the program, the app's definition, its table |
| `src/web` | the page: `index.html`, `app.ts`, `app.css`, the icons and `manifest.webmanifest` |
| `tests` | the methods, and the `checkApi` test |
| `api.json` | the API the app has given out, written by the tests and committed |
| `AGENTS.md` | what the app is, its own rules, the pointer to this file, and the `## How work is done here` table |
| `CLAUDE.md` | the line `@AGENTS.md` |
| `README.md` | what the app is for, and how it is installed and used |
| `CHANGELOG.md` | what changed for the people who use it, with `## Unreleased` on top |
| `.gitignore` | `.env*` and key files, from the first commit |

The names `src/main.ts`, `src/app.ts` and `src/methods.ts`, and `app.ts` and `app.css` in `src/web`, are a new
app's. An app that already has the same things under other names keeps them, and `spacemonkey check` says
nothing of it: its program is the one `package.json` names in `bin`. The other names in the table are every
app's, but that the tests may be in `test`.

## The page

- It is built from Tofu's parts: read Tofu's skill before building or restyling a view. No colour, size or
  font is written out in the app: each is a `--t-…` token.
- How wide a small thing is, or may grow, is a token too: `--t-short-w`, `--t-label-w`, `--t-note-w` or
  `--t-cell-w`, the nearest by what the thing is, as Tofu's skill says. A width that no token is near is a
  token Tofu lacks: do as for a missing part (below).
- `spacemonkey check` does not look for a colour, a size or a font written out. Whoever writes or reviews the
  change does.
- The bar is `<tofu-shell>` with the app's name and its icon (`logo="/icon.svg"`). Its last action is the
  Settings button, and nothing else opens settings.
- **One page for a phone and a wide screen**, with no second layout to keep in step. Build it at a phone's
  width (390px) first. On a wide screen the same pages open beside the main one (Tofu's `Drawer` and `Desk`)
  where on a phone they open over it; nothing is shown on one that cannot be reached on the other.
- Anything that takes time goes through Tofu's `during()`, and what went wrong is said with `toast()`.
- The page hears changes with `events()` and draws again; it does not ask on a timer.
- Look at a changed view at a phone's width and wide, in light and in dark, before it lands.

## When Tofu has no part for it

Every control comes from Tofu. Before building one, find it in the table of parts in Tofu's skill.

When no part fits, stop before writing anything of the app's own, and say so to the person:

1. What the view needs, and which parts came closest and why they do not fit.
2. The part Tofu would gain: a name for what it is (not for this app), and what it does.
3. The choice. **Add it to Tofu**, which is the recommendation whenever another app could use it: offer to
   file an issue for it in Tofu's repo, with a title, and note in the app's issue that it waits on that one.
   The part is built there, as Tofu's own work, and released; the app then moves its Tofu pin and uses it.
   Or **build it in the app this once**, as one shared part of the app: the Tofu issue is still filed, as the
   reminder to move it.

Never build a control without asking, and never bend a copy of a Tofu part inside the app. To look at the
app with a part that is not released yet, its worktree may point `tofu` at Tofu's worktree on disk for a
try; `bun run standard` refuses that pin, so it cannot land.

## Settings

Settings are one place, opened from the bar: `(await settings({ groups })).open()`.

- The kit's own pages come last, under the app's `title`: Appearance (the theme), About (the versions, the
  build, the network), Administration for the administrator, and Sign out where the kit signed the browser in.
- The app's pages come first, in `groups`. A group is a title and its pages; a page is groups of rows, each
  row a name, a few words, and a switch, a value or a chevron (Tofu's `settingsGroup()` and `pageRow()`).
- A setting that is the person's own (how a list is sorted) is kept in the browser. One that is the app's
  (where it keeps files) is a method the owner or the administrator may call (`who: ["administrator"]`),
  and is kept in the store or in the app's own section of `config.toml`, the one under its name.
- The app writes that section with `setOwnConfig()` from `spacemonkey`, never as TOML of its own, and never
  writes the kit's sections.
- What is wrong in the app's own section of `config.toml` is said in `configProblem`, and the kit refuses:
  the app never prints that refusal itself, and keeps no list of the commands that still run.
- No theme choice, version, sign-out or link to Administration anywhere else in the app.

## Icons

`src/web` holds `icon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable.png` (the drawing inside the
middle four fifths), `apple-touch-icon.png` (180px) and `manifest.webmanifest`, and `index.html` names the
manifest, `icon.svg` and `apple-touch-icon.png`. A new app has all of them, drawn from its name. Its own
drawing replaces them under the same names. An app whose drawing is a picture, with no line drawing to
make an SVG from, keeps the same names all the same: its `icon.svg` carries the picture inside it, as an
`<image>` whose address is the 192px picture itself, written out as data (`data:image/png;base64,…`). The
bar and the browser then name what every app names; an SVG shown as a picture loads no other file, so one
that only links to the PNG shows nothing.

## Working on it

- The checks are `bun run typecheck`, `bun test` and `bun run standard`.
- A change a person using the app would notice gets its line under `## Unreleased`, in the same commit.
- Nothing secret is committed, said in an answer or an error, or logged. Secrets are in `~/.<app>/.env` or
  the keychain, and the code reads them from there. A `.env` beside the code, or in the folder a command is
  typed in, is not read by the installed app.
- Trying a change is installing the worktree (`bun src/main.ts install` in it, or the program `package.json`
  names in `bin`); `<app> install main` puts `main` back.
- Installing and releasing are two things, each done when asked. A release is a tag, `vX.Y.Z`, with the
  changelog's section as its notes; nothing is built.
- To take a newer kit: move both pins, read the kit's changelog between the two versions (its `### Breaking`
  lines say what to change), and run the checks.
