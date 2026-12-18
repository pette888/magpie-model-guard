import { Database } from "bun:sqlite"
import { mkdirSync,writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { catalog,validate } from "./catalog"
import { accounts,magpie,probe,UsageTail,validateOptions } from "./gateway"
import { Scheduler } from "./scheduler"
import type { RecordRow,Settings,Target,Round,Progress } from "./types"

async function website<T>(input:object, timeout:number, signal?:AbortSignal, report?:(p:Progress)=>void):Promise<T> {
  signal?.throwIfAborted()
  const node=Bun.which("node")
  if (!node) throw new Error("Node.js unavailable")
  const env:Record<string,string>={}
  for(const [key,value] of Object.entries(process.env)){
    if(value && /^(PATH|SYSTEMROOT|TEMP|TMP|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES(\(X86\))?|LANG|DISPLAY|COMSPEC|WINDIR)$/i.test(key)) env[key]=value
  }
  const proc=Bun.spawn([node,join(import.meta.dir,"worker.cjs")],{
    env,windowsHide:true,stdin:"pipe",stdout:"pipe",stderr:"ignore"
  })
  // Closing the pipe also notifies the worker when the plugin host exits.
  let fallback:ReturnType<typeof setTimeout>|undefined
  const stop=()=>{
    if(fallback) return
    fallback=setTimeout(()=>proc.kill(),5000)
    proc.stdin.end()
  }
  const timer=setTimeout(stop,timeout)
  signal?.addEventListener("abort",stop,{once:true})
  try {
    proc.stdin.write(JSON.stringify(input)+"\n")
    await proc.stdin.flush()
    let pending=""
    let result:T|undefined
    const decoder=new TextDecoder()
    for await(const chunk of proc.stdout){
      const lines=(pending+decoder.decode(chunk,{stream:true})).split("\n")
      pending=lines.pop()!
      for(const line of lines){
        const message=JSON.parse(line)
        if(message.progress) report?.(message.progress)
        else result=message.result
      }
    }
    if(await proc.exited || result===undefined) throw new Error("Dubias unavailable")
    return result
  } finally {
    clearTimeout(timer)
    clearTimeout(fallback)
    signal?.removeEventListener("abort",stop)
    if(proc.exitCode===null) proc.kill()
  }
}

function exportRows(dir:string,rows:RecordRow[],format:string){
  if(!rows.length || !["csv","json"].includes(format)) throw new Error("Invalid export")
  const path=join(dir,"guard-"+Date.now()+"."+format)
  let text=JSON.stringify(rows,null,2)
  if(format==="csv"){
    const fields=Object.keys(rows[0]) as (keyof RecordRow)[]
    const escape=(v:unknown)=>{
      const s=typeof v==="object"?JSON.stringify(v):String(v)
      return '"'+(/^[\s=+@-]/.test(s)?"'":"")+s.replaceAll('"','""')+'"'
    }
    text="\uFEFF"+[fields.join(","),...rows.map(r=>fields.map(k=>escape(r[k])).join(","))].join("\r\n")
  }
  writeFileSync(path,text,{flag:"wx",mode:0o600})
  return {path}
}

function serve(port:number){
  const root=join(process.env.XDG_CONFIG_HOME || join(homedir(),".config"),"magpie")
  const dir=join(root,"plugin-data","model-guard")
  mkdirSync(dir,{recursive:true,mode:0o700})
  const db=new Database(join(dir,"guard.sqlite"))
  db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS guard_config (name TEXT PRIMARY KEY,value TEXT NOT NULL)")
  const read=(name:string)=>JSON.parse((db.query("SELECT value FROM guard_config WHERE name=?").get(name) as any)?.value || "null")
  const write=(name:string,value:unknown)=>db.run("INSERT OR REPLACE INTO guard_config VALUES (?,?)",name,JSON.stringify(value))
  const usage=new UsageTail(root)
  const token=crypto.randomUUID()
  const origin="http://127.0.0.1:"+port
  let settings:Settings=read("settings") || {enabled:false,hours:3,threshold:90,limit:0,selected:[],aliases:{}}
  let bank:string[]=read("models") || []
  let targets:Target[]=[]
  let listing=""
  let issue="正在连接 Dubias 官网…"
  let busy=false
  let refreshed=0
  let accountList:Awaited<ReturnType<typeof accounts>>={}
  const scheduler=new Scheduler(db,(id,options,signal,report)=>
    probe(root,id,({url,key,target,headers,signal:stop})=>
      website<Round>({url,key,target,headers},355000,stop,report),
      options,signal),"Dubias Web","live")
  function sync(){
    targets=catalog(listing,bank,settings)
    scheduler.sync(targets,settings)
  }
  async function refresh(){
    if(busy) return
    busy=true
    try {
      const [result,available]=await Promise.all([magpie("models"),accounts()])
      accountList=available
      if (!catalog(result,[]).length) throw new Error("Empty catalog")
      listing=result
      if(Date.now()-refreshed>=6*3600000){
        try{
          const models=await website<string[]>({action:"list"},65000)
          if (!Array.isArray(models) || !models.length || !models.every(x=>typeof x==="string" && x.length<=256))
            throw new Error("Invalid model list")
          bank=[...new Set(models)]
          write("models",bank)
          refreshed=Date.now()
        }catch{
          issue="无法刷新官网模型列表，请检查网络、Node.js 和 Edge / Dubias catalog unavailable"
        }
      }
      if (!read("settings") && bank.length){
        settings.selected=catalog(listing,bank).filter(t=>t.selected).map(t=>t.id)
        write("settings",settings)
      }
      if(bank.length) sync()
      else targets=catalog(listing,[],settings)
      if(refreshed && Date.now()-refreshed<6*3600000) issue=""
    }catch{issue="无法读取喜鹊模型列表 / Check Magpie CLI and PATH"}
    finally{busy=false}
  }
  async function api(request:Request){
    const body=await request.json()
    switch(body.action){
      case "state":return {settings,targets,bank,accounts:accountList,...scheduler.state(),error:issue}
      case "check":
        if(!targets.some(t=>t.id===body.target && t.expected)) throw new Error("Unsupported target")
        scheduler.check(body.target,validateOptions(body.target,body.options??{}))
        return {}
      case "cancel":
        scheduler.cancel(body.target)
        return {}
      case "save":{
        if(!listing || !bank.length) throw new Error("请等模型列表加载完成")
        const updated=validate(body.settings,targets,bank,settings)
        db.transaction(()=>{
          write("settings",updated)
          scheduler.sync(catalog(listing,bank,updated),updated)
        }).immediate()
        settings=updated
        targets=catalog(listing,bank,settings)
        return {}
      }
      case "export":{
        const ids=new Set(body.ids)
        return exportRows(dir,scheduler.state().rows.filter(r=>ids.has(r.id)),body.format)
      }
      default:throw new Error("Unknown action")
    }
  }
  const assets=join(import.meta.dir,"page")
  const listen=()=>Bun.serve({
    port,hostname:"127.0.0.1",maxRequestBodySize:2**20,
    async fetch(req){
      const url=new URL(req.url)
      const source=req.headers.get("origin")
      const uiOrigin=url.searchParams.get("uiOrigin")
      if(req.headers.get("host")!==url.host || url.origin!==origin ||
        (source && source!==origin && source!=="null")) return new Response(null,{status:403})
      if(uiOrigin!==null && (!/^https?:\/\/[a-z0-9.\[\]:-]+$/i.test(uiOrigin) ||
        !URL.canParse(uiOrigin) || new URL(uiOrigin).origin!==uiOrigin)) return new Response(null,{status:400})
      const pageOrigin=uiOrigin || origin
      const headers=new Headers({"cache-control":"no-store","referrer-policy":"no-referrer",
        "content-security-policy":"default-src 'self' "+pageOrigin+"; style-src 'self' "+pageOrigin+" 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        "x-content-type-options":"nosniff"})
      if(source==="null"){
        headers.set("Access-Control-Allow-Origin","null")
        headers.set("Access-Control-Allow-Headers","Content-Type, X-Guard")
        headers.set("Access-Control-Allow-Methods","GET, POST, OPTIONS")
      }
      if(req.method==="OPTIONS") return new Response(null,{headers,status:204})
      if(url.pathname==="/" && req.method==="GET"){
        if(source==="null" || req.headers.get("sec-fetch-mode")==="cors") return new Response(null,{status:403})
        headers.set("content-type","text/html;charset=utf-8")
        const html=await Bun.file(join(assets,"index.html")).text()
        return new Response(html.replace("__TOKEN__",token),{headers})
      }
      if(["/app.js","/style.css"].includes(url.pathname)) return new Response(Bun.file(join(assets,url.pathname.slice(1))),{headers})
      if(url.pathname!=="/api" || req.method!=="POST" || req.headers.get("x-guard")!==token)
        return Response.json({error:"Session expired"},{status:403,headers})
      try {return Response.json(await api(req),{headers})}
      catch(e){return Response.json({error:e instanceof Error ? e.message : "Invalid request"},{headers,status:400})}
    }
  })
  let server
  try { server=listen() }
  catch(error){ db.close(); throw error }
  void refresh()
  const update=setInterval(refresh,120000)
  const tick=setInterval(()=>{
    try{if(targets.length && bank.length) scheduler.tick(usage.active())}
    catch{issue="用量日志或调度异常 / Scheduler unavailable"}
  },10000)
  return {server,update,tick}
}

let instance:ReturnType<typeof serve>|undefined
let starting:Promise<ReturnType<typeof serve>>|undefined

// Let Magpie's page warm-up wait for the previous host to release the port.
async function startService(port:number){
  const deadline=Date.now()+5000
  let delay=100
  for(;;){
    try { return serve(port) }
    catch(error){
      if((error as NodeJS.ErrnoException).code!=="EADDRINUSE") throw error
      if(Date.now()>=deadline)
        throw new Error("Model Guard: 127.0.0.1:"+port+" is busy. 请在喜鹊插件选项中更换端口。")
      await Bun.sleep(Math.min(delay,Math.max(0,deadline-Date.now())))
      delay=Math.min(750,delay*2)
    }
  }
}

export default async function ModelGuard(_input:unknown,options?:{port?:number}){
  const port=Number(options?.port??43876)
  if(!Number.isInteger(port) || port<=1023 || port>65535) throw new Error("Invalid Model Guard port")
  if(!instance) {
    starting??=startService(port)
    try { instance=await starting }
    finally { starting=undefined }
  }
  return {}
}
