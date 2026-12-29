import { join } from "node:path";
import type { Access } from "./access.ts";
import type { Caller } from "./methods.ts";
import { html, oauth } from "./oauth.ts";

// The sign-in, the approval of a connected app and what went wrong with it: a few words on a page of their own.
const PLAIN = `main.t-page{max-width:52rem;margin:auto;padding:1rem;overflow-wrap:anywhere}
main.t-page :is(section,details){padding:1rem;border:1px solid var(--t-hair);border-radius:var(--t-r-md);background:var(--t-surface-2)}
main.t-page :is(summary,label){cursor:pointer}main.t-page label{display:block}
main.t-page :is(pre,[role=status]){white-space:pre-wrap}main.t-page :is(input,select){max-width:100%}`;

// Administration: its sections in a column at the side, as Tofu has it in Settings, and the open one beside it. On
// a narrow screen the column is the first page, and a section opens in its place.
const ADMINISTRATION = `.adm{display:grid;grid-template-columns:250px minmax(0,1fr);min-height:100dvh}
.adm:has(>.adm-page:only-child){display:block}
.adm-nav{position:sticky;top:0;height:100dvh;overflow-y:auto;padding:var(--t-4) var(--t-2);border-right:.5px solid var(--t-hair)}
.adm-top{padding:0 var(--t-3) var(--t-4)}
.adm-top b{display:block;font:var(--t-title-weight) var(--t-text-lg)/1.3 var(--t-font-title);letter-spacing:-.02em}
.adm-nav .t-group{margin-bottom:var(--t-4)}.adm-nav .t-group-title{padding:0 var(--t-3)}.adm-nav .t-group-body{background:none}
.adm-nav .t-row{min-height:max(var(--t-tap),calc(40px * var(--t-density)));padding:calc(6px * var(--t-density)) var(--t-3);border-radius:var(--t-r-md)}
.adm-nav .t-row::before,.adm-nav .t-chev{display:none}.adm-nav .t-row[aria-current=page]{background:var(--t-raised)}
.adm-page{width:100%;max-width:var(--t-col);margin:0 auto;padding:var(--t-5);overflow-wrap:anywhere}
.adm-back{display:inline-flex;align-items:center;gap:var(--t-1);min-height:var(--t-tap);color:var(--t-link);font-size:var(--t-text-md);text-decoration:none}
.adm-back.narrow{display:none}
.adm-back>svg{width:1.3em;height:1.3em;flex:none;margin-left:-.35em}.adm-page .t-tile>svg{width:60%;height:60%}
.adm-head{display:flex;flex-wrap:wrap;align-items:center;gap:var(--t-2);margin-bottom:var(--t-4)}
.adm-head h1{flex:1;margin:0;font:var(--t-title-weight) var(--t-text-xl)/1.2 var(--t-font-title);letter-spacing:-.02em;outline:0}
.adm-note{margin:0 0 var(--t-4);color:var(--t-muted);font-size:var(--t-text-md)}
.adm-page .t-seg{margin-bottom:var(--t-3)}.adm-page .t-group-body>.t-details{border-radius:0;background:none}
.adm-page button.t-row.add{color:var(--t-link)}
.adm-schema summary{cursor:pointer}.adm-schema pre{overflow-x:auto;font-size:var(--t-text-sm)}
.adm-ticks{display:flex;flex-direction:column;align-items:flex-start;gap:var(--t-2);margin-top:var(--t-4)}
.adm-dialog{max-height:calc(100dvh - 2 * var(--t-4));overflow-y:auto}.adm-dialog .t-dialog-body{margin-top:var(--t-3)}
.adm-dialog :is(.t-input,.t-select){border:1px solid var(--t-hair)}
.adm-dialog .t-dialog-acts{flex-wrap:wrap}.adm-dialog .t-wait-note{flex-basis:100%;order:-1;margin:0}
.adm-answer{display:flex;align-items:center;justify-content:space-between;gap:var(--t-3);width:100%}
@media (max-width:700px){
.adm{display:block}.adm[data-open] .adm-nav,.adm:not([data-open]) .adm-page:not(:only-child){display:none}
.adm-nav{position:static;height:auto;padding:var(--t-4);border-right:0}
.adm-top{padding:0 var(--t-4) var(--t-5)}.adm-top b{font-size:var(--t-text-xl)}
.adm-nav .t-group-title{padding:0 var(--t-4)}.adm-nav .t-group-body{background:var(--t-surface)}
.adm-nav .t-row{min-height:max(var(--t-tap),calc(48px * var(--t-density)));padding:var(--t-2) var(--t-4);border-radius:0}
.adm-nav .t-row+.t-row::before,.adm-nav .t-chev{display:block}.adm-nav .t-row[aria-current=page]{background:none}
.adm-page{padding:var(--t-4)}.adm-back.narrow{display:inline-flex}
.adm-page .t-row.role{flex-wrap:wrap}.adm-page .t-row.role>.t-row-main{flex-basis:100%}
.adm-dialog .t-wait-note{order:1}
}`;

let css:Promise<string>|undefined;
async function styles() {
  const built=await Bun.build({entrypoints:[Bun.resolveSync("tofu/tofu.css",import.meta.dir)],minify:true});
  return await built.outputs.find(x=>x.path.endsWith(".css"))!.text()+PLAIN+ADMINISTRATION;
}
let js:Promise<string>|undefined;
async function script() {
  const built=await Bun.build({entrypoints:[join(import.meta.dir,"web","admin.ts")],minify:true,target:"browser"});
  return await built.outputs[0]!.text();
}

export async function adminPage(a:Access,req:Request,c:Caller|null) {
  const url=new URL(req.url);
  const base=a.origin?new URL(a.origin):null;
  const prefix=a.prefix;
  if(base && (req.headers.get("x-forwarded-host")??url.host)!==base.host) return new Response(null,{status:403});
  if(url.pathname===prefix+"/admin.css") return new Response(await(css??=styles()),{headers:{"content-type":"text/css"}});
  if(url.pathname===prefix+"/admin.js") return new Response(await(js??=script()),{headers:{"content-type":"text/javascript"}});
  if(url.pathname===prefix+"/admin") {
    if(!c||!a.admin(c)) return new Response("Administrator sign-in required.",{status:403});
    return html('<script type="module" src="./admin.js"></script>',200,"Administration","adm");
  }
  if(base) return oauth(a,req,c);
}
