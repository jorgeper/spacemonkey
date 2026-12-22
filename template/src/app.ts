import type { AppDef } from "spacemonkey";
import { methods, migrations } from "./methods.ts";

// Keep this backup declaration only while everything to restore lives under state.
const storage = { migrations, backup: "state" } as const;

export const def: AppDef = {
  name: "__name__",
  version: "0.1.0",
  about: "__Name__ keeps short notes. Replace this sentence: people read it in `__name__ help` and agents are told it.",
  port: __port__,
  methods,
  ...(process.env.NOTES_ADMIN ? {
    permissions: {
      admin:process.env.NOTES_ADMIN, origin:process.env.NOTES_ORIGIN, provider:"Trusted proxy",
      actions:["read","add","remove"].map(id=>({id,label:id+" notes",resource:"book"})),
      resources:()=>[{id:"notes",label:"Notes",type:"book"}],
      roles:{Reader:["read"]},
      person:(_,id)=>({id,role:"member"}),
      facts:(_,c)=>({member:true,legacy:c.kind==="agent"}),
      event:(core,c)=>core.allowed(c,"read","notes")
    },
    methods:Object.fromEntries(Object.entries(methods).map(([key,m])=>[key,{...m,
      permissions:[{action:({"note.list":"read","note.add":"add","note.remove":"remove"} as Record<string,string>)[key]!,targets:()=>["notes"]}],
      remote:key==="note.list"||key==="note.add"}]))
  } : {}),
  ...storage,
  web: import.meta.dir+"/web",
  // Who is looking at the page is the kit's to say, from `[network] mode` in config.toml: Tailscale's word on a
  // tailnet, else a sign-in link from `__name__ web link`. An app with a sign-in proxy of its own gives
  // `identify` here: `proxyIdentity`, or a function from the request to a person, or null.
};
