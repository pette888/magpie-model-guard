import {createHmac, randomBytes} from "node:crypto"
import {openSync,closeSync,readSync,statSync,readFileSync} from "node:fs"
import {join} from "node:path"
import type {CheckOptions, Round} from "./types"
import {validId} from "./catalog"

export async function magpie(...args:string[]) {
  const exe = process.env.MAGPIE_EXE?.trim() || Bun.which("magpie") ||
    (process.platform==="win32" && Bun.which("magpie.com"))
  if (!exe) throw new Error("Magpie CLI not found / 请将 magpie 加入 PATH")
  const proc = Bun.spawn([exe,...args], {stdin:"ignore",stdout:"pipe",stderr:"ignore",windowsHide:true})
  const timer = setTimeout(()=>proc.kill(),30000)
  try {
    const [code,output] = await Promise.all([proc.exited,new Response(proc.stdout).text()])
    if (code) throw new Error("Magpie CLI failed / 喜鹊命令失败")
    return output
  } finally { clearTimeout(timer) }
}

export function gatewayUrl(dir:string):string {
  const address = process.env.MAGPIE_ADDR?.trim() ||
    JSON.parse(readFileSync(join(dir,"gateway.json"),"utf8")).addr
  // A wildcard describes the bind interface. Never forward a key to that host.
  const match = typeof address==="string" &&
    /^(?:(https?):\/\/)?(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0|\[::\]):(\d{1,5})(?:\/v1)?\/?$/i.exec(address.trim())
  if (!match || Number(match[3])<1 || Number(match[3])>65535) throw new Error("Invalid local gateway")
  const host = match[2].toLowerCase()
  const loopback = host==="[::]" || host==="[::1]" ? "[::1]" : "127.0.0.1"
  return (match[1] || "http")+"://"+loopback+":"+Number(match[3])+"/v1"
}

type AccountList = Record<string,{id:string,label:string}[]>
type Account = {provider:string, user:string}
const salt = randomBytes(32)
let accountIndex = new Map<string,Account>()

// Stable across refreshes in this process, independent of CLI ordering.
function accountId(provider:string, user:string) {
  return createHmac("sha256",salt).update(provider+"/"+user).digest("hex").slice(0,32)
}

function accountLabel(id:string) {
  return "账号 #"+id.slice(0,8)
}

export async function accounts():Promise<AccountList> {
  const result:AccountList = Object.create(null)
  const next = new Map<string,Account>()
  let rows:unknown
  try {
    rows = JSON.parse(await magpie("accounts","--json"))
  } catch {
    // Never propagate CLI output or JSON parse errors to the page.
    rows = []
  }
  if (Array.isArray(rows)) {
    for (const row of rows) {
      const provider = row?.agent
      const user = row?.user
      if (row?.on === false || typeof provider !== "string" || !validId(provider+"/model") ||
          provider.includes("/") || typeof user !== "string" || !/^[\p{L}\p{N}_.+%-][\p{L}\p{N}_.+%@-]{0,253}$/u.test(user)) continue
      const id = accountId(provider,user)
      if (next.has(id)) continue
      next.set(id,{provider,user})
      const list = result[provider] ??= []
      list.push({id,label:accountLabel(id)})
    }
  }
  accountIndex = next
  return result
}

const allowedHeaders = new Set([
  "user-agent", "accept-language", "x-client-name", "x-client-version", "x-app-name",
  "originator", "anthropic-beta", "x-stainless-lang", "x-stainless-os",
])

function isRecord(value:unknown):value is Record<string,unknown> {
  if (!value || typeof value !== "object") return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

export function validateOptions(target:string, options:CheckOptions):CheckOptions {
  if (typeof target !== "string" || !validId(target) || !isRecord(options) ||
      Object.keys(options).some(key=>key!=="account" && key!=="headers")) {
    throw new Error("Invalid check options / 检测参数无效")
  }
  const clean:CheckOptions = {}
  // The account selector sends an empty value when reset to automatic routing.
  if (options.account !== undefined && options.account !== "") {
    if (typeof options.account !== "string" || accountIndex.get(options.account)?.provider !== target.split("/")[0]) {
      throw new Error("Invalid account / 账号无效，请刷新账号列表")
    }
    clean.account = options.account
  }
  if (options.headers !== undefined) {
    if (!isRecord(options.headers)) throw new Error("Invalid headers / 请求头格式无效")
    const headers:Record<string,string> = {}
    for (const [name,value] of Object.entries(options.headers)) {
      const key = name.toLowerCase()
      if (!allowedHeaders.has(key) || Object.hasOwn(headers,key) || typeof value !== "string" ||
          !/^[\x20-\x7e]{1,256}$/.test(value) || !value.trim()) {
        throw new Error("Invalid header / 请求头不在白名单内或值无效")
      }
      headers[key] = value.trim()
    }
    clean.headers = headers
  }
  return clean
}

type Usage = {
  provider:string, model:string, status:number, served?:string, callerKeyId?:string,
  providerAccount?:string, providerKeyId?:string,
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

type Detect = (input:{
  url:string, key:string, target:string, headers:Record<string,string>, signal:AbortSignal
})=>Promise<Round>

function verifyUsage(round:Round, records:Usage[], target:string, key:string, account?:Account) {
  const served = records.flatMap(row=>row.served ? [row.served] : [])
  const privateValues = [key,...records.flatMap(row=>[row.providerAccount,row.providerKeyId])]
  if (account) privateValues.push(account.user)
  round.served = [...new Set(served.length ? served : round.served)].filter(model=>
    typeof model==="string" && !privateValues.some(value=>value && model.includes(value)))
  if (records.length && records.every(row=>row.in!=null || row.out!=null))
    round.tokens = records.reduce((n,row)=>n+(row.in??0)+(row.out??0),0)
  if (records.length && records.every(row=>typeof (row.cost_usd??row.cost)==="number"))
    round.cost = records.reduce((n,row)=>n+(row.cost_usd??row.cost??0),0)

  // Only the local usage log can attest to the route and account.
  delete round.route
  delete round.account
  const successes = records.filter(row=>row.status>=200 && row.status<300)
  const complete = round.requests>0 && successes.length>=round.requests
  const matches = records.every(row=>row.provider+"/"+row.model===target &&
    (!account || row.providerAccount===account.user))
  if (!complete || !matches) {
    round.error ??= "Route unverified / 实际路由未通过核验"
    round.top = []
    return
  }
  round.route = target
  const labels = new Set<string>()
  for (const row of records) {
    const user = row.providerAccount || row.providerKeyId
    if (user) labels.add(accountLabel(accountId(row.provider,user)))
  }
  if (labels.size) round.account = [...labels].join(", ")
}

export async function probe(dir:string, target:string, detect:Detect,
    options:CheckOptions={}, signal?:AbortSignal):Promise<Round> {
  const start = Date.now()
  const fail = (error:string,requests=0):Round=>({
    error,requests,ms:Date.now()-start,top:[],served:[],tokens:null,cost:null
  })
  const cancelled = (requests=0):Round=>({
    ...fail("Detection cancelled / 检测已取消",requests),cancelled:true
  })
  if (signal?.aborted) return cancelled()
  if (typeof target!=="string" || !validId(target)) return fail("Invalid model ID")
  let clean:CheckOptions
  try {
    clean = validateOptions(target,options)
  } catch {
    return fail("Invalid check options / 检测参数无效")
  }
  const account = clean.account ? accountIndex.get(clean.account) : undefined
  const scope = account && account.provider+"/"+account.user
  const name = "model-guard-"+crypto.randomUUID().slice(0,12)
  let credentialId:string|undefined
  let sampling = false
  try {
    const url = gatewayUrl(dir)
    const args = ["gateway-key","issue","--ttl","10m","--name",name,"--models",target]
    if (scope) args.push("--accounts",scope)
    const credential = JSON.parse(await magpie(...args,"--json"))
    if (typeof credential?.id!=="string" || !credential.id) return fail("Gateway scope mismatch")
    credentialId = credential.id
    if (signal?.aborted) return cancelled()
    if (typeof credential.key!=="string" || !credential.key ||
        !Array.isArray(credential.models) || credential.models.length!==1 || credential.models[0]!==target ||
        (scope && (!Array.isArray(credential.accounts) || credential.accounts.length!==1 ||
          credential.accounts[0]!==scope))) return fail("Gateway scope mismatch")

    const tail = new UsageTail(dir)
    const timeout = AbortSignal.timeout(360000)
    const stop = signal ? AbortSignal.any([signal,timeout]) : timeout
    sampling = true
    const round = await detect({url,key:credential.key,target,headers:clean.headers??{},signal:stop})
    const records:Usage[] = []
    for (let i=0;i<10;i++) {
      records.push(...tail.read().filter(row=>row.callerKeyId
        ? row.callerKeyId===credentialId : row.callerKeyName===name))
      if (stop.aborted || round.cancelled || records.length>=round.requests) break
      await Bun.sleep(250)
    }
    verifyUsage(round,records,target,credential.key,account)
    if (signal?.aborted || round.cancelled) {
      round.cancelled = true
      round.error = "Detection cancelled / 检测已取消"
      round.top = []
    }
    return round
  } catch {
    if (signal?.aborted) return cancelled(sampling ? 3 : 0)
    if (sampling) return fail("Probe failed / 检测异常",3)
    return fail("Gateway unavailable / 无法连接网关或签发限权密钥")
  } finally {
    // Revoke even if scope validation failed or cancellation arrived during issue.
    if (credentialId) await magpie("gateway-key","remove",credentialId).catch(()=>{})
  }
}
