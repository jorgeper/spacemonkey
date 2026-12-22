const main=document.querySelector("main")
const destinations=new Map([["#connected-apps","Connected apps"],["#people","People"],["#roles","Roles"],
  ["#audit","Audit"],["#interfaces","Interfaces"],["#diagnostics","Diagnostics"],["#data","Data"]])
let view=destinations.get(location.hash)||"Overview",data,busy=false
function el(tag,text="",cls=""){
  const n=document.createElement(tag)
  n.textContent=text
  n.className=cls
  return n
}
function button(label,fn,active=false){
  const b=el("button",label,"t-btn small"+(active?" primary":""))
  b.type="button"
  b.onclick=fn
  return b
}
function section(title,...nodes){
  const box=el("section","","t-stack")
  box.append(el("h2",title),...nodes)
  main.append(box)
  return box
}
function field(label,value="",options){
  const n=el(options?"select":"input","","t-input")
  n.setAttribute("aria-label",label)
  n.placeholder=label
  for(const x of options||[])n.append(el("option",x))
  if(value)n.value=value
  const wrap=el("label",label)
  wrap.append(n)
  return {wrap,n}
}
function checks(options,selected=[]){
  const wrap=el("div","","t-stack")
  for(const [id,label] of options){
    const row=el("label"),input=el("input")
    input.type="checkbox";input.value=id;input.checked=selected.includes(id)
    row.append(input," "+label);wrap.append(row)
  }
  return {wrap,values:()=>Array.from(wrap.querySelectorAll(":checked"),x=>x.value)}
}
const statusLine=el("p")
statusLine.role="status"
async function rpc(method,params={}){
  const res=await fetch("./rpc",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({method,params})})
  const result=await res.json()
  if(!result.ok)throw Error(result.error.message)
  return result.result
}
async function load(request){
  if(busy)return
  if(request&&request.op!=="preview"){
    const message=request.op==="createForMe"
      ?"Create “"+request.name+"” for "+data.actor.slice(7)+" with the "+request.role+" role?"
      :request.op==="editClient"
      ?"Update "+request.name+"?\nCallback: "+request.redirect+"\nResources: "+request.resources.join(", ")+"\nPermissions: "+request.actions.join(", ")+"\nChanging this registration ends all connections and pending approvals for this app. Everyone must connect again."
      :"Apply "+request.op+" to "+[request.subject,request.name,request.redirect,...(request.resources||[]),...(request.members||[]),...(request.actions||[])].filter(Boolean).join(" · ")+"? Existing access changes immediately."
    if(!confirm(message))return
  }
  busy=true
  statusLine.textContent="Checking access…"
  try{
    if(request){
      const result=await rpc("admin.change",{request:JSON.stringify(request)})
      if(request.op==="preview"){
        statusLine.textContent=result.map(r=>r.id+" · "+r.action+" — "+r.reason).join("\n")
        return
      }
    }
    data=await rpc("admin.inspect")
    render()
    statusLine.textContent=request?.op==="editClient"?"Saved "+request.name+". Return to the app and connect again."
      :request?.op==="client"?"Registered "+request.name+". Return to the app and start the connection.":request?"Saved.":""
  }catch(e){
    statusLine.replaceChildren(e.message+" ",button("Read again",()=>load()))
  }finally{busy=false}
}
function render(){
  const {roles,resources,actions,methods,assignments,manage}=data
  const ids=resources.map(r=>r.id)
  const nav=el("nav","","t-cluster")
  // An app that declares no permissions has no roles to give, and nothing for another app to be allowed.
  const shared=actions.length?["Roles","People","Connected apps"]:[]
  if(!actions.length&&["Roles","People","Connected apps"].includes(view)) view="Overview"
  for(const tab of ["Overview","Interfaces",...(manage?[manage]:[]),...shared,"Audit","Diagnostics","Data"]){
    nav.append(button(tab,()=>{view=tab;statusLine.textContent="";render()},view===tab))
  }
  const back=el("a","← "+data.service)
  back.href="./"
  main.replaceChildren(back,el("h1","Administration"),nav,statusLine)
  const options=actions.map(x=>[x.id,x.label+" · "+x.id])
  if(view==="Diagnostics"){
    section(data.service+" "+(data.version||""),el("p","Administration RPC responded · "+new Date().toLocaleString()),
      el("p","Identity provider · "+data.provider),el("p","Address · "+(data.origin||location.origin)),
      el("p",methods.length+" methods · "+data.routes.length+" declared routes"),button("Check again",()=>load()))
  }
  if(view==="Data"){
    section("App storage",el("p",data.storage),el("p","Backups · "+data.backup),
      el("p",resources.length+" visible resources"))
  }
  if(view==="Overview"){
    section(data.service+" "+(data.version||""),el("p","Signed in as · "+data.actor),
      el("p","Administrator · "+(data.administrator||"the owner, on the command line")),el("p","Identity provider · "+data.provider),
      el("p","CLI · RPC · Web · Local MCP"+(data.origin?" · OAuth at "+data.origin+(data.resourcePath||"/mcp"):"")),
      ...(actions.length?[el("p",roles.length+" roles · "+assignments.length+" assignments · "+data.clients.length+" apps")]:[]),button("Read again",()=>load()))
    section("Versions",el("p",data.service+" · "+(data.version||"no version")),el("p","Space Monkey · "+data.kit),
      ...(data.look?[el("p","Tofu · "+data.look)]:[]),el("p","Build · "+data.build),el("p","Network · "+data.network))
  }
  if(view==="Interfaces"){
    for(const m of methods){
      const d=el("details")
      d.id="method-"+m.name
      d.append(el("summary",m.name+" · "+(m.changes?"Write":"Read")),el("p",m.about),
        el("p","CLI "+m.cli+" · RPC "+m.name+" · "+m.who.join(", ")+(m.tool?" · MCP "+m.tool+(m.remote?" (remote)":" (local)"):"")))
      for(const x of m.actions)d.append(el("p",x+" · "+(roles.filter(r=>JSON.parse(r.actions).includes(x)).map(r=>r.name).join(", ")||"No roles")))
      d.append(el("pre",JSON.stringify({input:m.input,output:m.output},null,2)))
      main.append(d)
    }
    for(const r of data.routes)main.append(el("p",r.path+" · "+(r.action||r.restriction)))
  }
  if(view===manage){
    if(data.creatorRoles?.length){
      const name=field("New name"),role=field("My role","",["Choose a role",...data.creatorRoles])
      const details=el("p")
      const create=button("Create for me",()=>load({op:"createForMe",name:name.n.value.trim(),role:role.n.value}),true)
      function update(){
        const selected=roles.find(r=>r.name===role.n.value&&data.creatorRoles.includes(r.name))
        create.disabled=!name.n.value.trim()||!selected
        details.textContent=selected?actions.filter(a=>JSON.parse(selected.actions).includes(a.id)).map(a=>a.label).join(" · "):""
      }
      name.n.oninput=role.n.onchange=update
      update()
      section("Create for myself",el("p","Only "+data.actor.slice(7)+" will be a member. Your role sets the most access you can give yourself here."),
        name.wrap,role.wrap,details,create)
    }
    const id=field("Name"),people=field(data.singleOwner?"Owner login":"Members, separated by commas")
    section(data.singleOwner?"Create for one owner":"Create or update",id.wrap,people.wrap,button(data.singleOwner?"Create":"Save members",()=>load({op:"resource",name:id.n.value,members:people.n.value.split(",").map(x=>x.trim()).filter(Boolean)}),true))
    for(const r of resources)section(r.label,el("p",(r.members||[]).join(", ")),...(data.singleOwner?[]:[button("Edit",()=>{id.n.value=r.id;people.n.value=r.members.join(", ");id.n.focus()})]))
  }
  if(view==="Roles"){
    const edit=(r,copy=false)=>{
      const name=field("Role name",copy?"":r?.name),choices=checks(options,r?JSON.parse(r.actions):[])
      box.replaceChildren(el("h2",r&&!copy?"Edit role":"New role"),name.wrap,choices.wrap,button("Save role",()=>load({op:"role",name:name.n.value,actions:choices.values()}),true))
      if(r)name.n.focus()
    }
    const box=section("New role")
    edit()
    for(const r of roles){
      const row=section(r.name,el("p",JSON.parse(r.actions).join(", ")),button("Copy",()=>edit(r,true)))
      if(!r.builtin)row.append(button("Edit",()=>edit(r)),button("Retire",()=>load({op:"retire",name:r.name})))
      for(const a of actions.filter(a=>JSON.parse(r.actions).includes(a.id))){
        for(const m of a.methods)row.append(button(m,()=>{view="Interfaces";render();const d=document.getElementById("method-"+m);d.open=true;d.scrollIntoView()}))
      }
    }
  }
  if(view==="People"){
    const person=field("Login or agent:name"),role=field("Role","",roles.map(r=>r.name)),target=field("Resource","",ids)
    for(const r of resources.filter(r=>r.myRoles?.length)){
      const me=data.actor.slice(7)
      const current=assignments.filter(x=>x.subject===data.actor&&x.resource===r.id).map(x=>x.role)
      const box=section("My access · "+r.label,el("p",me+" · "+(current.join(", ")||"No role")),
        button("Preview my access",()=>load({op:"preview",name:me,resources:[r.id]})))
      for(const name of r.myRoles){
        const has=current.includes(name)
        box.append(button((has?"Remove ":"Add ")+name,()=>load({op:has?"remove":"assign",name,subject:me,resources:[r.id]})))
      }
    }
    section("Access by resource",person.wrap,role.wrap,target.wrap,
      button("Assign",()=>load({op:"assign",subject:person.n.value,name:role.n.value,resources:[target.n.value]}),true),
      button("Preview",()=>load({op:"preview",name:person.n.value,resources:[target.n.value]})))
    for(const x of assignments.filter(x=>x.subject!==data.actor||!resources.some(r=>r.id===x.resource&&r.myRoles?.includes(x.role))))section(x.subject,el("p",x.role+" · "+x.resource),button("Remove",()=>load({op:"remove",name:x.role,subject:x.subject,resources:[x.resource]})))
  }
  if(view==="Connected apps"){
    const box=section("Register a client")
    function edit(c){
      const limits=c?JSON.parse(c.limits):{}
      const id=field("Client ID",c?.id),redirect=field("Exact callback",c?.redirect)
      id.n.readOnly=!!c
      const perms=checks(options.filter(([x])=>methods.some(m=>m.remote&&m.actions.includes(x))),limits.actions)
      const targets=checks(resources.map(r=>[r.id,r.label]),limits.resources)
      const save=button(c?"Save changes":"Register",()=>load({op:c?"editClient":"client",name:c?c.id:id.n.value,
        redirect:redirect.n.value.trim(),actions:perms.values(),resources:targets.values()}),true)
      box.replaceChildren(el("h2",c?"Edit "+c.id:"Register a client"),id.wrap,redirect.wrap,perms.wrap,targets.wrap,save)
      if(c){
        box.append(button("Cancel",()=>edit()))
        redirect.n.focus()
      }
    }
    edit()
    for(const c of data.clients)section(c.id,el("p",c.redirect),el("p",c.limits),button("Edit",()=>edit(c)))
    for(const g of data.grants)section(g.client+" · "+g.subject,el("p",g.limits),el("p",g.used?"Last use "+new Date(g.used).toLocaleString():"Unused"),g.revoked?el("p","Revoked"):button("Revoke",()=>load({op:"revoke",name:g.id})))
    main.append(button("Refresh",()=>load()))
  }
  if(view==="Audit")for(const row of data.audit)main.append(el("p",[new Date(row.time).toLocaleString(),row.actor,data.grants.find(g=>g.id===row.app)?.client,row.operation,row.target,row.reason].filter(Boolean).join(" · ")))
}
main.replaceChildren(statusLine)
load()
