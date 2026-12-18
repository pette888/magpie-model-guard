// Isolate browser automation from Magpie's shared Bun plugin host.
const {detect, listModels} = require("./detector.cjs")
async function run() {
  let raw = ""
  for await (const chunk of process.stdin) raw += chunk
  const input = JSON.parse(raw)
  if (input.action === "list") return listModels()
  return detect({...input, signal:AbortSignal.timeout(330000)})
}
run().then(result=>process.stdout.write(JSON.stringify(result))).catch(()=>{ process.exitCode=1 })
