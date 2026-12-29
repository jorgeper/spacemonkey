# Service access

Generate a project with `bun bin/spacemonkey new notes`. For local development use
`--kit file:<path-to-kit>` and install there. A new app declares no `permissions`. To get roles,
people and connected apps, declare them in the app's definition. Where the kit signs people in, `admin`,
`origin` and `provider` are left out and are the installation's: the administrator the kit already has, the
address of the network the app is set up on, and the way the kit signs people in there. Connected apps are
approved at that address, and Administration answers there only: on this computer alone that is
`http://127.0.0.1:<the page's port>`, not `localhost`. An app that signs people in itself, behind a proxy of
its own, is reached in a way the kit does not know, and gives all three: a fixed member login as `admin`, the
canonical page URL, without a trailing slash, as `origin` (without one it has no connected apps), and what
signs people in as `provider`. `resources`, `facts` and `person` are handed the address and the administrator,
for a resource or a person that depends on either. For Notes, behind a proxy:

```ts
export const def: AppDef = {
  // …
  permissions: {
    admin: "ada@example.net",
    origin: "https://notes.example.net",
    provider: "Trusted proxy",
    actions: ["read", "add", "remove"].map((id) => ({ id, label: `${id} notes`, resource: "book" })),
    resources: () => [{ id: "notes", label: "Notes", type: "book" }],
    roles: { Reader: ["read"] },
    person: (_, id) => ({ id, role: "member" }),
    facts: (_, caller) => ({ member: true, legacy: caller.kind === "agent" }),
    event: (core, caller) => core.allowed(caller, "read", "notes"),
  },
  methods: {
    "note.list": { ...methods["note.list"]!, permissions: [{ action: "read", targets: () => ["notes"] }], remote: true },
    "note.add": { ...methods["note.add"]!, permissions: [{ action: "add", targets: () => ["notes"] }], remote: true },
    "note.remove": { ...methods["note.remove"]!, permissions: [{ action: "remove", targets: () => ["notes"] }] },
  },
};
```

Use HTTPS or 127.0.0.1 for a private trial. Only a trusted proxy may supply identity
headers. Never publish serve --as. Recover by changing the installation identity and restarting.

Every app has Administration, with or without this. Its first page has a row for each section: "Who can do
what" (People, Roles, what the app lets you manage, Sign-in), "Other apps (OAuth)" (Connected apps, Address
for apps) and "This app" (Activity, Methods, About). An app that declares no permissions has Sign-in,
Activity, Methods and About, and its administrator is the person who installed it (see "What every app has"
in the README).
There is one installation administrator, outside roles. The owner retains local recovery
access. Neither a visitor nor an assigned role can replace the administrator.

In Settings open Administration. Use Roles to make a contributor with read and add.
In People press Give access to give the role to a different login on Notes, then Check access
on that person's page to see what they may do. In Connected apps press Connect an app: its
name is the client ID, and the address it sends people back to is its exact HTTPS callback
(HTTP on 127.0.0.1 for tests). Choose those two actions and Notes. Sign in as that person to
authorize. The app's own page then shows who let it in, with Revoke for each, and Remove this
app. Activity has the last 100 decisions. The local equivalents are
`notes admin inspect` and `notes admin change '<JSON>'`. Examples of requests:

```json
{"op":"role","name":"Writer","actions":["add","read"]}
{"op":"assign","subject":"ada","name":"Writer","resources":["notes"]}
{"op":"preview","name":"ada","resources":["notes"]}
{"op":"client","name":"example","redirect":"https://example.net/back","actions":["read"],"resources":["notes"]}
{"op":"removeClient","name":"example"}
```

Remove takes the same fields as assign. Retire takes a role name, revoke takes the grant ID
as name. removeClient takes the client ID, signs that app out for everyone and forgets it: what
people let it do stays revoked, also when an app is connected under the same ID later. Resource takes name and members for apps with a management adapter. An agent login
starts with agent:. Client limits restrict delegated access independently of role assignments.

## Creating a resource for yourself

By default administrators cannot add themselves to a resource or assign themselves a role.
An app may enable **Create for me** through `permissions.manage.creator`. Declare a list
of built-in roles. The `create` callback must reject existing names, create membership for
the authenticated login, remember the selected role as a ceiling and return the new ID.
`rolesFor` must return only roles within that ceiling for that creator. Clear the record
when the membership ends. These callbacks run against the same database as administration.
Creating the resource and assigning the role are one transaction. Your own page under
People is where you check, remove or restore these roles. Connected apps still require separate consent.

## Contract

Declare actions, resources, membership facts and a trusted person lookup under permissions.
Bind each method to actions and synchronous targets. The core requires all targets, including
nested calls. Recheck after asynchronous work. For rows and custom routes call ctx.allowed
or core.allowed and filter events through permissions.event. Declare route descriptions.
Keep unbound operations restricted with who; `"administrator"` in who keeps one to the
administrator. Remote tools require explicit remote and permissions. Keep resource IDs stable
and invalidate assignments before reusing an ID.

The internal decision follows the subject, action, resource and context model of AuthZEN.
Cedar validates generated policy against its schema. On Bun 1.4.5 for Windows a single-action
fixture took 39 ms to import, validate and decide, about 70 MiB added RSS and 275 ms per
1,000 checks. Missing entities denied, invalid policies failed validation. Recheck performance
before using large catalogs. Enabling adds sm_roles, sm_assign, sm_clients, sm_grants,
sm_credentials and sm_audit to SQLite. Back up before enabling. No old tables are rewritten.

MCP 2025-06-18 uses stateless JSON POST to /mcp. Discovery uses
/.well-known/oauth-protected-resource/mcp and /.well-known/oauth-authorization-server.
For an issuer under a prefix, insert the prefix after the metadata name. Public clients
use /authorize with response_type=code, resource equal to the MCP URL, client_id,
redirect_uri, state, space-separated action scopes and S256 PKCE. Verify state and iss
on return. POST form data to /token with resource, client_id, grant_type and code,
redirect_uri and code_verifier, or refresh_token. Access expires after ten minutes by
default. Refresh rotates and lasts 30 days. The reply includes subject, resources, iss and
resource. POST client_id and token to /revoke. Credentials are hashed at rest. Exclude
callback query strings from logs. Keep proxy forwarding headers under trusted control.
