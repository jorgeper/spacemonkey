import { z } from "zod";
import { type Access, type Resource, deny } from "./access.ts";
import { actor } from "./cedar.ts";
import { ADMINISTRATOR, type Caller, method, type Table } from "./methods.ts";
import { RpcError } from "./errors.ts";
import { buildWords } from "./build.ts";
import { titleOf } from "./home.ts";

const text=z.string().trim().min(1).max(160).regex(/^[^\p{C}]+$/u);
const change=z.object({
  op:z.enum(["createForMe","resource","role","retire","assign","remove","client","editClient","removeClient","revoke","preview"]),
  name:text, role:text.optional(), actions:z.array(text).default([]), resources:z.array(text).default([]),
  members:z.array(text).default([]), subject:text.optional(), redirect:z.string().url().optional()
});
function invalid(): never { throw new RpcError("invalid","Check the name, permissions, membership and exact callback."); }
function subject(id:string) {
  return /^(agent|person):.+/.test(id)?id:"person:"+id;
}
function user(a:Access,id:string):Caller {
  if(id.startsWith("agent:")) return {kind:"agent",name:id.slice(6)};
  const login=id.replace(/^person:/,"");
  return {kind:"person",person:a.person(login)??{id:login,role:"member"}};
}

// Only built-in roles that still match the declaration can be offered to a creator.
function creatorRoles(a:Access,c:Caller,r?:Resource) {
  const creator=a.spec.manage?.creator;
  if(!creator||c.kind!=="person"||!a.admin(c)) return [];
  const login=c.person.id;
  if(r && (r.localOnly||!r.members?.includes(login))) return [];
  const allowed=r===undefined?creator.roles:creator.rolesFor(a.db,r.id,login);
  return creator.roles.filter(name=>{
    if(!allowed.includes(name)||!Object.hasOwn(a.spec.roles??{},name)) return false;
    const saved=a.db.query<{actions:string},[string]>("SELECT actions FROM sm_roles WHERE builtin=1 AND name=?").get(name);
    return saved?.actions===JSON.stringify(a.spec.roles![name]);
  });
}

/** Ends all a connected app holds: its tokens, a consent or a code still on its way, and what each person let it do. */
function signOut(a:Access,client:string) {
  a.db.run("DELETE FROM sm_credentials WHERE json_extract(payload,'$.client')=?",[client]);
  a.db.run("UPDATE sm_grants SET revoked=1 WHERE client=?",[client]);
}

/** What the app calls the people it knows, by login: only those whose name is not their login. */
function names(a:Access,logins:string[]) {
  return Object.fromEntries([...new Set(logins)].flatMap(login=>{
    const name=a.person(login)?.name;
    return name && name!==login?[[login,name]]:[];
  }));
}

function inspect(a:Access,c:Caller) {
  const {db,spec,core}=a;
  const about=core.about();
  const resources=a.resources().filter(x=>!x.localOnly).map(r=>({...r,myRoles:creatorRoles(a,c,r)}));
  const assignments=db.query<{subject:string;role:string;resource:string},[]>("SELECT * FROM sm_assign").all();
  const grants=db.query<{subject:string},[]>("SELECT id,subject,client,limits,used,revoked FROM sm_grants").all();
  return {
    service:core.def.name, title:titleOf(core.def), version:core.def.version, actor:actor(c), provider:spec.provider,
    kit:about.kit, look:about.look, build:buildWords(about.build), network:about.network, administrator:spec.admin,
    storage:core.def.store===undefined?"Default SQLite store in the app home":"App-defined store",
    backup:core.def.backup==="state"?"State folder":"No state-folder backup declared",
    origin:a.origin, resourcePath:spec.resourcePath, manage:spec.manage?.label, singleOwner:spec.manage?.singleOwner, creatorRoles:creatorRoles(a,c),
    resources, ...a.catalog(),
    names:names(a,[spec.admin,...resources.flatMap(r=>r.members??[]),...grants.map(g=>g.subject),
      ...assignments.filter(x=>x.subject.startsWith("person:")).map(x=>x.subject.slice(7))].filter(Boolean)),
    roles:db.query("SELECT * FROM sm_roles").all(),
    assignments,
    clients:db.query("SELECT * FROM sm_clients").all(),
    grants,
    audit:db.query("SELECT * FROM sm_audit ORDER BY rowid DESC LIMIT 100").all()
  };
}
function apply(a:Access,c:Caller,input:string) {
  let raw;
  try { raw=JSON.parse(input); } catch { invalid(); }
  const parsed=change.safeParse(raw);
  if(!parsed.success) invalid();
  const {op,name,actions,resources,redirect,members}=parsed.data;
  const who=subject(parsed.data.subject??"");
  const {spec,db}=a;
  const known=a.resources().filter(x=>!x.localOnly);
  if(actions.some(x=>!spec.actions.some(s=>s.id===x))||resources.some(x=>!known.some(r=>r.id===x))) invalid();
  const role=db.query<{builtin:number},[string]>("SELECT builtin FROM sm_roles WHERE name=?").get(name);
  const self=actor(c);
  const current=known.find(r=>r.id===name);
  switch(op) {
    case "createForMe": {
      const creator=spec.manage?.creator;
      const selected=parsed.data.role;
      if(!creator||c.kind!=="person"||!selected||!creatorRoles(a,c).includes(selected)) deny();
      const before=new Set(a.resources().map(r=>r.id));
      const id=creator.create(db,name,c.person.id,selected);
      const created=a.resources().find(r=>r.id===id);
      if(!created||before.has(id)||!creatorRoles(a,c,created).includes(selected)) deny();
      db.run("INSERT INTO sm_assign VALUES (?,?,?)",[self,selected,id]);
      a.audit(c,"create",id,"allowed");
      a.audit(c,"assign",selected+" · "+id,"allowed");
      return {ok:true};
    }
    case "preview":
      return resources.flatMap(id=>spec.actions.map(({id:action})=>({id,action,...a.check(user(a,name),action,id,false)})));
    case "resource":
      if(!spec.manage) invalid();
      if(c.kind==="person" && members.includes(c.person.id) && !current?.members?.includes(c.person.id)) deny();
      spec.manage.run(db,name,members);
      break;
    case "role":
    case "retire":
      if(role?.builtin || db.query("SELECT 1 FROM sm_assign WHERE subject=? AND role=?").get(self,name)) deny();
      if(op==="role") {
        if(!actions.length) invalid();
        db.run("INSERT INTO sm_roles VALUES (?,?,1,0) ON CONFLICT(name) DO UPDATE SET actions=excluded.actions,version=version+1",[name,JSON.stringify(actions)]);
      } else {
        db.run("DELETE FROM sm_assign WHERE role=?",[name]);
        db.run("DELETE FROM sm_roles WHERE name=?",[name]);
      }
      break;
    case "assign":
    case "remove":
      if(!parsed.data.subject||!role||!resources.length) invalid();
      if(who===self && !resources.every(id=>known.some(r=>r.id===id && creatorRoles(a,c,r).includes(name)))) deny();
      for(const id of resources) db.run(op==="assign"?"INSERT OR IGNORE INTO sm_assign VALUES (?,?,?)":
        "DELETE FROM sm_assign WHERE subject=? AND role=? AND resource=?",[who,name,id]);
      break;
    case "client":
    case "editClient": {
      if(!redirect||!resources.length||!actions.length||!/^[\w.-]+$/.test(name)) invalid();
      const url=new URL(redirect);
      if(url.href!==redirect||url.hash||url.search||url.username||url.password||
        !(url.protocol==="https:"||url.protocol==="http:"&&url.hostname==="127.0.0.1")) invalid();
      if(actions.some(x=>!Object.values(a.core.table).some(m=>m.remote&&m.permissions?.some(b=>b.action===x)))) invalid();
      const saved=db.query<{redirect:string;limits:string},[string]>("SELECT redirect,limits FROM sm_clients WHERE id=?").get(name);
      if(db.query("SELECT 1 FROM sm_clients WHERE redirect=? AND id<>?").get(redirect,name))
        throw new RpcError("invalid","Another client already uses this callback.");
      const limits=JSON.stringify({actions,resources});
      if(op==="client") {
        if(saved) throw new RpcError("invalid","This client is already registered. Choose Edit to change it.");
        db.run("INSERT INTO sm_clients VALUES (?,?,?)",[name,redirect,limits]);
      } else {
        if(!saved) invalid();
        if(saved.redirect===redirect && saved.limits===limits) return {ok:true};
        // A pending consent or code must not survive a change to its registration.
        signOut(a,name);
        db.run("UPDATE sm_clients SET redirect=?,limits=? WHERE id=?",[redirect,limits,name]);
      }
      break;
    }
    case "removeClient":
      if(!db.query("SELECT 1 FROM sm_clients WHERE id=?").get(name)) throw new RpcError("invalid","There is no connected app with this ID.");
      // What people let it do stays, revoked: an app registered under the same ID later gets none of it back.
      signOut(a,name);
      db.run("DELETE FROM sm_clients WHERE id=?",[name]);
      break;
    case "revoke": db.run("UPDATE sm_grants SET revoked=1 WHERE id=?",[name]);break;
  }
  a.audit(c,op,name,"allowed");
  return {ok:true};
}

export function administration():Table {
  return {
    "admin.inspect":method({about:"Review permissions and interfaces.",who:[ADMINISTRATOR],run:({caller,access})=>inspect(access!,caller)}),
    "admin.change":method({about:"Apply an administration request as JSON.",who:[ADMINISTRATOR],changes:true,
      input:z.object({request:z.string().max(16000)}),
      run:({caller,access,db},{request})=>db.transaction(()=>apply(access!,caller,request))()})
  };
}
