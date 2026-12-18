export type CheckOptions = {
  account?: string
  headers?: Record<string, string>
}
export type Progress = {stage:string, samples:number}
export type Target = {
  id: string
  provider: string
  name: string
  model: string
  brand: string
  expected: string
  selected: boolean
}
export type Settings = {
  enabled: boolean
  hours: number
  threshold: number
  limit: number
  selected: string[]
  aliases: Record<string,string>
}
export type Round = {
  route?: string
  account?: string
  cancelled?: boolean
  version?: string
  bank?: string
  top: {model:string, confidence:number|null}[]
  served: string[]
  error?: string
  tokens: number|null
  cost: number|null
  requests: number
  ms: number
}
export type RecordRow = {
  id: number
  time: number
  target: string
  expected: string
  trigger: 'manual'|'usage'|'timer'
  status: 'ok'|'suspect'|'alert'|'uncertain'|'error'
  rounds: Round[]
  version: string
  bank: string
}
