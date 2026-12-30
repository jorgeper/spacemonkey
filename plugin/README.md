# The Space Monkey plugin

For a session that works in a Space Monkey app's repo, in Claude Code, Copilot CLI or Codex. It has one
skill, **iconography**: it draws the app's icons in the family's style.

## Use it

Open a session in the app's repo and say what you want, in your own words. The skill is picked up from
what you say; in Claude Code you can also type `/spacemonkey:iconography`.

| You say | What happens |
|---|---|
| "Design its icon" | It reads what the app is for and the artwork the app already has, finds one familiar object or character with a twist tied to the app's name or purpose, and generates concept art. It needs a session that can make images |
| "Show me three options" | A local HTML page with the options side by side, each with an ID and room for your notes |
| "Option B, but friendlier" | A new round from the one you picked, with the rest left for comparison |
| "Now the small one" | The one-ink mark, reduced from the colour drawing you chose, for a tray, a menu bar or a favicon |
| "Check it at small sizes" | The mark at 16, 18, 22 and 32 pixels on a light and a dark bar, and the colour drawing beside its siblings and under a launcher's mask |
| "Put it in the app" | The chosen drawing goes into the app under the file names every Space Monkey app has (`icon.svg`, the PNGs, the manifest), and under the README's title. It works on this app only |

**Every app gets a pair**, and you can ask for one of the two alone:

| | For | Looks like |
|---|---|---|
| **Colour** | launchers, home screens, the app's identity | one large subject on a square of saturated colour, like a midcentury screen print. Sheet: [`G-quiet.png`](skills/iconography/references/G-quiet.png) |
| **One ink** | trays, menu bars, a small favicon | the same subject cut down to one contour and just enough openings to keep its expression. Sheet: [`L-simplified.png`](skills/iconography/references/L-simplified.png) |

The two sheets are the family so far, nine apps each, and the only style reference. A new icon is drawn
to sit beside them, and nothing is added to them. An app that already has its pair keeps its silhouette,
tilt, expression and colours: say "redesign it" when you want a new one.

Until an app has a drawing, its icon is the first letter of its name on a colour, which the kit made.
Nothing in the app depends on the plugin: it only draws.

## Install it

Once per machine for Copilot CLI and Codex, and once per app or per machine for Claude Code.

### From a clone of the kit you already have

Give the clone's folder where you would give the repo's name. `<clone>` is that folder, such as
`~/src/spacemonkey`.

```sh
# Claude Code, run in the app's repo
claude plugin marketplace add <clone>
claude plugin install spacemonkey@spacemonkey --scope project     # this app only; without the flag, every project

# Copilot CLI
copilot plugin marketplace add <clone>
copilot plugin install spacemonkey@spacemonkey

# Codex
codex plugin marketplace add <clone>
codex plugin add spacemonkey@spacemonkey
```

- **What is installed is what the clone has checked out**, a branch or uncommitted work included: pull
  first when you want what is released.
- **Copilot CLI uses the clone as it is** and copies nothing: a change in the clone is there in the next
  session. **Claude Code and Codex take a copy** of this folder when they install: after the clone
  changed, `claude plugin update spacemonkey@spacemonkey`, or in Codex remove the plugin and add it again.
- **The folder is this machine's.** Another machine that opens the app does not know where the plugin
  is: there, install it again, or from GitHub.

To try it for one session and install nothing: `claude --plugin-dir <clone>/plugin`, and the same flag
for `copilot`.

### From GitHub

The same lines with `jorgeper/spacemonkey` in place of `<clone>`. Each program fetches its own copy and
does not use a clone you have.

### An app that turns it on for itself

In Claude Code an app can carry the plugin in its repo, in `.claude/settings.json`. Everyone who opens
Claude Code there is asked once whether to install it:

```json
{
  "extraKnownMarketplaces": {
    "spacemonkey": { "source": { "source": "github", "repo": "jorgeper/spacemonkey" } }
  },
  "enabledPlugins": { "spacemonkey@spacemonkey": true }
}
```

Copilot CLI and Codex install a plugin for the person, so there it is on in every project.

### Take it out

```sh
claude plugin uninstall spacemonkey@spacemonkey
copilot plugin uninstall spacemonkey@spacemonkey
codex plugin remove spacemonkey@spacemonkey
```
