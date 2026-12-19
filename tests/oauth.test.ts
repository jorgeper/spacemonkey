import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { open, type Caller } from "../src/index.ts";
import { notes } from "./access.test.ts";

test("Exact consent, code exchange, refresh rotation and live revocation",async()=>{
  const home=mkdtempSync(join(tmpdir(),"notes-auth-"));
  const origin="https://notes.example.net/notes";
  const app=await open({...notes,permissions:{...notes.permissions!,origin,person:(_,id)=>({id,role:"member"})}},home);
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
    const params=new URLSearchParams({client_id:"demo",redirect_uri:redirect,response_type:"code",scope:"write",resource:origin+"/mcp",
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
    const body={code,grant_type:"authorization_code",client_id:"demo",redirect_uri:redirect,code_verifier:verifier,resource:origin+"/mcp"};
    expect((await post("/token",{...body,resource:origin})).status).toBe(400);
    const reply=await post("/token",body);
    expect(reply.status).toBe(200);
    expect((await post("/token",body)).status).toBe(400);
    const tokens=await reply.json() as {access_token:string;refresh_token:string};
    expect(tokens.access_token.startsWith("smat_")).toBe(true);
    expect(tokens.refresh_token.startsWith("smrt_")).toBe(true);
    const call=(book:string)=>app.fetch(new Request(origin+"/mcp",{method:"POST",headers:{authorization:"Bearer "+tokens.access_token},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"write",arguments:{book}}})}));
    expect(await (await call("one")).json()).toMatchObject({result:{isError:false}});
    expect(await (await call("two")).json()).toMatchObject({result:{isError:true}});
    const refresh={grant_type:"refresh_token",client_id:"demo",resource:origin+"/mcp",refresh_token:tokens.refresh_token};
    expect((await post("/token",refresh)).status).toBe(200);
    expect((await post("/token",refresh)).status).toBe(400);
    const grant=app.core.db.query<{id:string},[]>("SELECT id FROM sm_grants").get()!;
    change({op:"revoke",name:grant.id});
    expect((await call("one")).status).toBe(401);
  }finally{app.stop();rmSync(home,{recursive:true,force:true});}
});
