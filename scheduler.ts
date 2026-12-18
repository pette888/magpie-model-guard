import type { Database } from "bun:sqlite"
import type { RecordRow, Round, Settings, Target } from "./types"

type Trigger = RecordRow["trigger"]
type StoredRow = Omit<RecordRow, "rounds"> & { rounds: string }
type Incident = { target: string, model: string, start: number, end: number | null, count: number }
type Job = { id: number, target: string, trigger: Trigger, expected: string, threshold: number }

const HOUR = 3_600_000
const REQUESTS_PER_ROUND = 3
const LEASE = 120_000

function midnight(now: number) {
  return new Date(now).setHours(0, 0, 0, 0)
}

function failure(error: unknown, ms: number): Round {
  return {
    top: [], served: [], error: error instanceof Error ? error.message : String(error),
    tokens: null, cost: null, requests: 0, ms,
  }
}

function verdict(round: Round, job: Job): RecordRow["status"] {
  if (round.error != null) return "error"
  const first = round.top[0]
  if (!job.expected || !first?.model || first.confidence == null ||
      !Number.isFinite(first.confidence) || first.confidence < job.threshold) return "uncertain"
  return first.model === job.expected ? "ok" : "suspect"
}

function incidents(rows: RecordRow[]) {
  const open = new Map<string, Incident>()
  const history: Incident[] = []
  for (let index = rows.length - 1; index >= 0; index--) {
    const { target, time, status, rounds } = rows[index]
    if (status !== "alert" && status !== "ok") continue
    const current = open.get(target)
    const model = rounds[0].top[0].model
    if (current && status === "alert" && current.model === model) {
      current.count++
      continue
    }
    if (current) {
      current.end = time
      open.delete(target)
    }
    if (status === "alert") {
      const next = { target, model, start: time, end: null, count: 1 }
      open.set(target, next)
      history.push(next)
    }
  }
  return history.reverse()
}

export class Scheduler {
  private targets = new Map<string, Target>()
  private settings!: Settings
  private queue = new Map<string, Trigger>()
  private active?: Job
  private perModel = 0

  constructor(
    private readonly db: Database,
    private readonly probe: (id: string) => Promise<Round>,
    private readonly version: string,
    private readonly bank: string,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS guard_records (
        id INTEGER PRIMARY KEY, time INTEGER NOT NULL, target TEXT NOT NULL,
        expected TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL,
        rounds TEXT NOT NULL, version TEXT NOT NULL, bank TEXT NOT NULL, lease INTEGER
      );
      CREATE INDEX IF NOT EXISTS guard_last ON guard_records(target, time DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS guard_active ON guard_records((1)) WHERE lease IS NOT NULL;
      CREATE TABLE IF NOT EXISTS guard_daily (
        day INTEGER NOT NULL, target TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY(day, target)
      );
      CREATE TABLE IF NOT EXISTS guard_schedule (
        target TEXT PRIMARY KEY, expected TEXT NOT NULL, enabled_at INTEGER NOT NULL
      );
    `)
  }

  sync(targets: Target[], settings: Settings): void {
    if (!Number.isFinite(settings.hours) || settings.hours <= 0) throw new Error("Invalid interval")
    const available = new Map(targets.map(target => [target.id, { ...target }]))
    const selected = [...available.values()].filter(target => target.selected && target.expected.trim())
    const enabled = new Set(settings.enabled ? selected.map(target => target.id) : [])
    const now = Date.now()
    this.db.transaction(() => {
      const saved = this.db.query<{ target: string, expected: string }, []>(
        "SELECT target, expected FROM guard_schedule"
      ).all()
      for (const { target, expected } of saved) {
        if (enabled.has(target) && expected === available.get(target)?.expected) {
          enabled.delete(target)
        } else {
          this.db.run("DELETE FROM guard_schedule WHERE target = ?", target)
        }
      }
      // Only newly enabled targets get a new initial deadline, even after restart.
      for (const id of enabled) {
        this.db.run("INSERT INTO guard_schedule(target, expected, enabled_at) VALUES (?, ?, ?)",
          id, available.get(id)!.expected, now)
      }
    }).immediate()
    this.settings = structuredClone(settings)
    this.targets = available
    // Allow one confirmation round for every scheduled check.
    const checksPerDay = Math.ceil(24 / settings.hours)
    this.perModel = settings.limit || checksPerDay * REQUESTS_PER_ROUND * 2
    for (const [id, trigger] of this.queue) {
      if (!this.allowed(id, trigger)) this.queue.delete(id)
    }
  }

  private allowed(id: string, trigger: Trigger) {
    const target = this.targets.get(id)
    return !!target?.expected.trim() && (trigger === "manual" || (this.settings.enabled && target.selected))
  }

  private hasBudget(id: string, now: number) {
    const used = this.db.query<{ used: number }, [number, string]>(
      "SELECT used FROM guard_daily WHERE day = ? AND target = ?"
    ).get(midnight(now), id)?.used ?? 0
    return used + REQUESTS_PER_ROUND <= this.perModel
  }

  private due(id: string, trigger: Trigger, now: number) {
    if (trigger === "manual") return true
    const schedule = this.db.query<{ enabled_at: number, last: number | null }, [string]>(`
      SELECT enabled_at, (
        SELECT time FROM guard_records r WHERE r.target = s.target AND r.expected = s.expected
        ORDER BY time DESC LIMIT 1
      ) AS last FROM guard_schedule s WHERE s.target = ?
    `).get(id)
    if (!schedule) return false
    const first = schedule.last == null || schedule.last < schedule.enabled_at
    if (first && trigger === "usage") return true
    const anchor = Math.max(schedule.enabled_at, schedule.last ?? 0)
    return now - anchor >= this.settings.hours * HOUR
  }

  tick(usedIds: string[] = []): void {
    const now = Date.now()
    if (this.active) {
      this.db.run("UPDATE guard_records SET lease = ? WHERE id = ? AND lease IS NOT NULL",
        now + LEASE, this.active.id)
    }
    if (this.settings?.enabled) {
      const used = new Set(usedIds)
      for (const id of new Set([...used, ...this.targets.keys()])) {
        if (!this.allowed(id, "timer") || id === this.active?.target || this.queue.has(id)) continue
        const trigger = used.has(id) ? "usage" : "timer"
        if (this.due(id, trigger, now) && this.hasBudget(id, now)) this.queue.set(id, trigger)
      }
    }
    this.start()
  }

  check(id: string): void {
    if (!this.targets.has(id)) throw new Error("Unknown target")
    if (!this.allowed(id, "manual")) throw new Error("Missing reference model")
    if (this.active?.target === id || this.queue.has(id) || this.db.query(
      "SELECT 1 FROM guard_records WHERE target = ? AND lease > ?"
    ).get(id, Date.now())) throw new Error("Check already running")
    if (!this.hasBudget(id, Date.now())) throw new Error("Daily request limit reached")
    this.queue.set(id, "manual")
    this.start()
  }

  private charge(id: string, now: number) {
    if (!this.hasBudget(id, now)) return false
    this.db.run(`INSERT INTO guard_daily(day, target, used) VALUES (?, ?, ?)
      ON CONFLICT(day, target) DO UPDATE SET used = used + excluded.used`,
      midnight(now), id, REQUESTS_PER_ROUND)
    return true
  }

  // Commit a fallback result before each network call. A crashed worker leaves
  // a charged attempt and a cooldown, never a request to replay on startup.
  private claim(): Job | undefined {
    const now = Date.now()
    this.db.run("UPDATE guard_records SET lease = NULL WHERE lease <= ?", now)
    if (this.db.query("SELECT 1 FROM guard_records WHERE lease IS NOT NULL").get()) return
    for (const [target, trigger] of this.queue) {
      this.queue.delete(target)
      if (!this.allowed(target, trigger) || !this.due(target, trigger, now)) continue
      if (!this.charge(target, now)) continue
      const expected = this.targets.get(target)!.expected
      const fallback = JSON.stringify([failure("Probe interrupted", 0)])
      const result = this.db.run(`INSERT INTO guard_records
        (time, target, expected, trigger, status, rounds, version, bank, lease)
        VALUES (?, ?, ?, ?, 'error', ?, ?, ?, ?)`,
        now, target, expected, trigger, fallback, this.version, this.bank, now + LEASE)
      return { id: Number(result.lastInsertRowid), target, trigger, expected, threshold: this.settings.threshold }
    }
  }

  private start() {
    if (this.active || !this.queue.size) return
    const job = this.db.transaction(() => this.claim()).immediate()
    if (!job) return
    this.active = job
    void this.run(job).catch(error => console.error("Guard storage error", error)).finally(() => {
      this.active = undefined
      this.start()
    })
  }

  private async measure(id: string): Promise<Round> {
    const start = Date.now()
    try {
      return await this.probe(id)
    } catch (error) {
      return failure(error, Date.now() - start)
    }
  }

  private async run(job: Job) {
    const first = await this.measure(job.target)
    const rounds = [first]
    let status = verdict(first, job)
    if (status === "suspect" && this.allowed(job.target, job.trigger) &&
        this.targets.get(job.target)?.expected === job.expected) {
      const retry = this.db.transaction(() => {
        const now = Date.now()
        const saved = this.db.run(`UPDATE guard_records SET status = 'suspect', rounds = ?, lease = ?
          WHERE id = ? AND lease IS NOT NULL`, JSON.stringify(rounds), now + LEASE, job.id)
        return saved.changes === 1 && this.charge(job.target, now)
      }).immediate()
      if (retry) {
        const second = await this.measure(job.target)
        rounds.push(second)
        if (verdict(second, job) === "suspect" && second.top[0].model === first.top[0].model) {
          status = "alert"
        } else {
          status = second.error ? "error" : "uncertain"
        }
      }
    }
    this.db.run(`UPDATE guard_records SET status = ?, rounds = ?, version = ?, bank = ?, lease = NULL
      WHERE id = ? AND lease IS NOT NULL`, status, JSON.stringify(rounds),
      first.version ?? this.version, first.bank ?? this.bank, job.id)
  }

  state() {
    const now = Date.now()
    const rows: RecordRow[] = this.db.query<StoredRow, [number]>(`
      SELECT id, time, target, expected, trigger, status, rounds, version, bank
      FROM guard_records WHERE lease IS NULL OR lease <= ? ORDER BY id DESC
    `).all(now).map(row => ({ ...row, rounds: JSON.parse(row.rounds) }))
    const running = this.db.query<{ target: string }, [number]>(
      "SELECT target FROM guard_records WHERE lease > ?"
    ).all(now).map(row => row.target)
    const daily = this.db.query<{ target: string, used: number }, [number]>(
      "SELECT target, used FROM guard_daily WHERE day = ?"
    ).all(midnight(now))
    // Include manual checks and targets deselected after spending today's quota.
    const models = new Set(daily.map(row => row.target))
    for (const target of this.targets.values()) {
      if (target.selected && target.expected.trim()) models.add(target.id)
    }
    return {
      rows, incidents: incidents(rows),
      used: daily.reduce((sum, row) => sum + row.used, 0), limit: this.perModel * models.size,
      running: [...new Set([...running, ...this.queue.keys()])],
    }
  }
}
