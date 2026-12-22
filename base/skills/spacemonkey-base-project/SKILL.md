---
name: spacemonkey-base-project
description: Set up a development computer, clone an installed Space Monkey app, or create a new project and optional private GitHub repository through Base. Hand the result to the editor rather than developing in Base.
---

Use the Base MCP tools or `base.cmd help <command>`. For a paired computer, use `computer_call` with its ID and verify `base.info` before acting. Keep the same target throughout.

1. Read `computer.status`. Check Git and GitHub CLI availability. Confirm the source root before `computer.development`; verify the recorded root.
2. For an existing installation, read `app.status` and confirm the repository and new destination. Use `project.clone`, then verify `app.source` and that the installed build is unchanged.
3. For a new app, confirm its name and folder before `project.create`. Give the operator the generated path. Only on separate approval, use `project.repository` for the exact private GitHub owner/name. Report any partial setup; inspect before retrying. No commit, push, tag, release or install is implied.
4. Hand off to the coding agent in the new folder for dependencies, tests, project skills and iconography. Base does not edit the app.
