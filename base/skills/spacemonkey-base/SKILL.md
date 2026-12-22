---
name: spacemonkey-base
description: Manage Space Monkey Base computers and installations. Use to pair a computer, discover or install an app, check health, change startup or private networking, update from GitHub or a local worktree, roll back, back up, restore or uninstall through Base. For a new development project use spacemonkey-base-project.
---

Use the Base MCP tools or the installed `base.cmd` CLI. Read `help <command>` for the current inputs. Use `--json` for records. An unavailable tool or a permission refusal is a stop, not permission to switch to an owner credential.

1. Identify the Base instance and computer. `computer list` lists paired targets. On a paired target use `computer_call` with its ID, method and parameters for every operation. Verify the returned `base.info` before changing anything. Keep invitations, links and tokens out of chat and logs.
2. For pairing, have the operator enter the trusted Base HTTPS address in the Windows engine on the target PC, choose **Open Base**, and confirm the engine address in the signed-in browser. Confirm **This computer** shows the expected device name and answers. Unpair only on request.
3. For installation, use `library.list` and `library.releases`. Show repository, target, version, digest, installation ID and any retained home. Get approval for that package before `app.install`. Reuse requires the exact retained release and explicit consent. Start only trusted code. Review startup and private routes separately; show the proposed address and get approval before either change.
4. For an installed app, call `app.status` first. For an official update use `app.releases` then `app.verify`; for a local trial use `app.source` then `app.candidate` with the selected worktree. Present the exact change before `app.release` or `app.apply`. For rollback use the recorded previous commit and kind. A rollback changes code, a restore replaces data. Obtain separate approval for each.
5. For uninstall, show retained paths, disconnect routes and return startup to manual with permission. Confirm the installed commit before `app.uninstall`. Check the ID is absent and retained data is listed. Never remove a checkout, home or backup.
6. For other changes use the matching Base method, then read status and check health when running. Report the actual build, state and any unresolved error. Do not publish or change a provider outside Base.
