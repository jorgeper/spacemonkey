import { AsyncLocalStorage } from "node:async_hooks";
import type { Database } from "bun:sqlite";
import type { Core } from "./core.ts";
import { actor, engine } from "./cedar.ts";
import { inputSchema, outputSchema, toolName, type Caller, type Method, type Person } from "./methods.ts";
import { RpcError } from "./errors.ts";
import { openStore, tablesIn } from "./store.ts";

export type Action = { id: string; label: string; resource: string };
export type Resource = { type: string; id: string; label: string; localOnly?: boolean; members?: string[] };
export type Limit = { actions:string[]; resources:string[] };
export type Grant = Limit & { id:string; client:string; subject:string; issuer:string; audience:string };
/** Apps can check for this export before opting into delegated RPC. */
export const RPC_RESOURCE = "/rpc";
export type Permissions = {
  actions: Action[];
  roles?: Record<string,string[]>;
  /** The administrator's login. Left out, the one the kit works out for the installation (`installation()`). */
  admin?: string;
  /** How people are signed in, as Administration says it. Left out where the kit signs them in, the kit says it. */
  provider?: string;
  /**
   * The page's address, which connected apps are approved at and Administration answers under. Left out, the
   * address of the network the app is set up on (`installation()`); an app behind a proxy of its own gives it.
   */
  origin?: string;
  /** Optional second HTTPS issuer behind an app-validated, host-preserving proxy. */
  rpcProxyOrigin?: string;
  /** The single audience for delegated calls. Defaults to remote MCP. */
  resourcePath?: "/mcp" | typeof RPC_RESOURCE;
  accessSeconds?: number;
  /** `at` is where the app is and who administers it, for a resource that names either. */
  resources(db:Database, at:At): Resource[];
  // Called only for real resources. A missing fact always refuses the call.
  facts(db:Database, caller:Caller, resource:Resource, action:string, at:At): {member:boolean; legacy?:boolean} | null;
  /** Who a login is, or null for no one. `at` is as `resources` has it, for a person who is one by the address or the administrator. */
  person?(db:Database, id:string, at:At): Person | null;
  event?(core:Core, caller:Caller, event:object): boolean;
  routes?: {path:string; action?:string; restriction?:string}[];
  manage?: {
    label:string;
    singleOwner?: boolean;
    run(db:Database, id:string, members:string[]):void;
    // Optional. Create a fresh resource for the signed-in administrator and remember
    // its ceiling. Return no roles for resources they did not create this way.
    creator?: {
      roles:string[];
      create(db:Database, name:string, login:string, role:string):string;
      rolesFor(db:Database, id:string, login:string):string[];
    };
  };
};

export function deny(): never { throw new RpcError("forbidden","You may not do that."); }
export function validateBindings(actions:Action[], table:Core["table"]) {
  const ids = new Set<string>(), tools = new Set<string>();
  for (const a of actions) {
    if (!/^[a-zA-Z][.a-zA-Z0-9_-]*$/.test(a.id) || !a.resource || ids.has(a.id)) throw Error("Invalid or duplicate action");
    ids.add(a.id);
  }
  for (const [key,m] of Object.entries(table)) {
    if (m.permissions && !m.permissions.length) throw Error("Empty binding");
    for (const binding of m.permissions ?? []) if (!ids.has(binding.action)) throw Error("Unknown action: "+binding.action);
    if (m.remote) {
      const tool=toolName(key,m);
      if (!m.permissions?.length || !m.who?.length || tools.has(tool) || !/^[\w-]{1,64}$/.test(tool)) throw Error("Invalid remote tool");
      tools.add(tool);
    }
  }
}

/** Where an app with permissions is and who administers it, as its permissions have them once the kit has filled what was left out. */
export type At = { address: string | null; administrator: string };

/** Makes the tables permissions are kept in, in a store that does not have them. */
function permissionTables(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sm_credentials(hash TEXT PRIMARY KEY, kind TEXT, expires INTEGER, grant_id TEXT, payload TEXT);
    CREATE TABLE IF NOT EXISTS sm_roles(name TEXT PRIMARY KEY, actions TEXT NOT NULL, version INTEGER NOT NULL, builtin INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sm_assign(subject TEXT, role TEXT, resource TEXT, PRIMARY KEY(subject, role, resource));
    CREATE TABLE IF NOT EXISTS sm_clients(id TEXT PRIMARY KEY, redirect TEXT UNIQUE, limits TEXT);
    CREATE TABLE IF NOT EXISTS sm_grants(id TEXT PRIMARY KEY, client TEXT, subject TEXT, issuer TEXT, audience TEXT, limits TEXT, used INTEGER, revoked INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sm_audit(time INTEGER, actor TEXT, app TEXT, operation TEXT, target TEXT, reason TEXT);
  `);
}

/** The kit's own tables, by name: what a core adds to a store that lacks them, before anything the app itself changes. */
export function kitTables(): string[] {
  const db = openStore(":memory:");
  try {
    permissionTables(db);
    return tablesIn(db);
  } finally {
    db.close();
  }
}

export class Access {
  readonly db:Database;
  private decide;
  constructor(readonly core:Core, readonly spec:Permissions & { admin: string; provider: string }) {
    this.db = core.db;
    this.decide = engine(spec.actions.map(a=>a.id));
    if(spec.origin) {
      const url=new URL(spec.origin);
      if(url.origin+url.pathname.replace(/\/$/,"")!==spec.origin ||
        !(url.protocol==="https:"||url.protocol==="http:"&&url.hostname==="127.0.0.1")) throw Error("Invalid issuer");
    }
    if (spec.rpcProxyOrigin !== undefined) {
      const proxy = new URL(spec.rpcProxyOrigin);
      const local = spec.origin && new URL(spec.origin);
      if (!local || spec.resourcePath !== RPC_RESOURCE || local.hostname !== "127.0.0.1" ||
          local.protocol !== "http:" || local.origin !== spec.origin || proxy.protocol !== "https:" ||
          proxy.origin !== spec.rpcProxyOrigin || !core.def.gate) throw Error("Invalid RPC proxy configuration");
    }
    permissionTables(this.db);
    for (const [name,actions] of Object.entries(spec.roles??{})) {
      if (!actions.every(id=>spec.actions.some(a=>a.id===id))) throw Error("Unknown role action");
      this.db.run("INSERT OR IGNORE INTO sm_roles VALUES (?,?,1,1)",[name,JSON.stringify(actions)]);
    }
  }

  admin(c:Caller) {
    // With no administrator named, only the owner is one: an empty login never matches a person.
    return c.kind==="owner" || (c.kind==="person" && !c.grant && c.person.role==="member" && !!this.spec.admin && c.person.id===this.spec.admin);
  }
  /** Who the app says a login is: null when it says no one, undefined when it has no `person` to ask. */
  person(id:string) { return this.spec.person?.(this.db,id,this.at); }
  resources() {
    const rows=this.spec.resources(this.db,this.at);
    if(new Set(rows.map(r=>r.id)).size!==rows.length || rows.some(r=>!r.id)) throw Error("Ambiguous resources");
    return rows;
  }
  catalog() {
    const methods=Object.entries(this.core.table).map(([name,m])=>({
      name, cli:name.replaceAll("."," "), about:m.about, changes:!!m.changes,
      who:m.who??["owner"], input:inputSchema(m), output:outputSchema(m),
      actions:m.permissions?.map(b=>b.action)??[],
      tool:(m.remote && this.spec.resourcePath!=="/rpc") || m.who?.some(w=>["agent","*"].includes(w)) ? toolName(name,m) : undefined,
      remote:!!m.remote
    }));
    const routes=this.spec.routes??[];
    return {methods,routes,actions:this.spec.actions.map(a=>({...a,
      methods:methods.filter(m=>m.actions.includes(a.id)).map(m=>m.name),
      routes:routes.filter(r=>r.action===a.id).map(r=>r.path)}))};
  }

  audit(c:Caller,op:string,target:string,reason:string) {
    this.db.run("INSERT INTO sm_audit VALUES (?,?,?,?,?,?)",[Date.now(),actor(c),c.kind==="person"?c.grant??null:null,op,target,reason]);
  }
  // All checks, including those made later by the core, must see the same
  // issuer. Never change the shared spec while another request is in flight.
  private readonly issuer = new AsyncLocalStorage<string>();
  get origin() { return this.issuer.getStore() ?? this.spec.origin; }
  private get at():At { return { address: this.spec.origin ?? this.core.address, administrator: this.spec.admin }; }
  /** What every address of Administration and of connected apps starts with: the path of the app's own address, with no slash at its end. */
  get prefix() { return this.origin ? new URL(this.origin).pathname.replace(/\/$/, "") : ""; }
  async onPage(req: Request, serve: () => Promise<Response | undefined>) {
    const proxy = this.spec.rpcProxyOrigin;
    if (!proxy) return serve();
    const url = new URL(req.url), headers = req.headers;
    const forwarded = headers.get("x-forwarded-host");
    const sameHost = !headers.has("host") || headers.get("host") === url.host;
    if (sameHost && !headers.has("forwarded") && !headers.has("tailscale-funnel-request")) {
      if (forwarded === null && !headers.has("x-forwarded-proto") && url.origin === this.spec.origin)
        return this.issuer.run(this.spec.origin!, serve);
      if (forwarded === url.host && headers.get("x-forwarded-proto") === "https" && "https://" + url.host === proxy)
        return this.issuer.run(proxy, serve);
    }
    return new Response(null, { status: 403 });
  }
  audience() { return this.origin! + (this.spec.resourcePath ?? "/mcp"); }
  grant(c:Caller):Grant|null {
    if (c.kind!=="person"||!c.grant) return null;
    const row=this.db.query<Grant & {limits:string; ceiling:string},[string,string]>(
      "SELECT g.*, c.limits AS ceiling FROM sm_grants g JOIN sm_clients c ON c.id=g.client WHERE g.id=? AND g.subject=? AND g.revoked=0"
    ).get(c.grant,c.person.id);
    if (!row || row.issuer!==this.origin || row.audience!==this.audience()) return null;
    const limit:Limit=JSON.parse(row.limits), ceiling:Limit=JSON.parse(row.ceiling);
    return {...row, actions:limit.actions.filter(x=>ceiling.actions.includes(x)),resources:limit.resources.filter(x=>ceiling.resources.includes(x))};
  }
  check(c:Caller,action:string,id:string,record=true) {
    const def=this.spec.actions.find(a=>a.id===action);
    const r=def && this.resources().find(x=>x.type===def.resource && x.id===id);
    const facts=r && this.spec.facts(this.db,c,r,action,this.at);
    const delegated=c.kind==="person" && !!c.grant;
    const grant=delegated && this.grant(c);
    const withinGrant=!!grant && grant.actions.includes(action) && grant.resources.includes(id);
    const rights = this.db.query<{actions:string},[string,string]>(
      "SELECT actions FROM sm_roles JOIN sm_assign ON role=name WHERE subject=? AND resource=?"
    ).all(actor(c),id).flatMap(row=>JSON.parse(row.actions) as string[]);
    if(facts?.legacy && !delegated) rights.push(action);
    if(c.kind==="owner") rights.push(action);
    const allowed=!!r && !!facts && this.decide({subject:c,action,resource:{type:r.type,id},
      context:{member:facts.member || c.kind==="owner",rights,delegated,withinGrant}});
    const reason=allowed?"allowed":!r?"unknown resource":!facts?.member?"not a member":
      delegated&&!withinGrant?"outside grant":!rights.includes(action)?"missing role":"policy denied";
    if(record) this.audit(c,def?.id??"unknown",r?.id??"unknown",reason);
    return {allowed,reason};
  }
  visible(c:Caller,m:Method) {
    if(c.kind==="person" && c.grant && !m.remote) return false;
    return !m.permissions || m.permissions.every(b=>this.resources().some(r=>this.check(c,b.action,r.id,false).allowed));
  }
}
