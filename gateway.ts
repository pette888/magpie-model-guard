import {openSync,closeSync,readSync,statSync,readFileSync} from "node:fs"
import {join} from "node:path"
import type {Round} from "./types"
import {validId} from "./catalog"

export async function magpie(...args:string[]) {
  const exe = Bun.which(process.platform==="win32" ? "magpie.com" : "magpie")
  if (!exe) throw new Error("Magpie CLI not found / 请将 magpie 加入 PATH")
  const proc = Bun.spawn([exe,...args], {stdin:"ignore",stdout:"pipe",stderr:"ignore",windowsHide:true})
  const timer = setTimeout(()=>proc.kill(),30000)
  try {
    const [code,output] = await Promise.all([proc.exited,new Response(proc.stdout).text()])
    if (code) throw new Error("Magpie CLI failed / 喜鹊命令失败")
    return output
  } finally { clearTimeout(timer) }
}

type Usage = {
  provider:string, model:string, status:number, served?:string, callerKeyId?:string,
  callerKeyName?:string, in?:number, out?:number, cost?:number, cost_usd?:number
}
export class UsageTail {
  private position = 0
  private inode = 0
  private path:string
  constructor(dir:string) {
    this.path=join(dir,"usage.jsonl")
    try {
      const file=statSync(this.path)
      this.position=file.size
      this.inode=file.ino
    } catch { /* The first request creates the log. */ }
  }
  read():Usage[] {
    const rows:Usage[]=[]
    if (!Bun.file(this.path).size) return rows
    const stat=statSync(this.path)
    if (stat.size<this.position || stat.ino!==this.inode) this.position=0
    this.inode=stat.ino
    if (stat.size===this.position) return rows
    const fd=openSync(this.path,"r")
    try {
      const buf=Buffer.alloc(Math.min(stat.size-this.position,4*1024*1024))
      const n=readSync(fd,buf,0,buf.length,this.position)
      const end=buf.subarray(0,n).lastIndexOf(10)+1
      if (!end && n===4194304) this.position+=n
      this.position+=end
      for (const line of buf.toString("utf8",0,end).split("\n")) {
        if (!line) continue
        try {
          const r=JSON.parse(line)
          if (r?.provider && r.model) rows.push(r)
        } catch { /* Skip malformed records, never log raw input. */ }
      }
    } finally { closeSync(fd) }
    return rows
  }
  active() {
    return [...new Set(this.read().filter(row=>row.status>=200 && row.status<300 &&
      !row.callerKeyName?.startsWith("model-guard-")).map(row=>row.provider+"/"+row.model))]
  }
}

type Detect = (input:{url:string,key:string,target:string,signal:AbortSignal})=>Promise<Round>

export async function probe(dir:string,target:string,detect:Detect):Promise<Round> {
  const start=Date.now()
  const fail=(error:string,requests=0):Round=>({error,requests,ms:Date.now()-start,top:[],served:[],tokens:null,cost:null})
  if (!validId(target)) return fail("Invalid model ID")
  let credential
  let url:string
  try {
    const gateway=JSON.parse(readFileSync(join(dir,"gateway.json"),"utf8"))
    const port=Number(gateway.addr.split(":").pop())
    if (!Number.isInteger(port) || port<1 || port>65535) return fail("Invalid gateway port")
    url="http://127.0.0.1:"+port+"/v1"
    const name="model-guard-"+crypto.randomUUID().slice(0,12)
    credential=JSON.parse(await magpie("gateway-key","issue","--ttl","10m","--name",name,"--models",target,"--json"))
    if (!credential.key || !credential.id || credential.models?.length!==1 || credential.models[0]!==target)
      return fail("Gateway scope mismatch")
  } catch { return fail("Gateway unavailable / 无法连接网关或签发限权密钥") }
  const tail=new UsageTail(dir)
  try {
    const round=await detect({url,key:credential.key,target,signal:AbortSignal.timeout(360000)})
    const records:Usage[]=[]
    for(let i=0;i<10;i++){
      records.push(...tail.read().filter(r=>r.callerKeyId===credential.id || r.callerKeyName===credential.name))
      if (records.length>=round.requests) break
      await Bun.sleep(250)
    }
    const served=records.flatMap(r=>r.served ? [r.served] : [])
    if(served.length) round.served=[...new Set(served)]
    if(records.some(r=>r.provider+"/"+r.model!==target) || (!round.error && records.length<round.requests)){
      round.error="Route unverified / 实际路由未通过核验"
      round.top=[]
    }
    if(records.length && records.every(r=>r.in!=null || r.out!=null))
      round.tokens=records.reduce((n,r)=>n+(r.in??0)+(r.out??0),0)
    if(records.length && records.every(r=>typeof (r.cost_usd??r.cost)==="number"))
      round.cost=records.reduce((n,r)=>n+(r.cost_usd??r.cost??0),0)
    return round
  } catch { return fail("Probe failed / 检测异常",3) }
  finally {
    // Revoke only the ephemeral key created for this round. TTL covers crashes.
    await magpie("gateway-key","remove",credential.id).catch(()=>{})
  }
}
