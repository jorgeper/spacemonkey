import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";
import { type AppDef, type Caller, ensureHome, ensureToken, method, run, start } from "../src/index.ts";
import { mcpServer } from "../src/fronts.ts";
import { mcpMessage } from "../src/client.ts";
import { answer, serveStdio } from "../src/mcp.ts";

const books=["one","two","three"];
const who=["member","agent"];
const input=z.object({book:z.string()});
const write={action:"write",targets:(_:unknown,i:{book:string})=>[i.book]};
export const notes:AppDef={
  name:"notes", port:0,pagePort:0, identify:()=>({id:"a",role:"member"}),
  permissions:{
    admin:"root",provider:"fixture",
    actions:["read","write"].map(id=>({id,label:id,resource:"book"})),
    roles:{Contributor:["read","write"],Reader:["read"]},
    resources:()=>books.map(id=>({id,type:"book",label:id})),
    facts:()=>({member:true}),
    event:(core,c,e)=>core.allowed(c,"read",(e as {book:string}).book)
  },
  methods:{
    list:method({who,about:"My books",permissions:[{action:"read",targets:({allowed})=>books.filter(b=>allowed("read",b))}],
      run:({allowed})=>books.filter(b=>allowed("read",b))}),
    write:method({who,about:"Write",input,remote:true,permissions:[write],run:()=>"ok"}),
    move:method({who,about:"Move",input,permissions:[write,{action:"write",targets:()=>["two"]}],run:()=>"ok"}),
    nested:method({who,about:"Nested",input,run:({call},i)=>call("write",i)})
  }
};

test("stdio discovery and reads follow the agent's current roles on the running core", async () => {
  const home = mkdtempSync(join(tmpdir(), "notes-views-"));
  ensureHome(home);
  ensureToken(home, "notes");
  const uri = "ui://notes/write";
  const methods = { ...notes.methods, write: { ...notes.methods.write!, ui: { resourceUri: uri, html: () => "<p>Saved</p>" } } };
  const app = await start({ ...notes, methods }, home);
  try {
    const { token } = app.core.callNow({ kind: "owner" }, "token.create", { name: "a" }) as { token: string };
    const lines = [
      { id: 1, method: "resources/list" },
      { id: 2, method: "resources/read", params: { uri } },
      { id: 3, method: "tools/call", params: { name: "write", arguments: { book: "one" } } },
    ].map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
    async function read() {
      const messages: object[] = [];
      await serveStdio(Readable.from(lines), (m) => messages.push(m), {
        forward: (body) => mcpMessage(notes, body, { home, port: app.port, token }),
      });
      return messages;
    }
    app.core.db.run("INSERT INTO sm_assign VALUES ('agent:a','Contributor','one')");
    expect(await read()).toMatchObject([
      { result: { resources: [{ uri }] } },
      { result: { contents: [{ uri, text: "<p>Saved</p>" }] } },
      { result: { structuredContent: { value: "ok" } } },
    ]);
    app.core.db.run("DELETE FROM sm_assign WHERE subject='agent:a'");
    expect(await read()).toMatchObject([
      { result: { resources: [] } }, { error: { code: -32002 } }, { error: { code: -32602 } },
    ]);
  } finally { app.stop(); rmSync(home, { recursive: true, force: true }); }
});

test("Notes checks every transport and target, including nested calls and live subscriptions",async()=>{
  const home=mkdtempSync(join(tmpdir(),"notes-"));
  ensureHome(home);ensureToken(home,"notes");
  let app=await start(notes,home);
  const c:Caller={kind:"person",person:{id:"a",role:"member"}};
  try {
    for(const subject of ["person:a","agent:a"]) {
      for(const [book,role] of [["one","Contributor"],["two","Reader"]] as const)
        app.core.db.run("INSERT INTO sm_assign VALUES (?,?,?)",[subject,role,book]);
    }
    const token=(app.core.callNow({kind:"owner"},"token.create",{name:"a"}) as {token:string}).token;
    for(const [book,ok] of [["one",true],["two",false],["three",false]] as const) {
      for(const target of [{page:{address:"http://127.0.0.1:"+app.pagePort,bearer:"fixture"}},{port:app.port,token}]) {
        expect(await run(notes,["write",book],{out:()=>{},err:()=>{}},{...target,home})).toBe(ok?0:1);
        const res=await fetch("http://127.0.0.1:"+(target.page?app.pagePort:app.port)+"/rpc",{
          method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},
          body:JSON.stringify({method:"write",params:{book}})});
        expect((await res.json() as {ok:boolean}).ok).toBe(ok);
      }
      const msg=await answer({id:1,method:"tools/call",params:{name:"write",arguments:{book}}},mcpServer(app.core,c));
      expect(msg).toMatchObject({result:{isError:!ok}});
    }
    expect(app.core.callNow(c,"list",{})).toEqual(["one","two"]);
    expect(()=>app.core.callNow(c,"nested",{book:"two"})).toThrow();
    expect(()=>app.core.callNow(c,"move",{book:"one"})).toThrow();
    expect(app.core.allowed(c,"unknown","one")).toBe(false);
    app.stop(); app=await start(notes,home);
    expect(app.core.callNow(c,"write",{book:"one"})).toBe("ok");
    const events:object[]=[];
    app.core.subscribe(c,e=>events.push(e));
    app.core.emit({book:"one"});
    app.core.db.run("DELETE FROM sm_assign WHERE subject='person:a'");
    app.core.emit({book:"one"});
    expect(events).toHaveLength(1);
    expect(()=>app.core.callNow(c,"write",{book:"one"})).toThrow();
  }finally{app.stop();rmSync(home,{recursive:true,force:true});}
});
