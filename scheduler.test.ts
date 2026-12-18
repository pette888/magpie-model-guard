import { Database } from "bun:sqlite"
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test"
import { Scheduler } from "./scheduler"
import type { CheckOptions, Progress, Round, Settings, Target } from "./types"

const a = "provider/a"
const b = "provider/b"
const start = new Date(2026, 0, 12, 9).getTime()
const hour = 3_600_000
let db: Database

beforeEach(() => {
  setSystemTime(start)
  db = new Database(":memory:")
})

afterEach(() => {
  db.close()
  setSystemTime()
})

function round(model = "ref", confidence: number | null = 90): Round {
  return {
    top: [{ model, confidence }], served: ["route"], tokens: 42,
    cost: 0.001, requests: 3, ms: 100,
  }
}

function configure(scheduler: Scheduler, options: Partial<Settings> = {}) {
  const settings: Settings = {
    enabled: true, hours: 3, limit: 0, threshold: 90, selected: [a], aliases: {}, ...options,
  }
  const targets: Target[] = [a, b].map(id => ({
    id, provider: "provider", name: "Provider", model: id.slice(9), brand: "Other",
    expected: settings.aliases[id] ?? "ref", selected: settings.selected.includes(id),
  }))
  scheduler.sync(targets, settings)
}

function create(probe: ConstructorParameters<typeof Scheduler>[1], options?: Partial<Settings>, storage = db) {
  const scheduler = new Scheduler(storage, probe, "v1", "bank1")
  configure(scheduler, options)
  return scheduler
}

// All simulated probes resolve on the microtask queue.
async function finished(scheduler: Scheduler) {
  await new Promise<void>(resolve => setImmediate(resolve))
  const state = scheduler.state()
  expect(state.running).toEqual([])
  expect(state.progress).toEqual({})
  return state
}

test("manual options are isolated across the queue and preserved for the retest", async () => {
  const gate = Promise.withResolvers<Round>()
  const calls: CheckOptions[] = []
  const scheduler = create(async (id, options) => {
    calls.push(structuredClone(options))
    if (id === a) return gate.promise
    const account = options.account
    if (options.headers) options.headers["X-Run"] = "changed"
    return { ...round("other"), route: "direct", account }
  })
  const options = { account: "test", headers: { "X-Run": "private-value" } }
  const original = structuredClone(options)
  scheduler.tick([a])
  scheduler.check(b, options)
  options.headers["X-Run"] = "later"
  expect(scheduler.state().progress).toEqual({
    [a]: { stage: "loading", samples: 0 }, [b]: { stage: "queued", samples: 0 },
  })
  gate.resolve(round())
  const state = await finished(scheduler)
  expect(calls).toEqual([{}, original, original])
  expect(state.rows[0].rounds[1]).toMatchObject({ route: "direct", account: "test" })
  expect(JSON.stringify(state)).not.toContain("private-value")
})

test("cancelling a queued check spends nothing and defers automatic work across restart", async () => {
  const gate = Promise.withResolvers<Round>()
  const options = { selected: [a, b] }
  const scheduler = create(() => gate.promise, options)
  setSystemTime(start + 3 * hour)
  scheduler.tick()
  expect(scheduler.state().progress[b].stage).toBe("queued")
  scheduler.cancel(b)
  scheduler.tick([b])
  expect(scheduler.state().running).toEqual([a])
  expect(scheduler.state().progress[b]).toBeUndefined()
  gate.resolve(round())
  const state = await finished(scheduler)
  expect(state.used).toBe(3)
  expect(state.rows.map(row => row.target)).toEqual([a])
  const next = create(async () => round(), { selected: [b] })
  next.tick([b])
  expect(next.state().running).toEqual([])
  setSystemTime(start + 6 * hour)
  next.tick()
  expect((await finished(next)).rows[0].target).toBe(b)
})

test("abort wins over late progress and mismatches and the next job starts after cleanup", async () => {
  const gate = Promise.withResolvers<Round>()
  const calls: string[] = []
  let signal!: AbortSignal
  let report!: (p: Progress) => void
  const scheduler = create(async (id, _options, current, update) => {
    calls.push(id)
    if (id === b) return round()
    signal = current
    report = update
    return gate.promise
  })
  scheduler.check(a)
  scheduler.check(b)
  report({ stage: "sampling", samples: 2 })
  expect(scheduler.state().progress[a]).toEqual({ stage: "sampling", samples: 2 })
  report({ stage: "scoring", samples: 3 })
  expect(scheduler.state().progress[a].stage).toBe("scoring")
  scheduler.cancel(a)
  expect(signal.aborted).toBe(true)
  report({ stage: "sampling", samples: 0 })
  expect(scheduler.state().progress[a]).toEqual({ stage: "cancelling", samples: 3 })
  expect(calls).toEqual([a])
  gate.resolve(round("other"))
  const state = await finished(scheduler)
  expect(calls).toEqual([a, b])
  expect(state.rows[1].rounds).toHaveLength(1)
  expect(state.rows[1].rounds[0].cancelled).toBe(true)
  expect(state.rows[1].status).toBe("error")
  expect(state.incidents).toEqual([])
  scheduler.tick([a])
  expect(scheduler.state().running).toEqual([])
})

test("a cancelled retest cannot confirm an incident, and manual retry gets a fresh signal", async () => {
  const retest = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  const scheduler = create(async (_id, _options, signal) => {
    signals.push(signal)
    if (signals.length === 1) return round("other")
    if (signals.length === 2) {
      retest.resolve()
      return new Promise<Round>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      })
    }
    return round()
  })
  scheduler.check(a)
  await retest.promise
  scheduler.cancel(a)
  const state = await finished(scheduler)
  expect(state.rows[0].rounds[1].cancelled).toBe(true)
  expect(state.incidents).toEqual([])
  expect(signals[0]).toBe(signals[1])
  scheduler.check(a)
  expect((await finished(scheduler)).rows[0].status).toBe("ok")
  expect(signals[2].aborted).toBe(false)
})

test("a probe returning cancelled without throwing cannot trigger a second round", async () => {
  const scheduler = create(async () => ({ ...round("other"), cancelled: true }))
  scheduler.check(a)
  const state = await finished(scheduler)
  expect(state.rows[0].rounds).toHaveLength(1)
  expect(state.rows[0].status).toBe("error")
  expect(state.used).toBe(3)
})

test("the first timer waits three hours across sync and restart, usage brings only its target forward", async () => {
  const options = { selected: [a, b] }
  const scheduler = create(async () => round(), options)
  scheduler.tick()
  expect(scheduler.state()).toMatchObject({ running: [], rows: [], used: 0, limit: 96 })
  setSystemTime(start + hour)
  configure(scheduler, options)
  scheduler.tick([b, b])
  const state = await finished(scheduler)
  expect(state.rows.map(row => row.target)).toEqual([b])
  expect(state.rows[0].trigger).toBe("usage")
  setSystemTime(start + 3 * hour - 1)
  const next = create(async () => round(), options)
  next.tick()
  expect(next.state().running).toEqual([])
  setSystemTime(start + 3 * hour)
  next.tick()
  const result = await finished(next)
  expect(result.rows.map(row => [row.target, row.trigger])).toEqual([[a, "timer"], [b, "usage"]])
  expect(result.used).toBe(6)
})

test("the initial delay starts at enablement, including selection changes", async () => {
  const scheduler = create(async () => round(), { enabled: false })
  setSystemTime(start + 5 * hour)
  configure(scheduler)
  setSystemTime(start + 7 * hour)
  configure(scheduler, { selected: [a, b] })
  scheduler.tick()
  expect(scheduler.state().running).toEqual([])
  setSystemTime(start + 8 * hour)
  scheduler.tick()
  expect((await finished(scheduler)).rows.map(row => row.target)).toEqual([a])
})

test("changing the interval updates both the first deadline and the automatic budget", async () => {
  const scheduler = create(async () => round())
  expect(scheduler.state().limit).toBe(48)
  setSystemTime(start + hour)
  configure(scheduler, { hours: 4 })
  expect(scheduler.state().limit).toBe(36)
  setSystemTime(start + 4 * hour - 1)
  scheduler.tick()
  expect(scheduler.state().running).toEqual([])
  setSystemTime(start + 4 * hour)
  scheduler.tick()
  expect((await finished(scheduler)).rows[0].trigger).toBe("timer")
  configure(scheduler, { hours: 0.5 })
  expect(scheduler.state().limit).toBe(288)
  configure(scheduler, { hours: 5 })
  expect(scheduler.state().limit).toBe(30)
  configure(scheduler, { hours: 72 })
  expect(scheduler.state().limit).toBe(6)
  configure(scheduler, { hours: 3, limit: 17 })
  expect(scheduler.state().limit).toBe(17)
})

test("usage and timer share the persisted interval and preserve the result", async () => {
  const scheduler = create(async () => round(), { hours: 4 })
  scheduler.tick([a, a, b, "unknown"])
  scheduler.tick([a])
  const state = await finished(scheduler)
  expect(state.limit).toBe(36)
  expect(state.used).toBe(3)
  expect(state.rows).toEqual([{
    id: 1, target: a, time: start, trigger: "usage", status: "ok", rounds: [round()],
    version: "v1", bank: "bank1", expected: "ref",
  }])
  const next = create(async () => round(), { hours: 4 })
  setSystemTime(start + 4 * hour - 1)
  next.tick([a])
  expect(next.state().used).toBe(3)
  setSystemTime(start + 4 * hour)
  next.tick()
  expect((await finished(next)).rows.map(row => row.trigger)).toEqual(["timer", "usage"])
})

test("manual checks work while paused, validate synchronously and serialize different targets", async () => {
  const gate = Promise.withResolvers<Round>()
  const calls: string[] = []
  const scheduler = create(async id => {
    calls.push(id)
    return id === a ? gate.promise : round()
  }, { enabled: false })
  scheduler.tick([a])
  expect(calls).toEqual([])
  expect(() => scheduler.check("missing")).toThrow("Unknown")
  scheduler.check(a)
  scheduler.check(b)
  expect(() => scheduler.check(a)).toThrow("running")
  expect(() => scheduler.check(b)).toThrow("running")
  expect(scheduler.state().running).toEqual([a, b])
  expect(calls).toEqual([a])
  gate.resolve(round())
  const state = await finished(scheduler)
  expect(calls).toEqual([a, b])
  expect(state.rows.map(row => row.trigger)).toEqual(["manual", "manual"])
})

test("pausing drops queued automatic work and stops an automatic retest", async () => {
  const gate = Promise.withResolvers<Round>()
  const scheduler = create(() => gate.promise, { selected: [a, b] })
  scheduler.tick([a, b])
  configure(scheduler, { enabled: false })
  gate.resolve(round("other"))
  const state = await finished(scheduler)
  expect(state.used).toBe(3)
  expect(state.rows.map(row => row.status)).toEqual(["suspect"])
})

test("only matching high-confidence mismatches confirm an alert", async () => {
  const results = [
    round("other", null), round("other", 89), round("other"), round("different"),
    round("other"), round("ref"), round("other"), round("other"),
  ]
  const scheduler = create(async () => results.shift()!)
  for (const status of ["uncertain", "uncertain", "uncertain", "uncertain", "alert"]) {
    scheduler.check(a)
    expect((await finished(scheduler)).rows[0].status).toBe(status)
  }
  expect(scheduler.state().used).toBe(24)
  expect(scheduler.state().rows[0].rounds).toEqual([round("other"), round("other")])
})

test("missing references are skipped for usage, timer and manual checks", async () => {
  const scheduler = create(async () => round(), { selected: [a, b], aliases: { [b]: "" } })
  expect(scheduler.state().limit).toBe(48)
  expect(() => scheduler.check(b)).toThrow("reference")
  scheduler.tick([b])
  expect(scheduler.state().used).toBe(0)
  setSystemTime(start + 3 * hour)
  scheduler.tick()
  expect((await finished(scheduler)).rows.map(row => row.target)).toEqual([a])
})

test("probe errors are recorded and the queue continues", async () => {
  const scheduler = create(async id => {
    if (id === a) throw new Error("offline")
    return round()
  })
  scheduler.check(a)
  scheduler.check(b)
  const state = await finished(scheduler)
  expect(state.rows.map(row => row.status)).toEqual(["ok", "error"])
  expect(state.rows[1].rounds[0].error).toBe("offline")
  expect(state.incidents).toEqual([])
})

test("per-target quotas allow a full retry without consuming another target's budget", async () => {
  const scheduler = create(async () => round("other"), { selected: [a, b], limit: 6 })
  scheduler.check(a)
  expect((await finished(scheduler))).toMatchObject({ used: 6, limit: 12 })
  expect(() => scheduler.check(a)).toThrow("limit")
  scheduler.tick([a, b])
  const state = await finished(scheduler)
  expect(state.rows.map(row => [row.target, row.status])).toEqual([[b, "alert"], [a, "alert"]])
  expect(state.used).toBe(12)
})

test("daily limit includes retries and manual attempts and resets at local midnight", async () => {
  const scheduler = create(async () => round("other"), { limit: 5 })
  scheduler.check(a)
  const state = await finished(scheduler)
  expect(state.rows[0].status).toBe("suspect")
  expect(state.used).toBe(3)
  const next = create(async () => round("other"), { limit: 5 })
  expect(() => next.check(a)).toThrow("limit")
  setSystemTime(new Date(2026, 0, 12, 23, 59, 59, 999))
  next.tick([a])
  expect(next.state().running).toEqual([])
  setSystemTime(new Date(2026, 0, 13))
  expect(next.state().used).toBe(0)
  next.check(a)
  expect((await finished(next)).used).toBe(3)
})

test("incident history survives reload and closes on model change or recovery", async () => {
  let model = "x"
  const scheduler = create(async () => round(model))
  for (const [index, result] of ["x", "x", "y", "ref"].entries()) {
    setSystemTime(start + index * hour)
    model = result
    scheduler.check(a)
    await finished(scheduler)
  }
  const next = create(async () => round())
  expect(next.state().incidents).toEqual([
    { target: a, model: "y", start: start + 2 * hour, end: start + 3 * hour, count: 1 },
    { target: a, model: "x", start, end: start + 2 * hour, count: 2 },
  ])
})

test("a competing worker cannot replay an in-flight attempt, even after a crash", async () => {
  const gate = Promise.withResolvers<Round>()
  const scheduler = create(() => gate.promise)
  scheduler.check(a)
  const rival = create(async () => round())
  expect(() => rival.check(a)).toThrow("running")
  const snapshot = Database.deserialize(db.serialize())
  try {
    const restarted = create(async () => round(), {}, snapshot)
    setSystemTime(start + hour)
    restarted.tick([a])
    const state = await finished(restarted)
    expect(state.used).toBe(3)
    expect(state.rows[0].status).toBe("error")
    expect(state.rows[0].rounds[0].error).toContain("interrupted")
  } finally {
    gate.resolve(round())
    snapshot.close()
    await finished(scheduler)
  }
})
