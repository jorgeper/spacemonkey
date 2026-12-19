import { join } from "node:path";
import type { Access } from "./access.ts";
import type { Caller } from "./methods.ts";
import { html, oauth } from "./oauth.ts";

let css:Promise<string>|undefined;
async function styles() {
  const built=await Bun.build({entrypoints:[Bun.resolveSync("tofu/tofu.css",import.meta.dir)],minify:true});
  return await built.outputs.find(x=>x.path.endsWith(".css"))!.text()+
    "main.t-page{max-width:52rem;margin:auto;padding:1rem;overflow-wrap:anywhere}section,details{padding:1rem;border:1px solid var(--t-hair);border-radius:var(--t-r-md);background:var(--t-surface-2)}summary,label{cursor:pointer}pre,[role=status]{white-space:pre-wrap}label{display:block}main input,main select{max-width:100%}";
}

export async function adminPage(a:Access,req:Request,c:Caller|null) {
  const url=new URL(req.url);
  const base=a.spec.origin?new URL(a.spec.origin):null;
  const prefix=base?.pathname.replace(/\/$/,"")??"";
  if(base && (req.headers.get("x-forwarded-host")??url.host)!==base.host) return new Response(null,{status:403});
  if(url.pathname===prefix+"/admin.css") return new Response(await(css??=styles()),{headers:{"content-type":"text/css"}});
  if(url.pathname===prefix+"/admin.js") return new Response(Bun.file(join(import.meta.dir,"web","admin.js")));
  if(url.pathname===prefix+"/admin") {
    if(!c||!a.admin(c)) return new Response("Administrator sign-in required.",{status:403});
    return html('<script type="module" src="./admin.js"></script>');
  }
  if(base) return oauth(a,req,c);
}
