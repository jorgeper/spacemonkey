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
  const app=await open({...notes,permissions:{...notes.permissions!,origin,resourcePath,person:(_,id)=>({id,role:"member"})}},home);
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
    const call=(book:string)=>resourcePath==="/rpc"?rpc(book):app.fetch(new Request(origin+resourcePath,{method:"POST",headers:{authorization:"Bearer "+tokens.access_token},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"write",arguments:{book}}})}));
    if(resourcePath==="/rpc") {
      expect(await (await call("one")).json()).toMatchObject({ok:true});
      expect(await (await call("two")).json()).toMatchObject({ok:false});
      expect(await (await rpc("one","admin.show")).json()).toMatchObject({ok:false});
    } else {
      expect((await rpc("one")).status).toBe(401);
      expect(await (await call("one")).json()).toMatchObject({result:{isError:false}});
      expect(await (await call("two")).json()).toMatchObject({result:{isError:true}});
    }
    const refresh={grant_type:"refresh_token",client_id:"demo",resource:origin+resourcePath,refresh_token:tokens.refresh_token};
    expect((await post("/token",refresh)).status).toBe(200);
    expect((await post("/token",refresh)).status).toBe(400);
    const grant=app.core.db.query<{id:string},[]>("SELECT id FROM sm_grants").get()!;
    change({op:"revoke",name:grant.id});
    expect((await call("one")).status).toBe(401);
  }finally{app.stop();rmSync(home,{recursive:true,force:true});}
});
