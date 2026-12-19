const { chromium } = require("playwright-core")

const site = "https://lm.ikale.io"
const virtualBase = "https://gateway.invalid/v1"
const cors = {
  "access-control-allow-origin": site,
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
}

async function directory(signal) {
  const response = await fetch(site + "/data/bundle.json", { signal, redirect: "error" })
  if (!response.ok) throw new Error("Dubias model directory unavailable")
  const { models } = await response.json()
  if (!Array.isArray(models) || !models.length || models.some(m => typeof m?.id !== "string" || !m.id)) {
    throw new Error("Invalid Dubias model directory")
  }
  return models
}

async function listModels() {
  const models = await directory(AbortSignal.timeout(20000))
  return models.map(model => model.id)
}

function endpoint(url) {
  const base = new URL(url)
  if (!["http:", "https:"].includes(base.protocol) ||
      !["127.0.0.1", "[::1]", "localhost"].includes(base.hostname) ||
      base.username || base.password || base.search || base.hash || !/^\/v1\/?$/.test(base.pathname)) {
    throw new Error("Invalid local gateway")
  }
  return new URL("/v1/responses", base)
}

async function configure(page) {
  const button = name => page.getByRole("button", { name, exact: true })
  await page.goto(site + "/#/?mode=api", { waitUntil: "domcontentloaded", timeout: 45000 })
  await page.locator("#api-key").waitFor()
  // Dubias added a three-question acknowledgement flow after the original
  // single "I understand" button. Answer only the site's fixed acknowledgement
  // choices, then continue. Detection and ranking still happen entirely on the
  // Dubias page below this point.
  const acknowledgement = page.locator('input[name="disclaimer-identity"]')
  if (await acknowledgement.count()) {
    await page.locator('input[name="disclaimer-identity"][value="1"]').check()
    await page.locator('input[name="disclaimer-evidence"][value="0"]').check()
    await page.locator('input[name="disclaimer-responsibility"][value="1"]').check()
    const continueButton = page.getByRole("button", { name: /I understand|我已理解.*继续/i }).first()
    await continueButton.waitFor({ state: "visible" })
    await continueButton.click()
  } else {
    const consent = page.getByRole("button", { name: /I understand|我已理解.*继续/i }).first()
    if (await consent.isVisible().catch(() => false)) await consent.click()
  }
  await button("Responses").click()
  await button("Direct").click()
  for (const [id, enabled] of Object.entries({
    stream: false, parallel: false, relaxed: true, auto: true, tokenizer: false, image: false,
  })) {
    const toggle = page.locator('[role="switch"][aria-labelledby="api-' + id + '-label"]')
    if (await toggle.getAttribute("aria-checked") !== String(enabled)) await toggle.click()
  }
  await page.locator("#api-base-url").fill(virtualBase)
  await page.locator("#api-model").fill("model-guard/probe")
  await page.locator("#api-key").fill("placeholder")
}

// A fresh context starts downloading before the form is ready. Match the
// page's own manifest and wait for the last byte of each required part.
function watchDownloads(page) {
  const finished = new Map()
  page.on("requestfinished", request => {
    if (request.url().startsWith(site + "/data/")) finished.set(request.url(), request)
  })
  return async path => {
    const url = site + "/data/" + path
    const request = finished.get(url) ?? await page.waitForEvent("requestfinished", {
      predicate: req => req.url() === url, timeout: 210000,
    })
    const response = await request.response()
    if (!response?.ok()) throw new Error("Dubias download failed")
    return response
  }
}

async function waitForDetector(page, download, round) {
  const text = await page.locator("body").innerText()
  const build = text.match(/BUILD\s+([a-f0-9]{7,64})(?:\s*\([^)]{1,40}\))?/i)
  if (!build) throw new Error("Missing Dubias build")
  round.version = build[0]
  const manifest = await (await download("manifest.json")).json()
  const parts = ["unified_bank.json", "shared_detector.bin"].map(name => manifest[name].parts)
  if (parts.some(files => !Array.isArray(files) || !files.length)) throw new Error("Missing Dubias data")
  round.bank = parts.map(files => files[0].split(".").at(-3)).join("/")
  await Promise.all(parts.flat().map(name => download("chunks/" + name)))
  await page.locator('[role="progressbar"][aria-label="Detector"]:not([aria-valuenow="100"])')
    .first().waitFor({ state: "hidden" })
}

async function readRanking(page, models) {
  const rows = page.locator('ol[aria-label="Result"] li.fp-result-row')
  await rows.nth(2).or(page.getByText(/No ranking was produced/i).first()).first()
    .waitFor({ state: "attached", timeout: 240000 })
  if(await rows.count() < 3) throw new Error("No ranking")
  const candidates = await rows.evaluateAll(items => items.slice(0, 3).map(item => ({
    name: item.querySelector(".fp-result-name")?.textContent.trim(),
    percent: item.querySelector(".fp-result-percent")?.textContent.trim(),
  })))
  return candidates.map(({ name, percent }) => {
    const model = models.find(m => m.id === name || m.display_name === name)
    if (!model) throw new Error("Unknown Dubias candidate")
    const match = /^(\d+(?:\.\d+)?)%$/.exec(percent)
    const confidence = match && Number(match[1]) <= 100 ? Number(match[1]) : null
    return { model: model.id, confidence }
  })
}

// Only the challenge text crosses from the page to the local gateway.
// Rebuild both messages so headers, error bodies and credentials stay in Node.
async function forward(prompt, { address, key, target, signal, headers }, round) {
  const response = await fetch(address, {
    method: "POST", signal, redirect: "error",
    headers: { ...headers, "content-type": "application/json", authorization: "Bearer " + key },
    body: JSON.stringify({
      model: target, instructions: "", store: false, stream: true,
      input: [{ type: "message", role: "user", content: [{type:"input_text",text:prompt}] }],
    }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    round.error = "Gateway HTTP " + response.status
    throw new Error("Gateway failed")
  }
  let data
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    for (const line of (await response.text()).split(/\r?\n/)) {
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue
      const event = JSON.parse(line.slice(5))
      if (event.type === "response.completed") data = event.response
    }
  } else data = await response.json()
  if (data.status !== "completed" || data.error) throw new Error("Incomplete response")
  const text = data.output.filter(item => item.type === "message")
    .flatMap(item => item.content).filter(part => part.type === "output_text")
    .map(part => part.text).join("")
  if (!text || text.includes(key)) throw new Error("Invalid response")
  if (typeof data.model === "string" && data.model && !data.model.includes(key) &&
      !round.served.includes(data.model)) round.served.push(data.model)
  return {
    object: "response", status: "completed",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
  }
}

async function connect(page, gateway, round) {
  await page.route("**/*", async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === site && req.method() === "GET" && !url.pathname.startsWith("/api/")) {
      return route.continue()
    }
    if (req.url() !== virtualBase + "/responses" || req.frame() !== page.mainFrame()) {
      return route.abort()
    }
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors })
    if (req.method() !== "POST" || !gateway.ready || gateway.signal.aborted || round.requests >= 3) {
      return route.abort()
    }

    try {
      const body = req.postDataJSON()
      const message = body.input?.[0]
      if (body.model !== "model-guard/probe" || body.stream !== false || body.input?.length !== 1 ||
          message?.role !== "user" || typeof message.content !== "string" || !message.content.trim()) {
        throw new Error("Invalid challenge")
      }
      round.requests++
      const json = await forward(message.content, gateway, round)
      gateway.report({ stage: round.requests === 3 ? "scoring" : "sampling", samples: round.requests })
      await route.fulfill({ headers: cors, json })
    } catch {
      round.error ??= "Dubias sampling failed"
      await route.fulfill({ status: 502, headers: cors, json: { error: { message: "Sample failed" } } })
        .catch(() => {})
      await page.close().catch(() => {})
    }
  })
}

async function detect({ url, key, target, signal, headers, report = () => {} }) {
  const start = Date.now()
  const round = { top: [], served: [], tokens: null, cost: null, requests: 0, ms: 0 }
  const controller = new AbortController()
  const stop = AbortSignal.any([signal, controller.signal])
  let browser
  let failure = "Invalid local gateway or target"
  const close = () => browser?.close().catch(() => {})
  try {
    stop.throwIfAborted()
    const address = endpoint(url)
    if (!key || !/^[\w.-]+\/[\w./:@+-]+$/.test(target)) throw new Error("Invalid credentials")
    failure = "Dubias model directory unavailable"
    const models = await directory(AbortSignal.any([stop, AbortSignal.timeout(20000)]))
    failure = "Unable to start Microsoft Edge"
    browser = await chromium.launch({ channel: "msedge", headless: true })
    stop.addEventListener("abort", close, { once: true })
    stop.throwIfAborted()
    failure = "Dubias API page unavailable"
    const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block" })
    page.setDefaultTimeout(20000)
    const download = watchDownloads(page)
    const gateway = { address, key, target, signal: stop, ready: false, headers, report }
    await connect(page, gateway, round)
    await configure(page)
    failure = "Dubias detector download failed or timed out"
    await waitForDetector(page, download, round)
    stop.throwIfAborted()
    gateway.ready = true
    report({ stage: "sampling", samples: 0 })
    failure = "Dubias sampling unavailable"
    await page.getByRole("button", { name: "Start sampling", exact: true }).click()
    failure = "Dubias ranking unavailable"
    const top = await readRanking(page, models)
    if (round.requests !== 3 || round.error) throw new Error("Incomplete sampling")
    round.top = top
  } catch {
    if (signal.aborted && signal.reason?.name !== "TimeoutError") round.cancelled = true
    round.error = signal.aborted ? (round.cancelled ? "Detection cancelled" : "Detection timeout") : round.error ?? failure
  } finally {
    stop.removeEventListener("abort", close)
    controller.abort()
    await close()
    round.ms = Date.now() - start
  }
  return round
}

module.exports = { detect, listModels }
