import { randomBytes, createHash } from "node:crypto";
import OAuth from "@node-oauth/oauth2-server";
import type { Access, Limit } from "./access.ts";
import { mayCall, inputSchema, toolName, type Caller } from "./methods.ts";
import { reply } from "./mcp.ts";

const random=()=>randomBytes(32).toString("base64url");
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const headers={"cache-control":"no-store","referrer-policy":"no-referrer"};
const json=(value:unknown,status=200)=>Response.json(value,{status,headers});
const invalid=()=>json({error:"invalid_request"},400);
const esc=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll('"',"&quot;");
const unique=(params:URLSearchParams)=>new Set(params.keys()).size===Array.from(params).length;
type Ticket=Limit & {id:string; client:string; subject:string; issuer:string; challenge:string; redirect:string; state:string};
type Entry={payload:string; expires:number};

function vault(a:Access) {
  const db=a.db;
  return {
    issue(kind:string,value:string,expires:number,t:Ticket) {
      db.run("DELETE FROM sm_credentials WHERE expires<=?",[Date.now()]);
      db.run("INSERT INTO sm_credentials VALUES(?,?,?,?,?)",[hash(value),kind,expires,t.id,JSON.stringify(t)]);
    },
    find(kind:string,value:string) {
      if(!value) return null;
      const row=db.query<Entry,[string,string,number]>("SELECT * FROM sm_credentials WHERE hash=? AND kind=? AND expires>?").get(hash(value),kind,Date.now());
      if(!row) return null;
      const t:Ticket=JSON.parse(row.payload);
      return t.issuer===a.spec.origin?{t,expires:new Date(row.expires)}:null;
    },
    consume(value:string) {return db.run("DELETE FROM sm_credentials WHERE hash=?",[hash(value)]).changes===1;}
  };
}

function asPerson(a:Access,id:string):Caller|null {
  const person=a.spec.person?.(a.db,id);
  return person && person.id===id && person.role==="member"?{kind:"person",person}:null;
}
function client(a:Access,id:string) {
  return a.db.query<{id:string;limits:string;redirect:string},[string]>("SELECT * FROM sm_clients WHERE id=?").get(id);
}
function available(a:Access,c:Caller,t:Limit,id:string) {
  return t.actions.filter(x=>a.check(c,x,id,false).allowed);
}
function consent(a:Access,c:Caller,params:URLSearchParams) {
  const p=Object.fromEntries(params);
  const app=client(a,p.client_id??"");
  if(c.kind!=="person"||c.person.role!=="member"||!app||!unique(params)||app.redirect!==p.redirect_uri||
    p.response_type!=="code"||p.code_challenge_method!=="S256"||!p.state||p.state.length>512||
    !/^[\w-]{43}$/.test(p.code_challenge??"")||p.resource!==a.spec.origin+"/mcp") return invalid();
  const limit:Limit=JSON.parse(app.limits);
  const actions=(p.scope??"").split(" ");
  if(!actions.length||actions.some(x=>!limit.actions.includes(x))) return invalid();
  const t:Ticket={...limit,id:crypto.randomUUID(),actions,subject:c.person.id,issuer:a.spec.origin!,client:app.id,
    redirect:app.redirect,challenge:p.code_challenge!,state:p.state};
  const nonce=random();
  vault(a).issue("consent",nonce,Date.now()+300000,t);
  const choices=t.resources.map(id=>{
    const allowed=available(a,c,t,id);
    if(!allowed.length) return "";
    return `<section><h2>${esc(id)}</h2>${allowed.map(x=>`<label><input type="checkbox" name="action" value="${esc(JSON.stringify([id,x]))}" ${t.resources.length===1?"checked":""}> ${esc(a.spec.actions.find(d=>d.id===x)!.label)} (${esc(x)})</label><br>`).join("")}</section>`;
  }).join("");
  return html(`<h1>Connect ${esc(app.id)}?</h1><p>Signed in as ${esc(t.subject)} · ${esc(a.core.def.name)}</p>
    <p>Return to ${esc(t.redirect)}</p><form method="post" action="./authorize" class="t-stack">
    <input type="hidden" name="nonce" value="${nonce}">${choices||"No access available. Ask your administrator."}
    <p>Choose permissions on one resource. Access continues until revoked.</p>
    <div class="t-cluster"><button class="t-btn primary" ${choices?"":"disabled"}>Allow</button>
    <button class="t-btn" name="decline" value="1">Decline</button></div></form>`);
}

export function html(content:string) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="stylesheet" href="./admin.css"><title>Service access</title><body><main class="t-page t-stack">${content}</main></body></html>`,
    {headers:{...headers,"referrer-policy":"origin","content-type":"text/html; charset=utf-8","content-security-policy":"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; font-src 'self' data:"}});
}

function approve(a:Access,c:Caller,p:URLSearchParams) {
  const nonce=p.get("nonce")??"",store=vault(a);
  const t=store.find("consent",nonce)?.t;
  if(!t||c.kind!=="person"||t.subject!==c.person.id||c.person.role!=="member"||!store.consume(nonce)) return invalid();
  const back=new URL(t.redirect);
  back.searchParams.set("state",t.state);
  back.searchParams.set("iss",t.issuer);
  if(p.has("decline")) back.searchParams.set("error","access_denied");
  else {
    const pairs=p.getAll("action").map(v=>JSON.parse(v));
    const resource=pairs[0]?.[0];
    if(!t.resources.includes(resource)||!pairs.every(([id,x])=>id===resource&&available(a,c,t,id).includes(x))) return invalid();
    t.resources=[resource]; t.actions=[...new Set<string>(pairs.map(v=>v[1]))];
    const code=random();
    store.issue("code",code,Date.now()+60000,t);
    back.searchParams.set("code",code);
  }
  return new Response(null,{status:303,headers:{...headers,location:back.href}});
}

async function exchange(a:Access,p:URLSearchParams) {
  const body=Object.fromEntries(p),issuer=a.spec.origin!;
  const store=vault(a);
  const kind=body.grant_type==="authorization_code"?"code":"refresh";
  const key=(kind==="code"?body.code:body.refresh_token)??"";
  const ticket=store.find(kind,key);
  if(!ticket||!unique(p)||body.resource!==issuer+"/mcp"||body.scope||body.client_secret||
    !["authorization_code","refresh_token"].includes(body.grant_type??"")) return invalid();
  const {t,expires}=ticket;
  const person=asPerson(a,t.subject);
  if(person?.kind!=="person"||body.client_id!==t.client||client(a,t.client)?.redirect!==t.redirect) return invalid();
  const app={id:t.client,grants:["authorization_code","refresh_token"],redirectUris:[t.redirect]};
  const common={client:app,user:{id:t.subject},scope:t.actions};
  const model={
    generateAccessToken:()=>"smat_"+random(),
    generateRefreshToken:()=>"smrt_"+random(),
    getClient:()=>app,
    getAuthorizationCode:()=>({...common,authorizationCode:key,codeChallenge:t.challenge,codeChallengeMethod:"S256",expiresAt:expires,redirectUri:t.redirect}),
    revokeAuthorizationCode:()=>store.consume(key),
    getRefreshToken:()=>({...common,refreshToken:key,refreshTokenExpiresAt:expires}),
    revokeToken:()=>store.consume(key),
    saveToken:(token:OAuth.Token)=>a.db.transaction(()=>{
      if(kind==="code") a.db.run("INSERT INTO sm_grants(id,client,subject,issuer,audience,limits) VALUES(?,?,?,?,?,?)",
        [t.id,t.client,t.subject,issuer,issuer+"/mcp",JSON.stringify({actions:t.actions,resources:t.resources})]);
      const c:Caller={kind:"person",person:person.person,grant:t.id};
      if(!a.grant(c)||!available(a,c,t,t.resources[0]!).length) throw Error("Revoked");
      store.issue("access",token.accessToken,token.accessTokenExpiresAt!.getTime(),t);
      store.issue("refresh",token.refreshToken!,token.refreshTokenExpiresAt!.getTime(),t);
      a.audit(c,kind==="code"?"consent":"renew",t.client,"allowed");
      return {...token,...common};
    })()
  };
  const lifetime=a.spec.accessSeconds??600;
  const server=new OAuth({model:model as unknown as OAuth.AuthorizationCodeModel,requirePKCE:true,
    accessTokenLifetime:lifetime,refreshTokenLifetime:30*86400,requireClientAuthentication:{refresh_token:false}});
  const request=new OAuth.Request({method:"POST",query:{},headers:{"content-type":"application/x-www-form-urlencoded","content-length":String(p.toString().length)},body});
  const token=await server.token(request,new OAuth.Response());
  return json({token_type:"Bearer",access_token:token.accessToken,refresh_token:token.refreshToken,expires_in:lifetime,
    scope:t.actions.join(" "),resources:t.resources,subject:t.subject,resource:body.resource,iss:issuer});
}

async function remote(a:Access,req:Request,meta:string) {
  const t=vault(a).find("access",/^Bearer ([\w.-]+)$/.exec(req.headers.get("authorization")??"")?.[1]??"")?.t;
  const who=t&&asPerson(a,t.subject);
  const c:Caller|null=who?.kind==="person"?{...who,grant:t!.id}:null;
  if(!c||!a.grant(c)) return new Response(null,{status:401,headers:{...headers,"www-authenticate":`Bearer resource_metadata="${meta}"`}});
  if(req.method!=="POST") return new Response(null,{status:405});
  const body=await req.text();
  if(body.length>1048576||!a.grant(c)) return invalid();
  const core=a.core;
  const tools=Object.entries(core.table).filter(([,m])=>m.remote&&mayCall(c,m.who)&&a.visible(c,m))
    .map(([method,m])=>({name:toolName(method,m),method,inputSchema:inputSchema(m),description:m.about,changes:!!m.changes}));
  a.db.run("UPDATE sm_grants SET used=? WHERE id=?",[Date.now(),t!.id]);
  if(!tools.length) a.audit(c,"discovery",t!.resources[0]!,"missing role or membership");
  const result=await reply(body,{name:core.def.name,version:core.def.version,tools,
    async call(name,input) {
      try { return {ok:true,result:await core.call(c,name,input)}; }
      catch {return {ok:false,message:"Operation refused."};}
    }});
  return result?json(result):new Response(null,{status:202});
}

export async function oauth(a:Access,req:Request,c:Caller|null) {
  const issuer=a.spec.origin!;
  const base=new URL(issuer),url=new URL(req.url);
  const resource=issuer+"/mcp";
  const metadata=base.origin+"/.well-known/oauth-protected-resource"+new URL(resource).pathname;
  const scopes_supported=[...new Set(Object.values(a.core.table).flatMap(m=>m.remote?m.permissions!.map(b=>b.action):[]))];
  if(url.pathname===new URL(metadata).pathname) return json({resource,authorization_servers:[issuer],scopes_supported});
  if(url.pathname==="/.well-known/oauth-authorization-server"+base.pathname.replace(/\/$/,"")) return json({
    issuer,authorization_endpoint:issuer+"/authorize",token_endpoint:issuer+"/token",revocation_endpoint:issuer+"/revoke",
    scopes_supported,response_types_supported:["code"],grant_types_supported:["authorization_code","refresh_token"],
    authorization_response_iss_parameter_supported:true,code_challenge_methods_supported:["S256"],token_endpoint_auth_methods_supported:["none"]});
  const path=base.origin+url.pathname;
  try {
    if(path===resource) return await remote(a,req,metadata);
    if(path===issuer+"/authorize"&&req.method==="GET"&&c) return consent(a,c,url.searchParams);
    if(![issuer+"/authorize",issuer+"/token",issuer+"/revoke"].includes(path)) return undefined;
    if(req.method!=="POST"||!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return invalid();
    const p=new URLSearchParams(await req.text());
    if(path===issuer+"/authorize"&&c&&req.headers.get("origin")===base.origin) return approve(a,c,p);
    if(path===issuer+"/token") return await exchange(a,p);
    if(path===issuer+"/revoke") {
      const token=p.get("token")??"",store=vault(a);
      const t=(store.find("refresh",token)??store.find("access",token))?.t;
      if(t&&t.client===p.get("client_id")) a.db.run("UPDATE sm_grants SET revoked=1 WHERE id=?",[t.id]);
      return json({});
    }
  } catch { return json({error:"invalid_grant"},400); }
  return invalid();
}
