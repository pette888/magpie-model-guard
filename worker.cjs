// Isolate browser automation from Magpie's shared Bun plugin host.
const {detect, listModels} = require("./detector.cjs")
const { createInterface } = require("node:readline")
const control = createInterface({ input: process.stdin })
const controller = new AbortController()
const send = message => process.stdout.write(JSON.stringify(message) + "\n")
control.once("close", () => controller.abort())
async function run(line) {
  const input = JSON.parse(line)
  if (input.action === "list") return listModels()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(330000)])
  return detect({...input, signal, report: progress => send({progress})})
}
control.once("line", line => {
  run(line).then(result => send({result})).catch(() => {
    process.exitCode = 1
  }).finally(() => process.stdin.destroy())
})
