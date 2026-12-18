import {expect,test} from "bun:test"
import {catalog,validate,validId} from "./catalog"

const text = [
  "  Routing groups","  group/opus    Opus","  auto/gpt-6.3-astra",
  "  Third party","  vendor/claude-opus-5-5    Opus","  vendor/claude-haiku-5-5",
  "  vendor/gpt-6.3-astra     Astra","  vendor/gpt-6.2-sol","  vendor/renamed",
  "  ChatGPT","  codex/gpt-6.3-astra","  http://127.0.0.1:3425/v1",
].join("\n")
const bank=["claude-opus-5.5","gpt-6.3-astra","gpt-6.2-sol"]

test("parse actual CLI indentation and keep explicit providers",()=>{
  const list=catalog(text,bank)
  expect(list).toHaveLength(6)
  expect(list.filter(t=>t.selected).map(t=>t.model)).toEqual(["claude-opus-5-5","gpt-6.3-astra"])
  expect(list[0].name).toBe("Third party")
  expect(list[0].expected).toBe("claude-opus-5.5")
  expect(list[1].expected).toBe("")
  expect(validId("group/substitution")).toBeFalse()
})
test("only known models can be selected and aliases survive refresh",()=>{
  const settings={enabled:true,hours:3,threshold:90,limit:0,selected:["vendor/renamed"],aliases:{"vendor/renamed":"gpt-6.2-sol"}}
  const targets=catalog(text,bank,settings)
  expect(targets.filter(t=>t.selected).map(t=>t.expected)).toEqual(["gpt-6.2-sol"])
  expect(()=>validate({...settings,selected:["group/wrong"]},targets,bank,settings)).toThrow()
  expect(()=>validate({...settings,hours:0},targets,bank,settings)).toThrow()
  expect(()=>validate({...settings,aliases:{"vendor/renamed":"fake"}},targets,bank,settings)).toThrow()
})
