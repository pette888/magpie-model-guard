// @bun
// outputs/magpie-model-guard/plugin.ts
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join as join2 } from "path";

// outputs/magpie-model-guard/catalog.ts
var brands = [
  [/gpt|^o[134]\b|codex/i, "OpenAI"],
  [/claude/i, "Anthropic"],
  [/gemini|gemma/i, "Google"],
  [/grok/i, "xAI"],
  [/deepseek/i, "DeepSeek"],
  [/qwen/i, "Qwen"],
  [/kimi|moonshot/i, "Moonshot"],
  [/glm/i, "Z.ai"],
  [/minimax/i, "MiniMax"],
  [/mistral/i, "Mistral"],
  [/doubao/i, "ByteDance"]
];
var official = new Set(["codex", "claude", "antigravity", "gemini-cli", "copilot", "chatgpt", "openai", "anthropic", "google", "github-copilot"]);
var normalize = (s) => s.toLowerCase().replace(/[_.\s]/g, "-");
var validId = (id) => /^[a-z0-9][\w.-]*\/[\w][\w./:@+-]*$/i.test(id) && !/^(group|auto|route)\//i.test(id) && id.length <= 300;
function catalog(text, bank, settings) {
  const targets = new Map;
  let name = "";
  for (const line of text.split(/\r?\n/)) {
    const id = line.match(/^\s+(\S+\/\S+)(?:\s|$)/)?.[1];
    if (!id && /^  \S/.test(line))
      name = line.trim();
    if (!id || !validId(id))
      continue;
    const provider = id.split("/")[0];
    const model = id.slice(provider.length + 1);
    const alias = settings?.aliases[id];
    const matches = bank.filter((m) => normalize(m) === normalize(model));
    const expected = alias ? bank.includes(alias) ? alias : "" : bank.includes(model) ? model : matches.length === 1 ? matches[0] : "";
    const brand = brands.find(([pattern]) => pattern.test(expected || model))?.[1] || "Other";
    targets.set(id, { id, provider, name: name || provider, model, brand, expected, selected: false });
  }
  const list = [...targets.values()];
  if (settings) {
    for (const item of list)
      item.selected = settings.selected.includes(item.id);
    return list;
  }
  const picks = new Map;
  const order = new Intl.Collator("en", { numeric: true });
  for (const item of list) {
    if (!item.expected || official.has(item.provider) || item.brand === "Other")
      continue;
    const key = item.provider + "/" + item.brand;
    const current = picks.get(key);
    const rank = (s) => /opus|astra|pro\b|ultra|max\b/i.test(s) ? 2 : /mini|flash|lite|haiku|nano/i.test(s) ? 0 : 1;
    if (!current || rank(item.model) > rank(current.model) || rank(item.model) === rank(current.model) && order.compare(item.model, current.model) > 0)
      picks.set(key, item);
  }
  for (const item of picks.values())
    item.selected = true;
  return list;
}
function validate(value, targets, bank, previous) {
  const invalid = () => {
    throw new Error("Invalid settings / \u914D\u7F6E\u65E0\u6548\uFF0C\u8BF7\u5237\u65B0\u6A21\u578B\u5217\u8868");
  };
  if (!value || typeof value.enabled !== "boolean" || !Number.isFinite(value.hours) || value.hours < 0.25 || value.hours > 720 || !Number.isFinite(value.threshold) || value.threshold < 0 || value.threshold > 100 || !Number.isSafeInteger(value.limit) || value.limit < 0 || !Array.isArray(value.selected) || !value.aliases || typeof value.aliases !== "object")
    invalid();
  const ids = new Set([...targets.map((t) => t.id), ...previous.selected, ...Object.keys(previous.aliases)]);
  const aliases = {};
  for (const [id, alias] of Object.entries(value.aliases)) {
    if (!ids.has(id) || alias && !bank.includes(alias) && alias !== previous.aliases[id])
      invalid();
    if (alias)
      aliases[id] = alias;
  }
  if (value.selected.some((id) => !ids.has(id)))
    invalid();
  return {
    enabled: value.enabled,
    hours: value.hours,
    threshold: value.threshold,
    limit: value.limit,
    selected: [...new Set(value.selected)],
    aliases
  };
}

// outputs/magpie-model-guard/gateway.ts
import { openSync, closeSync, readSync, statSync, readFileSync } from "fs";
import { join } from "path";
async function magpie(...args) {
  const exe = Bun.which(process.platform === "win32" ? "magpie.com" : "magpie");
  if (!exe)
    throw new Error("Magpie CLI not found / \u8BF7\u5C06 magpie \u52A0\u5165 PATH");
  const proc = Bun.spawn([exe, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
  const timer = setTimeout(() => proc.kill(), 30000);
  try {
    const [code, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code)
      throw new Error("Magpie CLI failed / \u559C\u9E4A\u547D\u4EE4\u5931\u8D25");
    return output;
  } finally {
    clearTimeout(timer);
  }
}

class UsageTail {
  position = 0;
  inode = 0;
  path;
  constructor(dir) {
    this.path = join(dir, "usage.jsonl");
    try {
      const file = statSync(this.path);
      this.position = file.size;
      this.inode = file.ino;
    } catch {}
  }
  read() {
    const rows = [];
    if (!Bun.file(this.path).size)
      return rows;
    const stat = statSync(this.path);
    if (stat.size < this.position || stat.ino !== this.inode)
      this.position = 0;
    this.inode = stat.ino;
    if (stat.size === this.position)
      return rows;
    const fd = openSync(this.path, "r");
    try {
      const buf = Buffer.alloc(Math.min(stat.size - this.position, 4 * 1024 * 1024));
      const n = readSync(fd, buf, 0, buf.length, this.position);
      const end = buf.subarray(0, n).lastIndexOf(10) + 1;
      if (!end && n === 4194304)
        this.position += n;
      this.position += end;
      for (const line of buf.toString("utf8", 0, end).split(`
`)) {
        if (!line)
          continue;
        try {
          const r = JSON.parse(line);
          if (r?.provider && r.model)
            rows.push(r);
        } catch {}
      }
    } finally {
      closeSync(fd);
    }
    return rows;
  }
  active() {
    return [...new Set(this.read().filter((row) => row.status >= 200 && row.status < 300 && !row.callerKeyName?.startsWith("model-guard-")).map((row) => row.provider + "/" + row.model))];
  }
}
async function probe(dir, target, detect) {
  const start = Date.now();
  const fail = (error, requests = 0) => ({ error, requests, ms: Date.now() - start, top: [], served: [], tokens: null, cost: null });
  if (!validId(target))
    return fail("Invalid model ID");
  let credential;
  let url;
  try {
    const gateway = JSON.parse(readFileSync(join(dir, "gateway.json"), "utf8"));
    const port = Number(gateway.addr.split(":").pop());
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return fail("Invalid gateway port");
    url = "http://127.0.0.1:" + port + "/v1";
    const name = "model-guard-" + crypto.randomUUID().slice(0, 12);
    credential = JSON.parse(await magpie("gateway-key", "issue", "--ttl", "10m", "--name", name, "--models", target, "--json"));
    if (!credential.key || !credential.id || credential.models?.length !== 1 || credential.models[0] !== target)
      return fail("Gateway scope mismatch");
  } catch {
    return fail("Gateway unavailable / \u65E0\u6CD5\u8FDE\u63A5\u7F51\u5173\u6216\u7B7E\u53D1\u9650\u6743\u5BC6\u94A5");
  }
  const tail = new UsageTail(dir);
  try {
    const round = await detect({ url, key: credential.key, target, signal: AbortSignal.timeout(360000) });
    const records = [];
    for (let i = 0;i < 10; i++) {
      records.push(...tail.read().filter((r) => r.callerKeyId === credential.id || r.callerKeyName === credential.name));
      if (records.length >= round.requests)
        break;
      await Bun.sleep(250);
    }
    const served = records.flatMap((r) => r.served ? [r.served] : []);
    if (served.length)
      round.served = [...new Set(served)];
    if (records.some((r) => r.provider + "/" + r.model !== target) || !round.error && records.length < round.requests) {
      round.error = "Route unverified / \u5B9E\u9645\u8DEF\u7531\u672A\u901A\u8FC7\u6838\u9A8C";
      round.top = [];
    }
    if (records.length && records.every((r) => r.in != null || r.out != null))
      round.tokens = records.reduce((n, r) => n + (r.in ?? 0) + (r.out ?? 0), 0);
    if (records.length && records.every((r) => typeof (r.cost_usd ?? r.cost) === "number"))
      round.cost = records.reduce((n, r) => n + (r.cost_usd ?? r.cost ?? 0), 0);
    return round;
  } catch {
    return fail("Probe failed / \u68C0\u6D4B\u5F02\u5E38", 3);
  } finally {
    await magpie("gateway-key", "remove", credential.id).catch(() => {});
  }
}

// outputs/magpie-model-guard/scheduler.ts
var HOUR = 3600000;
var REQUESTS_PER_ROUND = 3;
var LEASE = 120000;
function midnight(now) {
  return new Date(now).setHours(0, 0, 0, 0);
}
function failure(error, ms) {
  return {
    top: [],
    served: [],
    error: error instanceof Error ? error.message : String(error),
    tokens: null,
    cost: null,
    requests: 0,
    ms
  };
}
function verdict(round, job) {
  if (round.error != null)
    return "error";
  const first = round.top[0];
  if (!job.expected || !first?.model || first.confidence == null || !Number.isFinite(first.confidence) || first.confidence < job.threshold)
    return "uncertain";
  return first.model === job.expected ? "ok" : "suspect";
}
function incidents(rows) {
  const open = new Map;
  const history = [];
  for (let index = rows.length - 1;index >= 0; index--) {
    const { target, time, status, rounds } = rows[index];
    if (status !== "alert" && status !== "ok")
      continue;
    const current = open.get(target);
    const model = rounds[0].top[0].model;
    if (current && status === "alert" && current.model === model) {
      current.count++;
      continue;
    }
    if (current) {
      current.end = time;
      open.delete(target);
    }
    if (status === "alert") {
      const next = { target, model, start: time, end: null, count: 1 };
      open.set(target, next);
      history.push(next);
    }
  }
  return history.reverse();
}

class Scheduler {
  db;
  probe;
  version;
  bank;
  targets = new Map;
  settings;
  queue = new Map;
  active;
  perModel = 0;
  constructor(db, probe, version, bank) {
    this.db = db;
    this.probe = probe;
    this.version = version;
    this.bank = bank;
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
    `);
  }
  sync(targets, settings) {
    if (!Number.isFinite(settings.hours) || settings.hours <= 0)
      throw new Error("Invalid interval");
    const available = new Map(targets.map((target) => [target.id, { ...target }]));
    const selected = [...available.values()].filter((target) => target.selected && target.expected.trim());
    const enabled = new Set(settings.enabled ? selected.map((target) => target.id) : []);
    const now = Date.now();
    this.db.transaction(() => {
      const saved = this.db.query("SELECT target, expected FROM guard_schedule").all();
      for (const { target, expected } of saved) {
        if (enabled.has(target) && expected === available.get(target)?.expected) {
          enabled.delete(target);
        } else {
          this.db.run("DELETE FROM guard_schedule WHERE target = ?", target);
        }
      }
      for (const id of enabled) {
        this.db.run("INSERT INTO guard_schedule(target, expected, enabled_at) VALUES (?, ?, ?)", id, available.get(id).expected, now);
      }
    }).immediate();
    this.settings = structuredClone(settings);
    this.targets = available;
    const checksPerDay = Math.ceil(24 / settings.hours);
    this.perModel = settings.limit || checksPerDay * REQUESTS_PER_ROUND * 2;
    for (const [id, trigger] of this.queue) {
      if (!this.allowed(id, trigger))
        this.queue.delete(id);
    }
  }
  allowed(id, trigger) {
    const target = this.targets.get(id);
    return !!target?.expected.trim() && (trigger === "manual" || this.settings.enabled && target.selected);
  }
  hasBudget(id, now) {
    const used = this.db.query("SELECT used FROM guard_daily WHERE day = ? AND target = ?").get(midnight(now), id)?.used ?? 0;
    return used + REQUESTS_PER_ROUND <= this.perModel;
  }
  due(id, trigger, now) {
    if (trigger === "manual")
      return true;
    const schedule = this.db.query(`
      SELECT enabled_at, (
        SELECT time FROM guard_records r WHERE r.target = s.target AND r.expected = s.expected
        ORDER BY time DESC LIMIT 1
      ) AS last FROM guard_schedule s WHERE s.target = ?
    `).get(id);
    if (!schedule)
      return false;
    const first = schedule.last == null || schedule.last < schedule.enabled_at;
    if (first && trigger === "usage")
      return true;
    const anchor = Math.max(schedule.enabled_at, schedule.last ?? 0);
    return now - anchor >= this.settings.hours * HOUR;
  }
  tick(usedIds = []) {
    const now = Date.now();
    if (this.active) {
      this.db.run("UPDATE guard_records SET lease = ? WHERE id = ? AND lease IS NOT NULL", now + LEASE, this.active.id);
    }
    if (this.settings?.enabled) {
      const used = new Set(usedIds);
      for (const id of new Set([...used, ...this.targets.keys()])) {
        if (!this.allowed(id, "timer") || id === this.active?.target || this.queue.has(id))
          continue;
        const trigger = used.has(id) ? "usage" : "timer";
        if (this.due(id, trigger, now) && this.hasBudget(id, now))
          this.queue.set(id, trigger);
      }
    }
    this.start();
  }
  check(id) {
    if (!this.targets.has(id))
      throw new Error("Unknown target");
    if (!this.allowed(id, "manual"))
      throw new Error("Missing reference model");
    if (this.active?.target === id || this.queue.has(id) || this.db.query("SELECT 1 FROM guard_records WHERE target = ? AND lease > ?").get(id, Date.now()))
      throw new Error("Check already running");
    if (!this.hasBudget(id, Date.now()))
      throw new Error("Daily request limit reached");
    this.queue.set(id, "manual");
    this.start();
  }
  charge(id, now) {
    if (!this.hasBudget(id, now))
      return false;
    this.db.run(`INSERT INTO guard_daily(day, target, used) VALUES (?, ?, ?)
      ON CONFLICT(day, target) DO UPDATE SET used = used + excluded.used`, midnight(now), id, REQUESTS_PER_ROUND);
    return true;
  }
  claim() {
    const now = Date.now();
    this.db.run("UPDATE guard_records SET lease = NULL WHERE lease <= ?", now);
    if (this.db.query("SELECT 1 FROM guard_records WHERE lease IS NOT NULL").get())
      return;
    for (const [target, trigger] of this.queue) {
      this.queue.delete(target);
      if (!this.allowed(target, trigger) || !this.due(target, trigger, now))
        continue;
      if (!this.charge(target, now))
        continue;
      const expected = this.targets.get(target).expected;
      const fallback = JSON.stringify([failure("Probe interrupted", 0)]);
      const result = this.db.run(`INSERT INTO guard_records
        (time, target, expected, trigger, status, rounds, version, bank, lease)
        VALUES (?, ?, ?, ?, 'error', ?, ?, ?, ?)`, now, target, expected, trigger, fallback, this.version, this.bank, now + LEASE);
      return { id: Number(result.lastInsertRowid), target, trigger, expected, threshold: this.settings.threshold };
    }
  }
  start() {
    if (this.active || !this.queue.size)
      return;
    const job = this.db.transaction(() => this.claim()).immediate();
    if (!job)
      return;
    this.active = job;
    this.run(job).catch((error) => console.error("Guard storage error", error)).finally(() => {
      this.active = undefined;
      this.start();
    });
  }
  async measure(id) {
    const start = Date.now();
    try {
      return await this.probe(id);
    } catch (error) {
      return failure(error, Date.now() - start);
    }
  }
  async run(job) {
    const first = await this.measure(job.target);
    const rounds = [first];
    let status = verdict(first, job);
    if (status === "suspect" && this.allowed(job.target, job.trigger) && this.targets.get(job.target)?.expected === job.expected) {
      const retry = this.db.transaction(() => {
        const now = Date.now();
        const saved = this.db.run(`UPDATE guard_records SET status = 'suspect', rounds = ?, lease = ?
          WHERE id = ? AND lease IS NOT NULL`, JSON.stringify(rounds), now + LEASE, job.id);
        return saved.changes === 1 && this.charge(job.target, now);
      }).immediate();
      if (retry) {
        const second = await this.measure(job.target);
        rounds.push(second);
        if (verdict(second, job) === "suspect" && second.top[0].model === first.top[0].model) {
          status = "alert";
        } else {
          status = second.error ? "error" : "uncertain";
        }
      }
    }
    this.db.run(`UPDATE guard_records SET status = ?, rounds = ?, version = ?, bank = ?, lease = NULL
      WHERE id = ? AND lease IS NOT NULL`, status, JSON.stringify(rounds), first.version ?? this.version, first.bank ?? this.bank, job.id);
  }
  state() {
    const now = Date.now();
    const rows = this.db.query(`
      SELECT id, time, target, expected, trigger, status, rounds, version, bank
      FROM guard_records WHERE lease IS NULL OR lease <= ? ORDER BY id DESC
    `).all(now).map((row) => ({ ...row, rounds: JSON.parse(row.rounds) }));
    const running = this.db.query("SELECT target FROM guard_records WHERE lease > ?").all(now).map((row) => row.target);
    const daily = this.db.query("SELECT target, used FROM guard_daily WHERE day = ?").all(midnight(now));
    const models = new Set(daily.map((row) => row.target));
    for (const target of this.targets.values()) {
      if (target.selected && target.expected.trim())
        models.add(target.id);
    }
    return {
      rows,
      incidents: incidents(rows),
      used: daily.reduce((sum, row) => sum + row.used, 0),
      limit: this.perModel * models.size,
      running: [...new Set([...running, ...this.queue.keys()])]
    };
  }
}

// outputs/magpie-model-guard/plugin.ts
async function website(input, timeout) {
  const node = Bun.which("node");
  if (!node)
    throw new Error("Node.js unavailable");
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value && /^(PATH|SYSTEMROOT|TEMP|TMP|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES(\(X86\))?|LANG|DISPLAY|COMSPEC|WINDIR)$/i.test(key))
      env[key] = value;
  }
  const proc = Bun.spawn([node, join2(import.meta.dir, "worker.cjs")], {
    env,
    windowsHide: true,
    stdin: new Blob([JSON.stringify(input)]),
    stdout: "pipe",
    stderr: "ignore"
  });
  const timer = setTimeout(() => proc.kill(), timeout);
  try {
    const [code, text] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code)
      throw new Error("Dubias unavailable");
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}
function exportRows(dir, rows, format) {
  if (!rows.length || !["csv", "json"].includes(format))
    throw new Error("Invalid export");
  const path = join2(dir, "guard-" + Date.now() + "." + format);
  let text = JSON.stringify(rows, null, 2);
  if (format === "csv") {
    const fields = Object.keys(rows[0]);
    const escape = (v) => {
      const s = typeof v === "object" ? JSON.stringify(v) : String(v);
      return '"' + (/^[\s=+@-]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
    };
    text = "\uFEFF" + [fields.join(","), ...rows.map((r) => fields.map((k) => escape(r[k])).join(","))].join(`\r
`);
  }
  writeFileSync(path, text, { flag: "wx", mode: 384 });
  return { path };
}
function serve(port) {
  const root = join2(process.env.XDG_CONFIG_HOME || join2(homedir(), ".config"), "magpie");
  const dir = join2(root, "plugin-data", "model-guard");
  mkdirSync(dir, { recursive: true, mode: 448 });
  const db = new Database(join2(dir, "guard.sqlite"));
  db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS guard_config (name TEXT PRIMARY KEY,value TEXT NOT NULL)");
  const read = (name) => JSON.parse(db.query("SELECT value FROM guard_config WHERE name=?").get(name)?.value || "null");
  const write = (name, value) => db.run("INSERT OR REPLACE INTO guard_config VALUES (?,?)", name, JSON.stringify(value));
  const usage = new UsageTail(root);
  const token = crypto.randomUUID();
  const origin = "http://127.0.0.1:" + port;
  let settings = read("settings") || { enabled: false, hours: 3, threshold: 90, limit: 0, selected: [], aliases: {} };
  let bank = read("models") || [];
  let targets = [];
  let listing = "";
  let issue = "\u6B63\u5728\u8FDE\u63A5 Dubias \u5B98\u7F51\u2026";
  let busy = false;
  let refreshed = 0;
  const scheduler = new Scheduler(db, (id) => probe(root, id, ({ url, key, target }) => website({ url, key, target }, 355000)), "Dubias Web", "live");
  function sync() {
    targets = catalog(listing, bank, settings);
    scheduler.sync(targets, settings);
  }
  async function refresh() {
    if (busy)
      return;
    busy = true;
    try {
      const result = await magpie("models");
      if (!catalog(result, []).length)
        throw new Error("Empty catalog");
      listing = result;
      if (Date.now() - refreshed >= 6 * 3600000) {
        try {
          const models = await website({ action: "list" }, 65000);
          if (!Array.isArray(models) || !models.length || !models.every((x) => typeof x === "string" && x.length <= 256))
            throw new Error("Invalid model list");
          bank = [...new Set(models)];
          write("models", bank);
          refreshed = Date.now();
        } catch {
          issue = "\u65E0\u6CD5\u5237\u65B0\u5B98\u7F51\u6A21\u578B\u5217\u8868\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u3001Node.js \u548C Edge / Dubias catalog unavailable";
        }
      }
      if (!read("settings") && bank.length) {
        settings.selected = catalog(listing, bank).filter((t) => t.selected).map((t) => t.id);
        write("settings", settings);
      }
      if (bank.length)
        sync();
      else
        targets = catalog(listing, [], settings);
      if (refreshed && Date.now() - refreshed < 6 * 3600000)
        issue = "";
    } catch {
      issue = "\u65E0\u6CD5\u8BFB\u53D6\u559C\u9E4A\u6A21\u578B\u5217\u8868 / Check Magpie CLI and PATH";
    } finally {
      busy = false;
    }
  }
  async function api(request) {
    const body = await request.json();
    switch (body.action) {
      case "state":
        return { settings, targets, bank, ...scheduler.state(), error: issue };
      case "check":
        if (!targets.some((t) => t.id === body.target && t.expected))
          throw new Error("Unsupported target");
        scheduler.check(body.target);
        return {};
      case "save": {
        if (!listing || !bank.length)
          throw new Error("\u8BF7\u7B49\u6A21\u578B\u5217\u8868\u52A0\u8F7D\u5B8C\u6210");
        const updated = validate(body.settings, targets, bank, settings);
        db.transaction(() => {
          write("settings", updated);
          scheduler.sync(catalog(listing, bank, updated), updated);
        }).immediate();
        settings = updated;
        targets = catalog(listing, bank, settings);
        return {};
      }
      case "export": {
        const ids = new Set(body.ids);
        return exportRows(dir, scheduler.state().rows.filter((r) => ids.has(r.id)), body.format);
      }
      default:
        throw new Error("Unknown action");
    }
  }
  const assets = join2(import.meta.dir, "page");
  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    maxRequestBodySize: 2 ** 20,
    async fetch(req) {
      const url = new URL(req.url);
      const source = req.headers.get("origin");
      if (req.headers.get("host") !== url.host || url.origin !== origin || source && source !== origin && source !== "null")
        return new Response(null, { status: 403 });
      const headers = new Headers({
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'self' " + origin + "; style-src 'self' " + origin + " 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        "x-content-type-options": "nosniff"
      });
      if (source === "null") {
        headers.set("Access-Control-Allow-Origin", "null");
        headers.set("Access-Control-Allow-Headers", "Content-Type, X-Guard");
        headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      }
      if (req.method === "OPTIONS")
        return new Response(null, { headers, status: 204 });
      if (url.pathname === "/" && req.method === "GET") {
        if (source === "null" || req.headers.get("sec-fetch-mode") === "cors")
          return new Response(null, { status: 403 });
        headers.set("content-type", "text/html;charset=utf-8");
        const html = await Bun.file(join2(assets, "index.html")).text();
        return new Response(html.replace("__TOKEN__", token), { headers });
      }
      if (["/app.js", "/style.css"].includes(url.pathname))
        return new Response(Bun.file(join2(assets, url.pathname.slice(1))), { headers });
      if (url.pathname !== "/api" || req.method !== "POST" || req.headers.get("x-guard") !== token)
        return Response.json({ error: "Session expired" }, { status: 403, headers });
      try {
        return Response.json(await api(req), { headers });
      } catch (e) {
        return Response.json({ error: e instanceof Error ? e.message : "Invalid request" }, { headers, status: 400 });
      }
    }
  });
  refresh();
  const update = setInterval(refresh, 120000);
  const tick = setInterval(() => {
    try {
      if (targets.length && bank.length)
        scheduler.tick(usage.active());
    } catch {
      issue = "\u7528\u91CF\u65E5\u5FD7\u6216\u8C03\u5EA6\u5F02\u5E38 / Scheduler unavailable";
    }
  }, 1e4);
  return { server, update, tick };
}
var instance;
async function ModelGuard(_input, options) {
  const port = Number(options?.port) || 3486;
  if (!instance && Number.isInteger(port) && port > 1023 && port <= 65535) {
    try {
      instance = serve(port);
    } catch (error) {
      if (error?.code !== "EADDRINUSE")
        throw error;
    }
  }
  return {};
}
export {
  ModelGuard as default
};
