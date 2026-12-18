import type { Settings, Target } from "./types"

const brands: [RegExp,string][] = [
  [/gpt|^o[134]\b|codex/i, "OpenAI"], [/claude/i, "Anthropic"],
  [/gemini|gemma/i, "Google"], [/grok/i, "xAI"], [/deepseek/i, "DeepSeek"],
  [/qwen/i, "Qwen"], [/kimi|moonshot/i, "Moonshot"], [/glm/i, "Z.ai"],
  [/minimax/i, "MiniMax"], [/mistral/i,"Mistral"], [/doubao/i,"ByteDance"],
]
const official = new Set(["codex","claude","antigravity","gemini-cli","copilot","chatgpt","openai","anthropic","google","github-copilot"])
const normalize = (s:string) => s.toLowerCase().replace(/[_.\s]/g,"-")
export const validId = (id:string) => /^[a-z0-9][\w.-]*\/[\w][\w./:@+-]*$/i.test(id) &&
  !/^(group|auto|route)\//i.test(id) && id.length <= 300

// Keep version numbers intact. Only accept unambiguous punctuation aliases.
export function catalog(text:string, bank:string[], settings?:Settings) {
  const targets = new Map<string,Target>()
  let name = ""
  for (const line of text.split(/\r?\n/)) {
    const id = line.match(/^\s+(\S+\/\S+)(?:\s|$)/)?.[1]
    if (!id && /^  \S/.test(line)) name = line.trim()
    if (!id || !validId(id)) continue
    const provider = id.split("/")[0]
    const model = id.slice(provider.length+1)
    const alias = settings?.aliases[id]
    const matches = bank.filter(m => normalize(m) === normalize(model))
    const expected = alias ? (bank.includes(alias) ? alias : "") :
      bank.includes(model) ? model : matches.length === 1 ? matches[0] : ""
    const brand = brands.find(([pattern])=>pattern.test(expected || model))?.[1] || "Other"
    targets.set(id, {id, provider, name: name || provider, model, brand, expected, selected:false})
  }
  const list = [...targets.values()]
  if (settings) {
    for (const item of list) item.selected = settings.selected.includes(item.id)
    return list
  }
  const picks = new Map<string,Target>()
  const order = new Intl.Collator("en", {numeric:true})
  for (const item of list) {
    if (!item.expected || official.has(item.provider) || item.brand === "Other") continue
    const key = item.provider+"/"+item.brand
    const current = picks.get(key)
    const rank = (s:string) => /opus|astra|pro\b|ultra|max\b/i.test(s) ? 2 :
      /mini|flash|lite|haiku|nano/i.test(s) ? 0 : 1
    if (!current || rank(item.model)>rank(current.model) ||
        (rank(item.model)===rank(current.model) && order.compare(item.model,current.model)>0)) picks.set(key,item)
  }
  for (const item of picks.values()) item.selected = true
  return list
}

export function validate(value:Settings, targets:Target[], bank:string[], previous:Settings):Settings {
  const invalid = () => { throw new Error("Invalid settings / 配置无效，请刷新模型列表") }
  if (!value || typeof value.enabled !== "boolean" || !Number.isFinite(value.hours) ||
      value.hours < 0.25 || value.hours > 720 || !Number.isFinite(value.threshold) ||
      value.threshold < 0 || value.threshold > 100 || !Number.isSafeInteger(value.limit) ||
      value.limit < 0 || !Array.isArray(value.selected) || !value.aliases || typeof value.aliases !== "object") invalid()
  const ids = new Set([...targets.map(t=>t.id),...previous.selected,...Object.keys(previous.aliases)])
  const aliases:Record<string,string> = {}
  for (const [id,alias] of Object.entries(value.aliases)) {
    if (!ids.has(id) || (alias && !bank.includes(alias) && alias!==previous.aliases[id])) invalid()
    if (alias) aliases[id] = alias
  }
  if (value.selected.some(id=>!ids.has(id))) invalid()
  return {enabled:value.enabled, hours:value.hours, threshold:value.threshold, limit:value.limit,
    selected:[...new Set(value.selected)], aliases}
}
