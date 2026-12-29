import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { open, type Caller } from "../src/index.ts";
import { notes } from "./access.test.ts";

test("browser authorization failures explain the next step without echoing request values",async()=>{
  const home=mkdtempSync(join(tmpdir(),"notes-feedback-"));
  const origin="https://notes.example.net/notes";
  let login="root";
  const app=await open({...notes,identify:()=>({id:login,role:"member"}),permissions:{...notes.permissions!,origin}},home);
  try {
    const callback="https://client.example.net/";
    const query=new URLSearchParams({response_type:"code",client_id:"example",redirect_uri:callback,
      scope:"write",resource:origin+"/mcp",state:"private-value",code_challenge:"x".repeat(43),code_challenge_method:"S256"});
    const browser=(q:URLSearchParams)=>app.fetch(new Request(origin+"/authorize?"+q,{headers:{accept:"text/html,application/xhtml+xml"}}));
    // The administrator is told where Administration is, under the path of the app's own address, and it is there.
    const me=await app.core.call({kind:"person",person:{id:"root",role:"member"}},"me",{}) as {administration?:string};
    expect(me.administration).toBe("/notes/admin");
    expect((await app.fetch(new Request(new URL(me.administration!,origin)))).status).toBe(200);
    expect((await app.fetch(new Request("https://notes.example.net/admin"))).status).not.toBe(200);
    const check=async(res:Response,heading:string)=>{
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.has("location")).toBe(false);
      const page=await res.text();
      expect(page).toContain(heading);
      expect(page).not.toContain("private-value");
      expect(page).not.toContain("client.example.net");
      return page;
    };
    const missing=await check(await browser(query),"isn't registered");
    expect(missing).toContain('href="./admin#connected-apps"');
    login="a";
    expect(await check(await browser(query),"Ask your administrator")).not.toContain("./admin#");
    login="root";
    const caller:Caller={kind:"person",person:{id:"root",role:"member"}};
    const change=(request:object)=>app.core.callNow(caller,"admin.change",{request:JSON.stringify(request)});
    change({op:"client",name:"example",redirect:callback,actions:["write"],resources:["one"]});
    const params=new URLSearchParams(query);
    params.set("redirect_uri",callback+"private-value");
    await check(await browser(params),"Callback address mismatch");
    const api=await app.fetch(new Request(origin+"/authorize?"+params,{headers:{accept:"application/json"}}));
    expect(await api.json()).toEqual({error:"invalid_request"});
    params.set("redirect_uri",callback);
    params.set("scope","read");
    await check(await browser(params),"outside its registration");
    params.set("resource",callback);
    await check(await browser(params),"Service address mismatch");
    params.append("state","private-value");
    await check(await browser(params),"Invalid connection request");
    const post=(body:URLSearchParams,path="/authorize")=>app.fetch(new Request(origin+path,{
      method:"POST",headers:{accept:"text/html",host:new URL(origin).host,origin:new URL(origin).origin},body}));
    await check(await post(new URLSearchParams({nonce:"private-value"})),"no longer valid");
    const token=await post(new URLSearchParams(),"/token");
    expect(await token.json()).toEqual({error:"invalid_request"});
    change({op:"assign",name:"Contributor",subject:"a",resources:["one"]});
    login="a";
    const page=await browser(query);
    expect(page.status).toBe(200);
    const nonce=/name="nonce" value="([^"]+)"/.exec(await page.text())![1]!;
    await check(await post(new URLSearchParams({nonce})),"Choose permissions for one resource");
    expect(app.core.db.query("SELECT id FROM sm_grants").all()).toHaveLength(0);
  } finally {app.stop();rmSync(home,{recursive:true,force:true});}
});

for (const resourcePath of ["/mcp","/rpc"] as const) test(resourcePath+" consent, code exchange, refresh rotation and live revocation",async()=>{
  const home=mkdtempSync(join(tmpdir(),"notes-auth-"));
  const origin="https://notes.example.net/notes";
  const methods={
    ...notes.methods,
    write:{...notes.methods.write!,who:["member"],ui:{resourceUri:"ui://notes/write",html:()=>"<p>Saved</p>"}},
    plain:{...notes.methods.write!,tool:"text_save"},
    list:{...notes.methods.list!,remote:true,ui:{resourceUri:"ui://notes/list",html:()=>"<p>Books</p>"}},
    move:{...notes.methods.move!,ui:{resourceUri:"ui://notes/move",html:()=>"<p>Move</p>"}},
  };
  // A person is one only where the app is: nobody signs in to a connected app unless `person` is handed the address.
  const app=await open({...notes,methods,permissions:{...notes.permissions!,origin,resourcePath,person:(_,id,at)=>at.address===origin?{id,role:"member"}:null}},home);
  try {
    const admin:Caller={kind:"person",person:{id:"root",role:"member"}};
    const change=(data:object)=>app.core.callNow(admin,"admin.change",{request:JSON.stringify(data)});
    const redirect="https://client.example.net/back";
    const post=(path:string,p:Record<string,string>)=>app.fetch(new Request(origin+path,{method:"POST",headers:{host:new URL(origin).host,origin:new URL(origin).origin},body:new URLSearchParams(p)}));
    const get=(path:string)=>app.fetch(new Request(origin+path));
    expect((await get("/admin")).status).toBe(403);
    expect(()=>change({op:"assign",subject:"root",name:"Contributor",resources:["one"]})).toThrow();
    change({op:"assign",subject:"a",name:"Contributor",resources:["one"]});
    change({op:"client",name:"demo",redirect,actions:["write"],resources:["one"]});
    const verifier="a".repeat(45);
    const params=new URLSearchParams({client_id:"demo",redirect_uri:redirect,response_type:"code",scope:"write",resource:origin+resourcePath,
      code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256",state:"xyz"});
    const authorize=()=>get("/authorize?"+params);
    const page=await authorize();
    expect(page.status).toBe(200);
    params.set("redirect_uri",redirect+"/other");
    expect((await authorize()).status).toBe(400);
    const nonce=/name="nonce" value="([^"]+)"/.exec(await page.text())![1]!;
    const back=await post("/authorize",{nonce,action:JSON.stringify(["one","write"])});
    expect(back.status).toBe(303);
    const code=new URL(back.headers.get("location")!).searchParams.get("code")!;
    const body={code,grant_type:"authorization_code",client_id:"demo",redirect_uri:redirect,code_verifier:verifier,resource:origin+resourcePath};
    expect((await post("/token",{...body,resource:origin})).status).toBe(400);
    const reply=await post("/token",body);
    expect(reply.status).toBe(200);
    expect((await post("/token",body)).status).toBe(400);
    const tokens=await reply.json() as {access_token:string;refresh_token:string};
    expect(tokens.access_token.startsWith("smat_")).toBe(true);
    expect(tokens.refresh_token.startsWith("smrt_")).toBe(true);
    const rpc=(book:string,method="write")=>app.fetch(new Request(origin+"/rpc",{method:"POST",
      headers:{authorization:"Bearer "+tokens.access_token},body:JSON.stringify({method,params:{book}})}));
    const mcp=(method:string,params={})=>app.fetch(new Request(origin+"/mcp",{method:"POST",headers:{authorization:"Bearer "+tokens.access_token},
      body:JSON.stringify({jsonrpc:"2.0",id:method.startsWith("notifications/")?undefined:1,method,params})}));
    const call=(book:string)=>resourcePath==="/rpc"?rpc(book):mcp("tools/call",{name:"write",arguments:{book}});
    if(resourcePath==="/rpc") {
      expect(await (await call("one")).json()).toMatchObject({ok:true});
      expect(await (await call("two")).json()).toMatchObject({ok:false});
      expect(await (await rpc("one","admin.show")).json()).toMatchObject({ok:false});
    } else {
      expect((await rpc("one")).status).toBe(401);
      const uri="ui://notes/write";
      const extensions={"io.modelcontextprotocol/ui":{mimeTypes:["text/html;profile=mcp-app"]}};
      const init=await mcp("initialize",{protocolVersion:"2025-06-18",capabilities:{extensions}});
      expect(init.headers.has("mcp-session-id")).toBe(false);
      expect(await init.json()).toMatchObject({result:{capabilities:{tools:{},resources:{},extensions}}});
      expect((await mcp("notifications/initialized")).status).toBe(202);
      const {result:{tools}}=await (await mcp("tools/list")).json() as {result:{tools:{name:string;_meta?:unknown}[]}};
      expect(tools).toMatchObject([{name:"write",_meta:{ui:{resourceUri:uri}}},{name:"text_save"}]);
      expect(tools[1]!._meta).toBeUndefined();
      expect(await (await mcp("tools/call",{name:"text_save",arguments:{book:"one"}})).json()).toEqual({
        jsonrpc:"2.0",id:1,result:{content:[{type:"text",text:"ok"}],isError:false},
      });
      expect(await (await mcp("resources/list")).json()).toMatchObject({result:{resources:[{uri}]}});
      const noToken=await app.fetch(new Request(origin+"/mcp",{method:"POST",body:JSON.stringify({
        jsonrpc:"2.0",id:2,method:"resources/read",params:{uri},
      })}));
      expect(noToken.status).toBe(401);
      expect(await (await mcp("resources/read",{uri})).json()).toMatchObject({result:{contents:[{uri,text:"<p>Saved</p>"}]}});
      for(const hidden of ["ui://notes/list","ui://notes/move"])
        expect(await (await mcp("resources/read",{uri:hidden})).json()).toMatchObject({error:{code:-32002}});
      expect(await (await call("one")).json()).toMatchObject({result:{isError:false,structuredContent:{value:"ok"},content:[{type:"text",text:"ok"}]}});
      expect(await (await call("two")).json()).toMatchObject({result:{isError:true}});
    }
    const refresh={grant_type:"refresh_token",client_id:"demo",resource:origin+resourcePath,refresh_token:tokens.refresh_token};
    expect((await post("/token",refresh)).status).toBe(200);
    expect((await post("/token",refresh)).status).toBe(400);
    const grant=app.core.db.query<{id:string},[]>("SELECT id FROM sm_grants").get()!;
    if(resourcePath==="/rpc") change({op:"revoke",name:grant.id});
    else {
      const next="https://new.example.net/";
      const edit={op:"editClient",name:"demo",redirect:next,actions:["write"],resources:["two"]};
      change({op:"client",name:"other",redirect:next+"other",actions:["write"],resources:["one"]});
      expect(()=>change({...edit,op:"client"})).toThrow();
      expect(()=>change({...edit,name:"missing"})).toThrow();
      expect(()=>change({...edit,redirect:next+"other"})).toThrow();
      expect(()=>change({...edit,redirect:"http://new.example.net/"})).toThrow();
      expect((await call("one")).status).toBe(200);
      params.set("redirect_uri",redirect);
      const pending=/name="nonce" value="([^"]+)"/.exec(await (await authorize()).text())![1]!;
      params.set("redirect_uri",next);
      expect((await authorize()).status).toBe(400);
      change(edit);
      expect((await post("/authorize",{nonce:pending,action:JSON.stringify(["one","write"])})).status).toBe(400);
      expect(app.core.db.query("SELECT revoked FROM sm_grants WHERE id=?").get(grant.id)).toEqual({revoked:1});
      change({op:"assign",subject:"a",name:"Contributor",resources:["two"]});
      const updated=await authorize();
      expect(updated.status).toBe(200);
      expect(await updated.text()).toContain("<h2>two</h2>");
      params.set("redirect_uri",redirect);
      expect((await authorize()).status).toBe(400);
    }
    expect((await call("one")).status).toBe(401);
    // Removed, an app is unknown: a consent on its way is refused, and under the same ID again it has none of what it had.
    const known={op:"client",name:"brief",redirect:"https://brief.example.net/back",actions:["write"],resources:["one"]};
    change(known);
    params.set("client_id","brief");
    params.set("redirect_uri",known.redirect);
    const waiting=/name="nonce" value="([^"]+)"/.exec(await (await authorize()).text())![1]!;
    const agreed=await post("/authorize",{nonce:waiting,action:JSON.stringify(["one","write"])});
    const given=await (await post("/token",{...body,client_id:"brief",redirect_uri:known.redirect,code:new URL(agreed.headers.get("location")!).searchParams.get("code")!})).json() as {access_token:string};
    const ask=async()=>(await app.fetch(new Request(origin+resourcePath,{method:"POST",headers:{authorization:"Bearer "+given.access_token},
      body:JSON.stringify(resourcePath==="/rpc"?{method:"write",params:{book:"one"}}:{jsonrpc:"2.0",id:1,method:"tools/list",params:{}})}))).status;
    expect(await ask()).toBe(200);
    const again=/name="nonce" value="([^"]+)"/.exec(await (await authorize()).text())![1]!;
    change({op:"removeClient",name:"brief"});
    expect(()=>change({op:"removeClient",name:"brief"})).toThrow("no connected app");
    expect(await ask()).toBe(401);
    expect((await authorize()).status).toBe(400);
    change(known);
    expect(await ask()).toBe(401);
    expect((await post("/authorize",{nonce:again,action:JSON.stringify(["one","write"])})).status).toBe(400);
    expect(app.core.db.query("SELECT revoked FROM sm_grants WHERE client='brief'").all()).toEqual([{revoked:1}]);
    if(resourcePath==="/mcp") expect((await mcp("resources/read",{uri:"ui://notes/write"})).status).toBe(401);
  }finally{app.stop();rmSync(home,{recursive:true,force:true});}
});

test("proxy and local RPC never exchange codes, credentials or issuer state", async () => {
  const home = mkdtempSync(join(tmpdir(), "notes-proxy-"));
  const origin = "http://127.0.0.1:39718", host = "notes.example.net", proxy = "https://" + host;
  const app = await open({ ...notes, gate: () => undefined, permissions: {
    ...notes.permissions!, origin, rpcProxyOrigin: proxy, resourcePath: "/rpc", person: (_, id) => ({ id, role: "member" }),
  } }, home);
  const change = (request: object) => app.core.callNow({kind:"owner"}, "admin.change", {request:JSON.stringify(request)});
  const redirect = "https://client.example.net/";
  const verifier = "a".repeat(45);
  const call = (site: string, path: string, body?: BodyInit, extra = {}) => {
    const headers = new Headers({host:new URL(site).host, ...extra});
    if (site === proxy) {
      headers.set("x-forwarded-host", host);
      headers.set("x-forwarded-proto", "https");
    }
    return app.fetch(new Request(site.replace("https:", "http:") + path, {method:body?"POST":"GET", headers, body}));
  };
  try {
    change({op:"assign",subject:"a",name:"Contributor",resources:["one"]});
    change({op:"client",name:"demo",redirect,actions:["write"],resources:["one"]});
    expect((await call("https://other.example.net","/admin")).status).toBe(403);
    expect((await call(origin,"/admin",undefined,{"x-forwarded-host":host})).status).toBe(403);
    await Promise.all([origin, proxy].map(async site => {
      const other = site === proxy ? origin : proxy;
      const data = await call(site, "/.well-known/oauth-authorization-server");
      expect(await data.json()).toMatchObject({issuer:site});
      const params = new URLSearchParams({client_id:"demo",redirect_uri:redirect,response_type:"code",scope:"write",resource:site+"/rpc",
        code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256",state:"xyz"});
      const page = await call(site, "/authorize?"+params);
      const nonce = /name="nonce" value="([^"]+)"/.exec(await page.text())![1]!;
      const approve = (at: string) => call(at, "/authorize", new URLSearchParams({nonce,action:JSON.stringify(["one","write"])}), {origin:at});
      expect((await approve(other)).status).toBe(400);
      const back = new URL((await approve(site)).headers.get("location")!);
      expect(back.searchParams.get("iss")).toBe(site);
      const exchange = (at: string) => call(at,"/token",new URLSearchParams({code:back.searchParams.get("code")!,grant_type:"authorization_code",
        client_id:"demo",redirect_uri:redirect,code_verifier:verifier,resource:at+"/rpc"}));
      expect((await exchange(other)).status).toBe(400);
      const tokens = await (await exchange(site)).json() as {access_token:string;refresh_token:string};
      const write = (at: string) => call(at, "/rpc", JSON.stringify({method:"write",params:{book:"one"}}), {authorization:"Bearer "+tokens.access_token});
      expect((await write(other)).status).toBe(401);
      expect(await (await write(site)).json()).toMatchObject({ok:true});
      const renew = (at: string) => call(at,"/token",new URLSearchParams({client_id:"demo",grant_type:"refresh_token",
        refresh_token:tokens.refresh_token,resource:at+"/rpc"}));
      expect((await renew(other)).status).toBe(400);
      expect((await renew(site)).status).toBe(200);
    }));
  } finally { app.stop(); rmSync(home,{recursive:true,force:true}); }
});
