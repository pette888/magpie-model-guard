import {afterEach, beforeEach, expect, spyOn, test} from "bun:test"
import {appendFileSync, mkdtempSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {accounts, gatewayUrl, magpie, probe, validateOptions} from "./gateway"
import type {CheckOptions, Round} from "./types"

const target = "codex/example"
const user = "sample+one@example.invalid"
const scope = "codex/"+user
let dir:string
let calls:string[][]
let listing:string
let issued:Record<string,unknown>
let restore:()=>void

beforeEach(()=>{
  const saved = {MAGPIE_ADDR:process.env.MAGPIE_ADDR, MAGPIE_EXE:process.env.MAGPIE_EXE}
  delete process.env.MAGPIE_ADDR
  delete process.env.MAGPIE_EXE
  dir = mkdtempSync(join(tmpdir(),"model-guard-test-"))
  writeFileSync(join(dir,"gateway.json"),JSON.stringify({addr:"127.0.0.1:1234"}))
  calls = []
  listing = JSON.stringify([{agent:"codex",user,on:true}])
  issued = {id:"fixture",key:"temporary",models:[target],accounts:[scope]}
  const which = spyOn(Bun,"which").mockReturnValue("mock-cli-only")
  const spawn = spyOn(Bun,"spawn").mockImplementation((command:string[])=>{
    const args = command.slice(1)
    calls.push(args)
    const output = args[0]==="accounts" ? listing : JSON.stringify(issued)
    return {exited:Promise.resolve(0),stdout:new Blob([output]).stream()} as Bun.Subprocess
  })
  restore = ()=>{
    for(const [key,value] of Object.entries(saved)){
      if(value===undefined) delete process.env[key]
      else process.env[key]=value
    }
    spawn.mockRestore()
    which.mockRestore()
  }
})

afterEach(()=>{
  restore()
  rmSync(dir,{recursive:true,force:true})
})

test("portable host CLI takes precedence over PATH",async()=>{
  process.env.MAGPIE_EXE="portable dir/magpie.exe"
  await magpie("models")
  expect(Bun.which).not.toHaveBeenCalled()
  expect((Bun.spawn as any).mock.calls[0][0]).toEqual(["portable dir/magpie.exe","models"])
  delete process.env.MAGPIE_EXE
  await magpie("models")
  expect(Bun.which).toHaveBeenCalledWith("magpie")
})

test("host address overrides the selected config directory and maps bind addresses to loopback",()=>{
  expect(gatewayUrl(dir)).toBe("http://127.0.0.1:1234/v1")
  process.env.MAGPIE_ADDR="0.0.0.0:4321"
  expect(gatewayUrl(dir)).toBe("http://127.0.0.1:4321/v1")
  process.env.MAGPIE_ADDR="http://[::1]:4321/"
  expect(gatewayUrl(join(dir,"missing"))).toBe("http://[::1]:4321/v1")
})

test("invalid addresses fail before issuing a gateway credential",async()=>{
  for(const addr of ["remote.example:80","127.0.0.1:0","[::1]:65536","http://user@localhost:80","localhost:80/path","localhost:80?token"]){
    process.env.MAGPIE_ADDR=addr
    expect(()=>gatewayUrl(dir)).toThrow()
  }
  writeFileSync(join(dir,"gateway.json"),JSON.stringify({addr:"remote.example:4321"}))
  delete process.env.MAGPIE_ADDR
  expect((await probe(dir,target,async()=>{throw new Error()})).error).toBeTruthy()
  expect(calls).toHaveLength(0)
})

function sample():Round {
  return {top:[{model:"example",confidence:95}],served:[],requests:1,tokens:null,cost:null,ms:1}
}

function usage(extra:Record<string,unknown>={}) {
  const row = {provider:"codex",model:"example",status:200,callerKeyId:"fixture",
    providerAccount:user,served:"upstream",in:10,out:5,cost_usd:0.01,...extra}
  appendFileSync(join(dir,"usage.jsonl"),JSON.stringify(row)+"\n")
}

test("only opaque IDs work, scoped to the current provider and CLI listing",async ()=>{
  listing = JSON.stringify([
    {agent:"codex",user,active:false,on:true},{agent:"codex",user},
    {agent:"other",user},{agent:"other",user:"disabled",on:false},
    {agent:"codex",user:"!excluded"},{agent:"codex",user:"one,two"},
    {agent:"codex",user:"group/other"},{agent:"group",user},null
  ])
  const result = await accounts()
  expect(calls[0]).toEqual(["accounts","--json"])
  expect(Object.keys(result)).toEqual(["codex","other"])
  expect(result.codex).toHaveLength(1)
  expect(result.other).toHaveLength(1)
  expect(JSON.stringify(result)).not.toContain("sample")
  expect(JSON.stringify(result)).not.toContain("example.invalid")
  expect(await accounts()).toEqual(result)
  const account = result.codex[0].id
  expect(validateOptions(target,{account})).toEqual({account})
  expect(()=>validateOptions("other/example",{account})).toThrow()
  expect(()=>validateOptions(target,{account:scope})).toThrow()
  listing = "malformed "+user
  expect(Object.keys(await accounts())).toHaveLength(0)
  expect(()=>validateOptions(target,{account})).toThrow()
})

test("normalize exactly the nine approved headers and reject unsafe inputs",()=>{
  const headers = {
    "User-Agent":" test ", "Accept-Language":"zh-CN", "X-Client-Name":"app",
    "X-Client-Version":"1", "X-App-Name":"app", Originator:"test",
    "Anthropic-Beta":"sample", "X-Stainless-Lang":"js", "X-Stainless-OS":"Windows"
  }
  const clean = validateOptions(target,{headers})
  expect(clean.headers).toEqual(Object.fromEntries(Object.entries(headers).map(
    ([key,value])=>[key.toLowerCase(),value.trim()])))
  for (const key of ["authorization","Cookie","Host","Content-Type","x-api-key","X-Forwarded-For",
      "X-Magpie-Account","OpenAI-Beta","http-referer","x-title","__proto__","X-Client-Name "]){
    expect(()=>validateOptions(target,{headers:{[key]:"a"}})).toThrow()
  }
  for (const value of ["a\r\nb","a\0b"," ","x".repeat(257),42,null,[]]) {
    expect(()=>validateOptions(target,{headers:{"user-agent":value}} as CheckOptions)).toThrow()
  }
  for (const options of [null,[],{headers:[]},{headers:null},{unknown:true},
    {headers:{"USER-AGENT":"a","user-agent":"b"}}]){
    expect(()=>validateOptions(target,options as CheckOptions)).toThrow()
  }
  expect(()=>validateOptions("group/example",{})).toThrow()
})

test("pin a single account, pass sanitized headers, verify usage and preserve website ranking",async ()=>{
  const [account] = (await accounts()).codex
  let headers
  const result = await probe(dir,target,async input=>{
    headers = input.headers
    const name = calls[1][calls[1].indexOf("--name")+1]
    usage({callerKeyId:"different",callerKeyName:name,provider:"other"})
    usage()
    usage({callerKeyId:undefined,callerKeyName:name})
    return {...sample(),requests:2}
  },{account:account.id,headers:{"X-App-Name":" test "}})
  expect(headers).toEqual({"x-app-name":"test"})
  expect(calls[1]).toEqual(["gateway-key","issue","--ttl","10m","--name",expect.any(String),
    "--models",target,"--accounts",scope,"--json"])
  expect(calls[2]).toEqual(["gateway-key","remove","fixture"])
  expect(result.error).toBeUndefined()
  expect(result.top).toEqual(sample().top)
  expect(result.route).toBe(target)
  expect(result.account).toBe(account.label)
  expect(result.tokens).toBe(30)
  expect(result.cost).toBe(0.02)
  expect(result.served).toEqual(["upstream"])
  expect(JSON.stringify(result)).not.toContain(user)
})

test("automatic routing keeps model scope and masks provider key IDs",async ()=>{
  const round = await probe(dir,target,async ()=>{
    usage({providerAccount:undefined,providerKeyId:"internal-id"})
    return sample()
  })
  expect(calls[0]).not.toContain("--accounts")
  expect(round.route).toBe(target)
  expect(round.account).toBeTruthy()
  expect(JSON.stringify(round)).not.toContain("internal-id")
  expect(round.top).toEqual(sample().top)
})

test("resetting the account selector keeps custom headers and removes the account restriction",async ()=>{
  const options = validateOptions(target,{account:"",headers:{"Accept-Language":"zh-CN"}})
  expect(options).toEqual({headers:{"accept-language":"zh-CN"}})
  const result = await probe(dir,target,async ()=>{
    usage({served:user})
    return sample()
  },options)
  expect(calls[0]).not.toContain("--accounts")
  expect(result.served).toEqual([])
  expect(result.top).toEqual(sample().top)
})

test("reject invalid options before issue and revoke incorrectly scoped keys before sampling",async ()=>{
  const account = (await accounts()).codex[0].id
  let detected = false
  const detect = async ()=>{
    detected = true
    return sample()
  }
  expect((await probe(dir,target,detect,{account:user})).error).toBeTruthy()
  expect((await probe(dir,target,detect,{headers:{Host:"bad"}})).error).toBeTruthy()
  expect(calls).toHaveLength(1)
  for (const scopes of [undefined,[],["codex/other"],[scope,"codex/other"]]) {
    issued.accounts = scopes
    const result = await probe(dir,target,detect,{account})
    expect(result.error).toContain("scope")
    expect(calls.at(-1)).toEqual(["gateway-key","remove","fixture"])
  }
  expect(detected).toBeFalse()
})

test("failed requests and mismatched or missing account or route invalidate the score",async ()=>{
  const account = (await accounts()).codex[0].id
  for (const row of [{providerAccount:"another"},{providerAccount:undefined},
    {provider:"other"},{model:"other"},{status:403}]) {
    const result = await probe(dir,target,async ()=>{
      usage()
      usage(row)
      return {...sample(),requests:2}
    },{account})
    expect(result.error).toContain("unverified")
    expect(result.top).toEqual([])
    expect(result.route).toBeUndefined()
    expect(result.account).toBeUndefined()
  }
})

test("a cancelled check during issue revokes the key without starting detection",async ()=>{
  const controller = new AbortController()
  let detected = false
  const pending = probe(dir,target,async ()=>{
    detected = true
    return sample()
  },{},controller.signal)
  controller.abort()
  expect((await pending).cancelled).toBeTrue()
  expect(detected).toBeFalse()
  expect(calls.at(-1)).toEqual(["gateway-key","remove","fixture"])
})

test("abort before issue or during detection and clean up the temporary key",async ()=>{
  const controller = new AbortController()
  const early = await probe(dir,target,async ()=>sample(),{},AbortSignal.abort())
  expect(early.cancelled).toBeTrue()
  expect(calls).toHaveLength(0)
  let stopped = false
  const result = await probe(dir,target,async ({signal})=>{
    controller.abort()
    stopped = signal.aborted
    signal.throwIfAborted()
    return sample()
  },{},controller.signal)
  expect(stopped).toBeTrue()
  expect(result.cancelled).toBeTrue()
  expect(result.top).toEqual([])
  expect(calls.at(-1)).toEqual(["gateway-key","remove","fixture"])
})
