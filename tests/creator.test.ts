import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Caller, open } from "../src/index.ts";
import { notes } from "./access.test.ts";

test("only an opted-in creator can choose a declared role on a fresh resource", async () => {
  const home=mkdtempSync(join(tmpdir(),"creator-"));
  const admin:Caller={kind:"person",person:{id:"root",role:"member"}};
  const app=await open({...notes,permissions:{...notes.permissions!,
    resources(db) {
      const extra=db.query<{id:string;login:string},[]>("SELECT * FROM books").all();
      return [{id:"old",type:"book",label:"Old",members:["root"]},
        ...extra.map(x=>({id:x.id,label:x.id,type:"book",members:[x.login]}))];
    },
    manage:{label:"Books",run(){},creator:{
      roles:["Reader"],
      create(db,name,login){
        db.run("INSERT INTO books VALUES (?,?)",[name,login]);
        return name==="collision"?"old":name;
      },
      rolesFor:(_,id)=>id==="new"?["Reader"]:[]
    }}
  }},home);
  const change=(input:object,c:Caller=admin)=>app.core.callNow(c,"admin.change",{request:JSON.stringify(input)});
  try {
    app.core.db.run("CREATE TABLE books(id TEXT PRIMARY KEY, login TEXT)");
    const create={op:"createForMe",name:"new",role:"Reader",subject:"visitor"};
    expect(()=>change(create,{...admin,grant:"external"})).toThrow();
    expect(()=>change(create,{kind:"person",person:{id:"visitor",role:"member"}})).toThrow();
    expect(()=>change({...create,role:"Contributor"})).toThrow();
    expect(()=>change({...create,name:"collision"})).toThrow();
    expect(app.core.db.query("SELECT * FROM books").all()).toHaveLength(0);
    change(create);
    expect(app.core.allowed(admin,"read","new")).toBe(true);
    expect(app.core.allowed(admin,"write","new")).toBe(false);
    const assign={op:"assign",subject:"person:root",name:"Reader",resources:["new"]};
    change({...assign,op:"remove"});
    expect(app.core.allowed(admin,"read","new")).toBe(false);
    expect(()=>change({...assign,resources:["new","old"]})).toThrow();
    expect(()=>change({...assign,name:"Contributor"})).toThrow();
    expect(app.core.allowed(admin,"read","new")).toBe(false);
    change(assign);
    expect(app.core.allowed(admin,"read","new")).toBe(true);
  } finally {app.stop();rmSync(home,{recursive:true,force:true});}
});
