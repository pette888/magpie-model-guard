(() => {
  // page/app.ts
  var byId = (id) => document.getElementById(id);
  var dialog = byId("dialog");
  var token = document.querySelector('meta[name="guard"]').content;
  var systemDark = matchMedia("(prefers-color-scheme: dark)");
  var pending = new Set;
  var marked = new Set;
  var pageSize = 25;
  function preference(key, value) {
    try {
      if (value)
        localStorage.setItem(key, value);
      return localStorage.getItem(key);
    } catch {
      return value;
    }
  }
  var desktop = new URLSearchParams(location.search);
  var modeOverride = preference("guard-theme") || (desktop.get("theme") === "dark" ? "dark" : null);
  var english = (preference("guard-lang") || desktop.get("lang") || "zh").startsWith("en");
  var tab = desktop.has("provider") ? "manual" : "monitor";
  var page = 0;
  var state;
  var draft;
  var baseline;
  var saving = false;
  var exporting = false;
  var lastSync = 0;
  var networkError = "";
  var generation = 0;
  var reading = false;
  var noticeTimer;
  var rowsByTarget = new Map;
  var targets = new Map;
  var visibleTargets = [];
  var filteredRows = [];
  var filters = {
    manual: { provider: desktop.get("provider") || "", query: "" },
    monitor: { query: "", provider: "", status: "", scope: "" },
    history: { query: "", target: "", status: "", trigger: "", from: "", to: "", range: "" },
    incidents: { query: "", scope: "" }
  };
  var scoring = () => t("仅通过 Dubias 官网的 API 模式评分，官网在本机浏览器后台运行。", "Scoring runs in your local browser in the background using only the Dubias website’s API mode.");
  var t = (zh, en) => english ? en : zh;
  var escapeHtml = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  var number = (n) => n == null ? "—" : n.toLocaleString("en-US");
  var percent = (n) => n == null ? "—" : `${+n.toFixed(2)}%`;
  var cost = (n) => n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 8 });
  function date(ms, short = false) {
    const d = new Date(ms);
    const iso = new Date(ms - d.getTimezoneOffset() * 60000).toISOString();
    return iso.slice(short ? 5 : 0, short ? 16 : 19).replace("T", " ");
  }
  function duration(ms) {
    const mins = Math.max(0, Math.floor(ms / 60000));
    const hours = Math.floor(mins / 60);
    if (!mins)
      return t("不足 1 分钟", "< 1 min");
    return (hours ? hours + t(" 小时 ", "h ") : "") + mins % 60 + t(" 分钟", "m");
  }
  var paths = {
    refresh: "M21 4v6h-6 M3 20v-6h6 M20.5 10a9 9 0 0 0-16.8-2 M3.5 14a9 9 0 0 0 16.8 2",
    sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
    moon: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z",
    sliders: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
    play: "M6 4v16l13-8Z",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
    cube: "m12 2 9 5v10l-9 5-9-5V7Z M3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
    pulse: "M2 12h5l3-9 4 18 3-9h5",
    alert: "M10.3 4a2 2 0 0 1 3.4 0L22 18a2 2 0 0 1-1.7 3H3.7A2 2 0 0 1 2 18Z M12 9v4m0 4h.01",
    gauge: "M3 19a10 10 0 1 1 18 0ZM12 14l5-5M13 14a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
    close: "m6 6 12 12M6 18 18 6",
    next: "m9 5 7 7-7 7",
    prev: "m15 5-7 7 7 7",
    history: "M3 4v6h6M3.3 10a9 9 0 1 1 1 7 M12 7v5l3 2",
    export: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    edit: "M4 16 16 4q2-2 4 0t0 4L8 20l-5 1Z M14 6l4 4",
    check: "m5 12 4 4L19 6",
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2"
  };
  function icon(name) {
    return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  }
  function button(action, label, glyph, value = "", style = "", disabled = false) {
    return `<button type="button" data-action="${action}" data-value="${escapeHtml(value)}" class="${style}"
    title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" ${disabled ? "disabled" : ""}>
    ${glyph ? icon(glyph) : ""}${style.includes("square") ? "" : escapeHtml(label)}</button>`;
  }
  var rendered = new WeakMap;
  function replace(node, html) {
    if (rendered.get(node) === html)
      return;
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && node.contains(active) ? active : null;
    const scroll = node.querySelector(".scroll")?.scrollLeft;
    node.innerHTML = html;
    rendered.set(node, html);
    if (scroll)
      node.querySelector(".scroll").scrollLeft = scroll;
    if (focused) {
      const match = Array.from(node.querySelectorAll("[data-action]")).find((item) => item.dataset.action === focused.dataset.action && item.dataset.value === focused.dataset.value);
      match?.focus({ preventScroll: true });
    }
  }
  function toast(message, error = false) {
    const box = byId("notice");
    box.textContent = message;
    box.classList.toggle("failure", error);
    box.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => box.hidden = true, error ? 8000 : 3500);
  }
  function statusNames() {
    return {
      ok: t("正常", "Match"),
      suspect: t("待确认", "Pending"),
      alert: t("疑似降智", "Suspected downgrade"),
      uncertain: t("待确认", "Inconclusive"),
      error: t("失败", "Error"),
      unsupported: t("暂不支持", "Unsupported"),
      idle: t("未检测", "Unchecked"),
      running: t("检测中", "Running")
    };
  }
  function badge(status) {
    return `<span class="badge ${status}">${statusNames()[status]}</span>`;
  }
  function triggers() {
    return { manual: t("手动", "Manual"), usage: t("使用触发", "On use"), timer: t("定时", "Scheduled") };
  }
  function theme() {
    const mode = modeOverride || (systemDark.matches ? "dark" : "light");
    document.documentElement.dataset.theme = mode;
    document.documentElement.lang = english ? "en" : "zh-CN";
    const product = t("模型哨兵", "Model Guard");
    document.title = "Magpie · " + product;
    byId("product").textContent = product;
    replace(byId("tools"), button("lang", t("EN", "中文"), undefined, "", "ghost") + button("theme", mode === "dark" ? t("浅色主题", "Light mode") : t("深色主题", "Dark mode"), mode === "dark" ? "sun" : "moon", "", "square ghost") + button("refresh", t("刷新", "Refresh"), "refresh", "", "square ghost"));
  }
  function dirty() {
    if (!baseline)
      return false;
    const { selected, aliases } = baseline;
    return draft.enabled !== baseline.enabled || draft.hours !== baseline.hours || draft.threshold !== baseline.threshold || draft.limit !== baseline.limit || selected.length !== draft.selected.length || selected.some((id) => !draft.selected.includes(id)) || Object.keys(aliases).length !== Object.keys(draft.aliases).length || Object.keys(aliases).some((id) => aliases[id] !== draft.aliases[id]);
  }
  function busy(id) {
    return pending.has(id) || state.running.includes(id) || !!state.progress?.[id] || cancelling.has(id);
  }
  function currentStatus(id) {
    return busy(id) ? "running" : unresolved.has(id) ? "alert" : rowsByTarget.get(id)?.[0]?.status || (targets.get(id)?.expected ? "idle" : "unsupported");
  }
  function eligible() {
    return state.targets.filter((item) => item.expected && draft.selected.includes(item.id) && !busy(item.id));
  }
  function renderHeader() {
    const tabs = { monitor: t("监控面板", "Overview"), manual: t("手动检测", "Manual"), history: t("检测记录", "History"), incidents: t("异常时段", "Incidents") };
    const open = state?.incidents.filter((i) => i.end == null).length || 0;
    replace(byId("tabs"), Object.entries(tabs).map(([key, label]) => `<button data-action="tab" data-value="${key}" aria-pressed="${tab === key}">${label}${key === "incidents" && open ? `<b>${open}</b>` : ""}</button>`).join(""));
    byId("warning").textContent = [networkError, state?.error].filter(Boolean).join(" · ");
    if (!state) {
      byId("heading").textContent = networkError ? t("无法加载数据", "Unable to load data") : t("正在连接…", "Connecting…");
      return;
    }
    const auto = state.settings.enabled;
    const active = new Set([...state.running, ...Object.keys(state.progress || {}), ...pending]).size;
    const monitor = tab === "monitor";
    const status = `<span class="badge ${auto ? "ok" : "idle"}">${auto ? t("自动监控中", "Auto on") : t("自动监控已关", "Auto off")}</span>`;
    const actions = monitor ? button("settings", t("监控设置", "Settings"), "sliders", "", "", saving) + button("batch", t("检测所选", "Check selected"), "play", "", "primary", !eligible().length || saving) : "";
    replace(byId("heading"), `<div><div class="actions"><h1>${monitor ? t("模型监控", "Model monitoring") : tabs[tab]}</h1>
    ${monitor ? status : ""}${active ? `<span class="badge running">${active} ${t("检测中", "running")}</span>` : ""}</div>
    <small>${scoring()}</small></div><div class="actions">${actions}</div>`);
    const metrics = byId("metrics");
    metrics.hidden = !monitor;
    if (monitor) {
      const recent = state.rows.filter((r) => r.time >= Date.now() - 86400000);
      const selected = state.targets.filter((item) => draft.selected.includes(item.id)).length;
      const metric = (name, label, value, extra, hint) => `<div class="metric"><div>${icon(name)}${label}</div><strong>${number(value)}</strong><small>${extra}</small>${hint}</div>`;
      const track = (used, total) => `<progress max="${Math.max(1, total)}" value="${used}"></progress>`;
      replace(metrics, metric("cube", t("已选模型", "Selected models"), selected, "/ " + state.targets.length, track(selected, state.targets.length)) + metric("pulse", t("近 24 小时检测", "Checks · 24h"), recent.length, "", `<div class="segments">${["ok", "suspect", "alert", "uncertain", "error"].map((key) => {
        const count = recent.filter((row) => row.status === key).length;
        return count ? `<i class="${key}" title="${statusNames()[key]} · ${count}" data-count="${count}"></i>` : "";
      }).join("")}</div>`) + metric("alert", t("持续异常", "Open incidents"), open, "", button("tab", t("查看时段", "View incidents"), "next", "incidents", "link reverse")) + metric("gauge", t("今日请求", "Requests today"), state.used, "/ " + number(state.limit), track(state.used, state.limit)));
      for (const bar of metrics.querySelectorAll("[data-count]"))
        bar.style.flexGrow = bar.dataset.count;
    }
    byId("changes").hidden = !dirty() || tab === "manual";
    replace(byId("changes"), `<strong>${t("设置尚未保存", "Unsaved settings")}</strong>` + button("discard", t("撤销", "Discard"), undefined, "", "", saving) + button("save", saving ? t("保存中…", "Saving…") : t("保存设置", "Save settings"), "check", "", "primary", saving));
    byId("sync").textContent = t("最近同步 ", "Last sync ") + date(lastSync).slice(11) + t("  ·  自动刷新", "  ·  Auto-refresh");
  }
  function option(value, label, selected) {
    return `<option value="${escapeHtml(value)}" ${selected === value ? "selected" : ""}>${escapeHtml(label)}</option>`;
  }
  function renderFilters() {
    if (tab === "manual")
      return manualFilters();
    const f = filters[tab];
    const search = t("搜索模型或供应商", "Search model or provider");
    const select = (key, label, choices) => `<select aria-label="${label}" data-filter="${key}">${option("", label, f[key])}${Object.entries(choices).map(([value, text]) => option(value, text, f[key])).join("")}</select>`;
    let html = `<label class="search">${icon("search")}<input type="search" data-filter="query" aria-label="${search}"
    placeholder="${search}" value="${escapeHtml(f.query)}"></label>`;
    const { idle, running, unsupported, ...statuses } = statusNames();
    statuses.suspect = t("待确认（疑似不符）", "Pending mismatch");
    statuses.uncertain = t("待确认（证据不足）", "Inconclusive");
    if (tab === "monitor") {
      const providers = Object.fromEntries(state.targets.map((item) => [item.provider, item.name]));
      html += select("provider", t("全部供应商", "All providers"), providers) + select("scope", t("全部模型", "All models"), { selected: t("已选", "Selected"), unselected: t("未选", "Unselected"), missing: t("暂不支持", "Unsupported") }) + select("status", t("全部状态", "All statuses"), { ...statuses, idle, running, unsupported });
    } else if (tab === "history") {
      const ids = new Set([...targets.keys(), ...rowsByTarget.keys(), f.target].filter(Boolean));
      html += select("target", t("全部模型", "All models"), Object.fromEntries([...ids].map((id) => [id, id]))) + select("status", t("全部状态", "All statuses"), statuses) + select("trigger", t("全部触发方式", "All triggers"), triggers()) + `<div class="dates"><input type="date" aria-label="${t("开始日期", "From")}" data-filter="from" value="${f.from}">
        – <input type="date" aria-label="${t("结束日期", "To")}" data-filter="to" value="${f.to}"></div>`;
    } else {
      html += select("scope", t("全部时段", "All periods"), { open: t("持续中", "Ongoing"), ended: t("已结束", "Ended") });
    }
    byId("filters").innerHTML = html + button("reset", t("重置", "Reset"), undefined, "", "ghost");
  }
  function matches(query, ...text) {
    return text.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  }
  function reference(target) {
    const alias = draft.aliases[target.id];
    if (alias)
      return state.bank.includes(alias) ? alias : "";
    if (baseline.aliases[target.id])
      return t("自动匹配", "Auto");
    return target.expected;
  }
  function identity(id) {
    const target = targets.get(id);
    const brand = target?.brand || "";
    const model = target?.model || id.slice(id.indexOf("/") + 1);
    const name = target?.name || id.split("/")[0];
    const tone = ["OpenAI", "Anthropic", "Google", "DeepSeek", "Qwen"].indexOf(brand) + 1;
    return `<div class="identity" title="${escapeHtml(id)}"><span class="avatar tone${tone}">${escapeHtml((brand || model)[0]?.toUpperCase() || "?")}</span>
    <div><strong>${escapeHtml(model)}</strong><small>${escapeHtml(name)}${brand && name !== brand ? " · " + escapeHtml(brand) : ""}</small></div></div>`;
  }
  function checkbox(action, id, checked, label, disabled = false) {
    return `<input aria-label="${escapeHtml(label)}" data-action="${action}" data-value="${escapeHtml(id)}" type="checkbox"
    ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}>`;
  }
  function trend(rows) {
    const bars = rows.slice(0, 16).reverse().map((row) => `<button data-action="detail" data-value="${row.id}" class="${row.status}" title="${date(row.time)} · ${statusNames()[row.status]}"
      aria-label="${date(row.time)} · ${statusNames()[row.status]}"></button>`);
    return `<div class="trend">${"<i></i>".repeat(16 - bars.length)}${bars.join("")}</div>`;
  }
  function prediction(row) {
    const top = row?.rounds.at(-1)?.top[0];
    return top ? `<strong>${escapeHtml(top.model)}</strong><small>${percent(top.confidence)}</small>` : "—";
  }
  function targetLine(item) {
    const { id } = item;
    const rows = rowsByTarget.get(id) || [];
    const expected = reference(item);
    const alias = draft.aliases[id] || "";
    const mapping = button("alias", expected || t("暂不支持", "Unsupported"), "edit", id, "link reverse alias" + (expected ? "" : " missing"), saving);
    return `<tr><td>${checkbox("select", id, draft.selected.includes(id), id, saving)}</td>
    <td>${identity(id)}</td><td>${mapping}${alias ? `<small>${expected ? t("自定义", "Custom") : escapeHtml(alias)}</small>` : ""}</td>
    <td>${badge(currentStatus(id))}${unresolved.has(id) ? `<small class="unresolved">${t("未恢复", "Unresolved")}</small>` : ""}</td><td>${prediction(rows[0])}</td>
    <td>${trend(rows)}<small>${rows.length ? date(rows[0].time, true) : "—"}</small></td>
    <td><div class="actions">${button("check", t("检测", "Check"), "play", id, "compact", busy(id) || saving || !item.expected)}
      ${button("records", t("检测记录", "History"), "history", id, "ghost square")}</div></td></tr>`;
  }
  function sum(row, key) {
    if (!row.rounds.length || row.rounds.some((round) => round[key] == null))
      return null;
    return row.rounds.reduce((total, round) => total + round[key], 0);
  }
  function historyLine(row) {
    return `<tr><td>${checkbox("mark", row.id, marked.has(row.id), "#" + row.id)}</td>
    <td>${button("detail", date(row.time), undefined, row.id, "link")}<small>${triggers()[row.trigger]} · #${row.id}</small></td>
    <td>${identity(row.target)}</td><td>${escapeHtml(row.expected || "—")}</td><td>${badge(row.status)}</td>
    <td>${prediction(row)}</td><td>${number(sum(row, "tokens"))}<small>${t("费用", "Cost")} ${cost(sum(row, "cost"))}</small></td>
    <td>${button("detail", t("详情", "Details"), "next", row.id, "link reverse")}</td></tr>`;
  }
  function incidentLine(incident) {
    const { target, model, start, end, count } = incident;
    const status = end == null ? t("持续中", "Ongoing") : t("已结束", "Ended");
    return `<tr><td>${identity(target)}</td><td>${escapeHtml(model || "—")}</td>
    <td><span class="badge ${end == null ? "alert" : "idle"}">${status}</span></td>
    <td>${date(start)}</td><td>${end == null ? "—" : date(end)}</td>
    <td>${duration((end ?? Date.now()) - start)}</td><td>${count}</td>
    <td>${button("period", t("记录", "Records"), "next", state.incidents.indexOf(incident), "link reverse")}</td></tr>`;
  }
  var period;
  var groups = new Map;
  var unresolved = new Set;
  function estimate(hours = draft.hours, limit = draft.limit, enabled = draft.enabled) {
    const models = state.targets.filter((item) => draft.selected.includes(item.id) && reference(item)).length;
    const rounds = Math.ceil(24 / hours);
    const cap = limit ? Math.floor(limit / 3) : rounds * 2;
    const base = Math.min(rounds, cap) * models * 3;
    const maximum = Math.min(rounds * 2, cap) * models * 3;
    const label = t("每日预计请求数", "Estimated requests/day");
    if (!(hours >= 0.25 && hours <= 720 && limit >= 0))
      return label + " —";
    const forecast = number(base) + t("，含复检最多 ", " · up to ") + number(maximum) + t(" 次", " with retries");
    return label + " " + (enabled ? forecast : t("0（开启后 ", "0 (if enabled ") + forecast + t("）", ")"));
  }
  function renderPicker() {
    const picker = byId("picker");
    picker.hidden = tab !== "monitor" || !state.targets.length;
    if (picker.hidden)
      return;
    const expanded = new Set(Array.from(picker.querySelectorAll("details[open]"), (node) => node.dataset.key));
    const selected = new Set(draft.selected);
    groups.clear();
    function branch(items, level) {
      const buckets = new Map;
      for (const item of items) {
        const key = item[level];
        if (!buckets.has(key))
          buckets.set(key, []);
        buckets.get(key).push(item);
      }
      return [...buckets].map(([key, members]) => {
        const group = JSON.stringify([members[0].provider, level, key]);
        const name = level === "provider" ? members[0].name : key;
        const ids = members.map((item) => item.id);
        groups.set(group, ids);
        const count = ids.filter((id) => selected.has(id)).length;
        const children = level === "provider" ? branch(members, "brand") : members.map((item) => `<label>${checkbox("leaf", item.id, selected.has(item.id), item.id, saving)}${escapeHtml(item.model)}
          ${reference(item) ? "" : `<small>${t("暂不支持", "Unsupported")}</small>`}</label>`).join("");
        return `<details data-key="${escapeHtml(group)}" ${expanded.has(group) ? "open" : ""}>
        <summary>${icon("next")}${checkbox("group", group, count === ids.length, name, saving)}
          ${escapeHtml(name)} <small>${count} / ${ids.length}</small></summary>${children}</details>`;
      }).join("");
    }
    replace(picker, `<div class="line"><strong>${t("供应商 / 品牌 / 模型", "Provider / Brand / Model")}</strong>
    <span>${estimate()}</span></div>${branch(state.targets, "provider")}`);
    for (const box of picker.querySelectorAll("input[data-action=group]")) {
      const ids = groups.get(box.dataset.value);
      box.indeterminate = !box.checked && ids.some((id) => selected.has(id));
    }
  }
  function historyStats(rows) {
    const f = filters.history;
    const ranges = [["24", "24h"], ["168", "7d"], ["720", "30d"], ["", t("全部", "All")]];
    const buttons = ranges.map(([key, label]) => button("range", label, undefined, key, !period && !f.from && !f.to && key === f.range ? "compact primary" : "compact")).join("");
    const successful = rows.filter((row) => row.status !== "error").length;
    const alerts = rows.filter((row) => row.status === "alert").length;
    const ratio = (value, total) => total ? percent(value * 100 / total) : "—";
    let streak = t("请选择单个模型", "Select one model");
    if (f.target || rows.length && rows.every((row) => row.target === rows[0].target)) {
      let count = 0;
      while (count < rows.length && rows[count].status === "ok" && rows[count].expected === rows[0].expected)
        count++;
      streak = count > 1 ? duration(rows[0].time - rows[count - 1].time) : count ? t("仅 1 次记录", "One check") : "—";
    }
    return `<div class="stats"><div class="actions">${buttons}</div>
    <span>${t("异常率", "Anomaly rate")} <b>${ratio(alerts, successful)}</b></span>
    <span>${t("检测成功率", "Check success")} <b>${ratio(successful, rows.length)}</b></span>
    <span>${t("连续正常时长", "Match streak")} <b>${streak}</b></span></div>
    <small class="formula">${t("异常率按疑似降智次数占成功检测次数计算。连续时长截至区间内最后一次检测，统计不受状态筛选影响。", "Anomalies per successful check. Streak ends at the last check in range. Status filters only affect the table.")}</small>`;
  }
  var manualTargets = new Set;
  var accountChoices = new Map;
  var lastManualId = new Map;
  var failedChecks = new Map;
  var cancelling = new Set;
  var workbenchJobs = new Set;
  var requestedStops = new Set;
  var headerNames = [
    "user-agent",
    "accept-language",
    "x-client-name",
    "x-client-version",
    "x-app-name",
    "originator",
    "anthropic-beta",
    "x-stainless-lang",
    "x-stainless-os"
  ];
  var headerText = "";
  var preset = "";
  var submitting = false;
  var visibleManual = [];
  function presets() {
    return [
      ["", t("默认请求头", "Default headers"), ""],
      ["magpie", "Magpie", `x-app-name: Magpie
x-client-name: Magpie`],
      ["zh", t("简体中文", "Chinese"), "accept-language: zh-CN,zh;q=0.9"],
      ["en", t("美式英语", "English (US)"), "accept-language: en-US,en;q=0.9"],
      ["custom", t("自定义", "Custom"), headerText]
    ];
  }
  function parseHeaders() {
    const values = {};
    for (const line of headerText.split(/\r?\n/)) {
      if (!line.trim())
        continue;
      const colon = line.indexOf(":");
      const key = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (colon < 1 || !headerNames.includes(key) || !/^[\x20-\x7e]{1,256}$/.test(value) || key in values) {
        throw new Error(t("请使用允许的请求头，每项仅一次，值为 1–256 个可打印 ASCII 字符", "Use allowed headers once each with 1–256 printable ASCII characters"));
      }
      values[key] = value;
    }
    return values;
  }
  function manualFilters() {
    const f = filters.manual;
    const providers = new Map(state.targets.map((item) => [item.provider, item.name]));
    if (f.provider && !providers.has(f.provider))
      providers.set(f.provider, f.provider);
    const search = t("搜索供应商、品牌或模型", "Find provider, brand or model");
    const all = t("全部供应商", "All providers");
    replace(byId("manualFilters"), `<h2>${t("选择模型", "Select models")}</h2>
    <select data-filter="provider" aria-label="${all}">${option("", all, f.provider)}
    ${[...providers].map(([id, name]) => option(id, name, f.provider)).join("")}</select>
    <label class="search">${icon("search")}<input type="search" data-filter="query" aria-label="${search}"
      placeholder="${search}" value="${escapeHtml(f.query)}"></label>`);
    const editor = byId("headerEditor");
    if (editor.lang === document.documentElement.lang)
      return;
    editor.lang = document.documentElement.lang;
    const headers = t("请求头", "Request headers");
    editor.innerHTML = `<div class="line"><label for="requestHeaders">${headers}</label>
    <select id="preset" aria-label="${t("请求头预设", "Header preset")}">
    ${presets().map(([id, name]) => option(id, name, preset)).join("")}</select></div>
    <textarea id="requestHeaders" rows="3" spellcheck="false" autocomplete="off"
      placeholder="${t("每行一项，例如", "One per line, e.g.")} x-client-name: Magpie">${escapeHtml(headerText)}</textarea>
    <details><summary>${t("允许的请求头", "Allowed headers")}</summary>${headerNames.join(" · ")}</details>`;
  }
  function renderCatalog() {
    const f = filters.manual;
    visibleManual = state.targets.filter((item) => (!f.provider || f.provider === item.provider) && matches(f.query, item.name, item.id, item.brand, item.expected));
    const selectable = visibleManual.filter((item) => item.expected);
    const all = selectable.length > 0 && selectable.every((item) => manualTargets.has(item.id));
    const label = t("选择筛选结果", "Select filtered");
    const list = visibleManual.map((item) => `<label>${checkbox("manualPick", item.id, manualTargets.has(item.id), item.id, !item.expected || manualTargets.has(item.id) && busy(item.id))}
    ${identity(item.id)}${!item.expected ? badge("unsupported") : busy(item.id) ? badge("running") : ""}</label>`).join("");
    replace(byId("catalog"), `<label class="bulk">${checkbox("manualAll", "", all, label, !selectable.length)}
    ${label} · ${selectable.length}</label><div class="scroll">${list || `<p>${t("没有匹配模型", "No matching models")}</p>`}</div>`);
    const box = byId("catalog").querySelector("input");
    box.indeterminate = !all && visibleManual.some((item) => manualTargets.has(item.id));
  }
  function providerAccounts(provider) {
    const choices = state.accounts?.[provider];
    return Array.isArray(choices) ? choices : [];
  }
  function renderAccounts(ids) {
    const providers = new Map;
    if (filters.manual.provider)
      providers.set(filters.manual.provider, filters.manual.provider);
    for (const id of ids) {
      const item = targets.get(id);
      if (item)
        providers.set(item.provider, item.name);
    }
    const choices = [...providers].map(([provider, name]) => {
      const accounts = providerAccounts(provider);
      const selected = accountChoices.get(provider) || "";
      const missing = selected && !accounts.some((item) => item.id === selected);
      const unavailable = t("账号已失效，请重选", "Account unavailable · reselect");
      return `<label>${escapeHtml(name)}<select data-account="${escapeHtml(provider)}">
      ${option("", t("默认账号", "Default account"), selected)}
      ${missing ? option(selected, unavailable, selected) : ""}
      ${accounts.map((item) => option(item.id, item.label, selected)).join("")}</select></label>`;
    });
    replace(byId("accounts"), `<h2>${t("检测账号", "Accounts")}</h2>${choices.join("") || `<p>${t("选择供应商或模型后可指定账号", "Choose a provider or model to select an account.")}</p>`}`);
  }
  function routeInfo(round) {
    const info = (value) => escapeHtml(typeof value === "string" ? value || "—" : value == null ? "—" : JSON.stringify(value));
    return `<small>${t("实际路由", "Actual route")}　${info(round.route)}</small>
    <small>${t("账号", "Account")}　${info(round.account)}</small>`;
  }
  function wasCancelled(row) {
    return row.rounds.some((round) => round.cancelled);
  }
  function resultFor(id) {
    const row = rowsByTarget.get(id)?.find((row) => row.trigger === "manual");
    if (busy(id) || failedChecks.has(id) || row?.id === lastManualId.get(id))
      return;
    return row;
  }
  function sampleProgress(id) {
    const progress = state.progress?.[id];
    const stage = cancelling.has(id) ? "cancelling" : progress?.stage || (pending.has(id) ? "queued" : "loading");
    const names = {
      queued: t("排队中", "Queued"),
      loading: t("加载中", "Loading"),
      sampling: t("采样中", "Sampling"),
      scoring: t("评分中", "Scoring"),
      cancelling: t("取消中", "Cancelling")
    };
    const count = stage === "scoring" ? 3 : Math.min(3, Math.max(0, progress?.samples || 0));
    return `<div class="line"><span>${names[stage] || t("检测中", "Running")} · ${count}/3</span>
    ${button("stopManual", t("取消", "Cancel"), "close", id, "compact", stage === "cancelling" || !workbenchJobs.has(id))}</div>
    <progress value="${count}" max="3"></progress>`;
  }
  function comparisonCard(id) {
    const row = resultFor(id);
    const failure = failedChecks.get(id);
    let content = `<p>${t("暂无手动检测结果", "No manual result yet")}</p>`;
    if (busy(id))
      content = sampleProgress(id);
    else if (failure)
      content = `<p class="error-text">${escapeHtml(failure)}</p>`;
    else if (requestedStops.has(id) && !row)
      content = `<p>${t("已取消", "Cancelled")}</p>`;
    else if (row) {
      const status = wasCancelled(row) ? t("已取消", "Cancelled") : badge(row.status);
      content = `<div class="line">${status}<small>${date(row.time)}</small></div>
      <small>${t("参考模型", "Reference")}　${escapeHtml(row.expected || "—")}</small>
      ${row.rounds.map(roundDetails).join("")}
      ${button("copyResult", t("复制 JSON", "Copy JSON"), undefined, id, "compact")}`;
    }
    return `<article class="panel"><div class="line">${identity(id)}
    ${button("removeManual", t("移除", "Remove"), "close", id, "square ghost", busy(id))}</div>${content}</article>`;
  }
  function renderWorkbench() {
    const ids = [...manualTargets];
    renderCatalog();
    renderAccounts(ids);
    const ready = ids.filter((id) => targets.get(id)?.expected && !busy(id));
    const active = ids.filter((id) => busy(id) && workbenchJobs.has(id));
    const results = ids.filter(resultFor);
    replace(byId("runControls"), `<strong>${t("已选", "Selected")} ${ids.length}</strong><div class="actions">
    ${button("clearManual", t("清空", "Clear"), undefined, "", "ghost", !ids.length || active.length === ids.length)}
    ${results.length ? button("copyAll", t("复制全部 JSON", "Copy all JSON")) : ""}
    ${active.length ? button("cancelBatch", t("取消全部", "Cancel all"), undefined, "", "", active.every((id) => cancelling.has(id))) : ""}
    ${button("runManual", t("开始检测", "Run checks") + " (" + ready.length + ")", "play", "", "primary", !ready.length || submitting)}
    </div>`);
    replace(byId("comparison"), ids.length ? `<h2>${t("候选排名 · 最近手动检测", "Candidate rankings · Latest manual checks")}</h2>
    <div class="cards scroll">${ids.map(comparisonCard).join("")}</div>` : `<div class="panel empty">${icon("pulse")}${t("选择多个模型，并排比较候选排名", "Select models to compare candidate rankings")}</div>`);
  }
  async function runManual() {
    if (submitting)
      return;
    const ids = [...manualTargets].filter((id) => targets.get(id)?.expected && !busy(id));
    let headers;
    try {
      headers = parseHeaders();
    } catch (error) {
      toast(errorMessage(error), true);
      byId("requestHeaders").focus();
      return;
    }
    const jobs = [];
    for (const target of ids) {
      const { provider, name } = targets.get(target);
      const account = accountChoices.get(provider);
      if (account && !providerAccounts(provider).some((item) => item.id === account)) {
        toast(name + t(" · 请重新选择账号", " · Select an available account"), true);
        return;
      }
      const options = { account, headers: Object.keys(headers).length ? headers : undefined };
      jobs.push({ action: "check", target, options: account || options.headers ? options : undefined });
    }
    byId("notice").hidden = true;
    submitting = true;
    for (const target of ids) {
      lastManualId.set(target, rowsByTarget.get(target)?.find((row) => row.trigger === "manual")?.id ?? -1);
      failedChecks.delete(target);
      requestedStops.delete(target);
      workbenchJobs.add(target);
      pending.add(target);
    }
    render();
    try {
      for (const job of jobs) {
        const target = job.target;
        try {
          if (cancelling.has(target)) {
            requestedStops.add(target);
            continue;
          }
          await api(job);
          if (cancelling.has(target)) {
            await api({ action: "cancel", target });
            requestedStops.add(target);
          }
        } catch (error) {
          failedChecks.set(target, errorMessage(error));
          workbenchJobs.delete(target);
        } finally {
          pending.delete(target);
          cancelling.delete(target);
        }
      }
    } finally {
      submitting = false;
      await refresh(true);
    }
  }
  async function cancelManual(ids) {
    const active = ids.filter((id) => busy(id) && workbenchJobs.has(id) && !cancelling.has(id));
    active.forEach((id) => cancelling.add(id));
    render();
    for (const target of active) {
      if (pending.has(target))
        continue;
      try {
        await api({ action: "cancel", target });
        requestedStops.add(target);
        lastManualId.set(target, rowsByTarget.get(target)?.find((row) => row.trigger === "manual")?.id ?? -1);
      } catch (error) {
        toast(errorMessage(error), true);
      } finally {
        cancelling.delete(target);
      }
    }
    await refresh(true);
  }
  async function copyResults(id) {
    const rows = [...manualTargets].map(resultFor).filter((row) => !!row);
    const data = id ? rows.find((row) => row.target === id) : rows;
    if (!data)
      return;
    const json = JSON.stringify(data, null, 2);
    try {
      if (window.self !== window.top && !document.featurePolicy?.allowsFeature("clipboard-write")) {
        throw new Error("Clipboard permission unavailable");
      }
      await navigator.clipboard.writeText(json);
    } catch {
      modal(t("复制 JSON", "Copy JSON"), `<textarea readonly id="jsonOutput" rows="12">${escapeHtml(json)}</textarea>`, true);
      const output = byId("jsonOutput");
      output.select();
      try {
        if (!document.execCommand("copy"))
          return;
      } catch {
        return;
      }
      dialog.close();
    }
    toast(t("已复制 JSON", "JSON copied"));
  }
  function renderResults() {
    if (!state)
      return;
    unresolved = new Set(state.incidents.filter((item) => item.end == null).map((item) => item.target));
    renderPicker();
    byId("workbench").hidden = tab !== "manual";
    byId("panel").hidden = tab === "manual";
    if (tab === "manual")
      return renderWorkbench();
    let headers, lines, total;
    let extra = "";
    let partial = false;
    const start = page * pageSize;
    const model = t("模型 / 供应商", "Model / Provider");
    const expected = t("参考模型", "Reference");
    const result = t("末轮识别结果", "Last round · Top 1");
    const status = t("状态", "Status");
    const all = t("选择全部筛选结果", "Select all filtered");
    if (tab === "monitor") {
      const f = filters.monitor;
      visibleTargets = state.targets.filter((item) => (!f.provider || item.provider === f.provider) && (!f.status || currentStatus(item.id) === f.status) && (!f.scope || (f.scope === "missing" ? !reference(item) : draft.selected.includes(item.id) === (f.scope === "selected"))) && matches(f.query, item.id, item.name, item.brand, reference(item)));
      visibleTargets.sort((a, b) => Number(unresolved.has(b.id)) - Number(unresolved.has(a.id)));
      total = visibleTargets.length;
      const count = visibleTargets.filter((item) => draft.selected.includes(item.id)).length;
      partial = count > 0 && count < total;
      headers = [checkbox("selectAll", "", total > 0 && count === total, all, saving), model, expected, status, result, t("最近 16 次", "Last 16 checks"), t("操作", "Actions")];
      lines = visibleTargets.slice(start, start + pageSize).map(targetLine);
    } else if (tab === "history") {
      const f = filters.history;
      const from = f.range ? Date.now() - Number(f.range) * 3600000 : f.from ? Date.parse(f.from + "T00:00:00") : 0;
      const to = f.to ? Date.parse(f.to + "T23:59:59.999") : Infinity;
      const windowRows = state.rows.filter((row) => (!f.target || row.target === f.target) && (!f.trigger || row.trigger === f.trigger) && row.time >= from && row.time <= to && (!period || row.time >= period.start && row.time <= (period.end ?? Infinity)) && matches(f.query, row.target, targets.get(row.target)?.name || "", row.expected, ...row.rounds.flatMap((r) => [...r.served, ...r.top.map((p) => p.model)])));
      filteredRows = windowRows.filter((row) => !f.status || row.status === f.status);
      total = filteredRows.length;
      const count = filteredRows.filter((row) => marked.has(row.id)).length;
      partial = count > 0 && count < total;
      headers = [checkbox("markAll", "", total > 0 && count === total, all), t("时间 / 触发", "Time / Trigger"), model, expected, status, result, "Tokens", ""];
      lines = filteredRows.slice(start, start + pageSize).map(historyLine);
      const scope = count ? t("导出已选", "Export selected") : t("导出筛选结果", "Export filtered");
      extra = historyStats(windowRows) + `<div class="exports">${period ? button("unpin", date(period.start) + " – " + (period.end == null ? t("至今", "Now") : date(period.end)), "close", "", "compact") : ""}
      <span>${scope} (${count || total})</span>${button("export", "CSV", "export", "csv", "compact", exporting || !total)}
      ${button("export", "JSON", "export", "json", "compact", exporting || !total)}</div>`;
    } else {
      const f = filters.incidents;
      const items = state.incidents.filter((i) => (!f.scope || i.end == null === (f.scope === "open")) && matches(f.query, i.target, targets.get(i.target)?.name || "", i.model));
      headers = [model, t("异常模型", "Model detected"), status, t("开始", "Start"), t("结束", "End"), t("持续时间", "Duration"), t("次数", "Count"), ""];
      total = items.length;
      lines = items.slice(start, start + pageSize).map(incidentLine);
    }
    if (page && start >= total) {
      page = Math.max(0, Math.ceil(total / pageSize) - 1);
      return renderResults();
    }
    const empty = tab === "monitor" && !state.targets.length ? t("暂无可用模型", "No available models") : tab === "incidents" && !state.incidents.length ? t("暂无异常时段", "No incidents") : t("暂无匹配记录", "No matching records");
    const table = `<div class="scroll"><table class="${tab}"><thead><tr>${headers.map((label) => `<th>${label}</th>`).join("")}</tr></thead>
    <tbody>${lines.join("")}</tbody></table></div>`;
    replace(byId("results"), extra + (total ? table : `<div class="empty">${icon("search")}${empty}</div>`));
    const master = document.querySelector("th input");
    if (master)
      master.indeterminate = partial;
    const tableNode = byId("results").querySelector("table");
    if (tableNode && !tableNode.hasAttribute("data-labeled")) {
      tableNode.setAttribute("data-labeled", "");
      if (master)
        master.parentElement.dataset.label = all;
      for (const cell of tableNode.querySelectorAll("td")) {
        if (!cell.querySelector("input, .identity, .actions, .badge, [data-action=period]")) {
          cell.dataset.label = headers[cell.cellIndex];
        }
      }
    }
    const pages = Math.max(1, Math.ceil(total / pageSize));
    replace(byId("pager"), `<span>${t("共 " + total + " 项", total + " items")}</span><div class="actions">
    ${button("prev", t("上一页", "Previous"), "prev", "", "square", page === 0)}${page + 1} / ${pages}
    ${button("next", t("下一页", "Next"), "next", "", "square", page + 1 >= pages)}</div>`);
  }
  function render() {
    renderHeader();
    renderResults();
  }
  function modal(title, body, wide = false) {
    dialog.classList.toggle("wide", wide);
    dialog.innerHTML = `<div class="line"><h2 id="dialog-title">${escapeHtml(title)}</h2>
    ${button("close", t("关闭", "Close"), "close", "", "square ghost")}</div>${body}`;
    if (!dialog.open)
      dialog.showModal();
  }
  function formActions(label) {
    return `<div class="actions end">${button("close", t("取消", "Cancel"))}${button("apply", label, undefined, "", "primary")}</div>`;
  }
  function settings() {
    const field = (key, title, hint, min, max) => `<label class="field"><span>${title}<small>${hint}</small></span><input name="${key}" type="number"
      required min="${min}" max="${max}" step="${key === "limit" ? 1 : "any"}" value="${draft[key]}"></label>`;
    modal(t("监控设置", "Monitoring settings"), `<form id="settings">
    <label class="field">${t("自动监控已选模型", "Monitor selected models automatically")}
      <input type="checkbox" role="switch" name="enabled" ${draft.enabled ? "checked" : ""}></label>
    ${field("hours", t("检测间隔（小时）", "Check interval (hours)"), "0.25 – 720", 0.25, 720)}
    ${field("threshold", t("置信度阈值 (%)", "Confidence threshold (%)"), t("低于阈值时标记为待确认", "Lower scores are marked uncertain"), 0, 100)}
    ${field("limit", t("每个模型每日请求上限", "Daily requests per model"), t("0 随间隔自动计算，默认 48 次", "0 scales with interval · default 48"), 0, Number.MAX_SAFE_INTEGER)}
    <p id="forecast">${estimate()}</p><p>${scoring()}</p>${formActions(t("保存设置", "Save settings"))}</form>`);
  }
  function aliasDialog(id) {
    const target = targets.get(id);
    const current = draft.aliases[id] || "";
    modal(t("映射参考模型", "Map reference model"), `<form id="alias" data-id="${escapeHtml(id)}">
    ${identity(id)}<p>${escapeHtml(id)}</p>
    <input type="search" id="find" placeholder="${t("搜索参考库", "Search reference bank")}">
    <select size="8" name="model" aria-label="${t("参考模型", "Reference model")}">
      ${option("", t("自动匹配", "Auto match"), current)}
      ${[...new Set([current, ...state.bank])].filter(Boolean).map((value) => option(value, value, current)).join("")}
    </select>${formActions(t("应用", "Apply"))}</form>`);
  }
  function roundDetails(round, index) {
    const stats = [
      t("请求 ", "Requests ") + round.requests,
      "Tokens " + number(round.tokens),
      t("费用 ", "Cost ") + cost(round.cost),
      number(round.ms) + " ms"
    ];
    return `<section class="round"><h3>${t("第 " + (index + 1) + " 轮", "Round " + (index + 1))}</h3>
    <small>${stats.join("　·　")}</small><p>${t("服务端返回", "Served")}　${escapeHtml(round.served.join(", ") || "—")}</p>
    ${routeInfo(round)}
    ${round.error ? `<p class="error-text">${escapeHtml(round.error)}</p>` : ""}
    ${round.top.map((item, rank) => `<div class="score"><span><b>${rank + 1}</b> ${escapeHtml(item.model)}</span>
      ${item.confidence == null ? "<span></span>" : `<progress value="${item.confidence}" max="100"></progress>`}
      <strong>${percent(item.confidence)}</strong></div>`).join("")}</section>`;
  }
  function details(id) {
    const row = state.rows.find((r) => r.id === id);
    if (!row)
      return;
    modal(t("检测详情", "Check details") + " #" + id, `<div class="line">${identity(row.target)}${wasCancelled(row) ? t("已取消", "Cancelled") : badge(row.status)}</div>
    <p>${date(row.time)} · ${triggers()[row.trigger]} · ${escapeHtml(row.target)}</p>
    <p>${t("参考模型", "Reference")}　<strong>${escapeHtml(row.expected || "—")}</strong></p>
    ${row.rounds.map(roundDetails).join("")}
    <small>${t("版本", "Version")} ${escapeHtml(row.version)} · ${t("参考库", "Bank")} ${escapeHtml(row.bank)}</small>
    <small>${scoring()}</small>`, true);
  }
  async function api(payload) {
    let response;
    try {
      response = await fetch("./api", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Guard": token },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000)
      });
    } catch (error) {
      if (payload.action === "state")
        throw new Error(t("与本机模型哨兵暂时断开，正在重连…", "Reconnecting to the local Model Guard service…"));
      throw new Error(t("本机连接中断，请在连接恢复后核对操作结果。", "Connection lost. Check the result after reconnecting."));
    }
    if (response.status === 403) {
      if (payload.action === "state" && !saving && !exporting && !pending.size && (!state || !dirty()) && !dialog.open && Date.now() - Number(desktop.get("renewed")) > 60000) {
        desktop.set("renewed", String(Date.now()));
        location.replace(location.pathname + "?" + desktop.toString());
      }
      throw new Error(t("本机服务已重新启动，请重新打开模型哨兵。", "Local session expired. Reopen Model Guard."));
    }
    const body = await response.json();
    if (!response.ok)
      throw new Error(body.error || "HTTP " + response.status);
    return body;
  }
  function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
  }
  function resetDraft() {
    baseline = structuredClone(state.settings);
    baseline.selected = [
      ...baseline.selected.filter((id) => !targets.has(id)),
      ...state.targets.filter((item) => item.selected).map((item) => item.id)
    ];
    draft = structuredClone(baseline);
  }
  async function refresh(force = false) {
    if (!force && (reading || document.hidden || saving))
      return;
    reading = true;
    const request = ++generation;
    byId("tools").classList.add("reading");
    try {
      const next = await api({ action: "state" });
      if (request !== generation)
        return;
      const first = !state;
      const updateFilters = first || next.targets.some((item) => targets.get(item.id)?.name !== item.name) || next.targets.length !== targets.size || next.rows.some((row) => !rowsByTarget.has(row.target) && !targets.has(row.target));
      state = next;
      for (const id of workbenchJobs) {
        if (!submitting && !busy(id))
          workbenchJobs.delete(id);
      }
      targets = new Map(next.targets.map((target) => [target.id, target]));
      rowsByTarget = new Map;
      for (const row of next.rows) {
        if (!rowsByTarget.has(row.target))
          rowsByTarget.set(row.target, []);
        rowsByTarget.get(row.target).push(row);
      }
      if (first || !dirty() && !dialog.querySelector("form") && !saving)
        resetDraft();
      byId("panel").hidden = false;
      if (updateFilters)
        renderFilters();
      lastSync = Date.now();
      networkError = "";
    } catch (error) {
      if (request === generation) {
        if (!force && !networkError) {
          await new Promise((resolve) => setTimeout(resolve, 900));
          if (request === generation && !document.hidden && !saving)
            return refresh(true);
        }
        if (request === generation)
          networkError = errorMessage(error);
      }
    } finally {
      if (request === generation) {
        reading = false;
        byId("tools").classList.remove("reading");
        render();
      }
    }
  }
  async function save() {
    if (saving)
      return;
    saving = true;
    render();
    try {
      await api({ action: "save", settings: draft });
      baseline = structuredClone(draft);
      state.settings = structuredClone(draft);
      toast(t("设置已保存", "Settings saved"));
      saving = false;
      await refresh(true);
    } catch (error) {
      toast(errorMessage(error), true);
    } finally {
      saving = false;
      render();
    }
  }
  async function check(ids) {
    const available = ids.filter((id) => !busy(id));
    if (!available.length)
      return;
    if (available.some((id) => draft.aliases[id] !== baseline.aliases[id]) || draft.threshold !== baseline.threshold || draft.limit !== baseline.limit) {
      toast(t("请先保存检测设置", "Save check settings first"), true);
      return;
    }
    available.forEach((id) => pending.add(id));
    render();
    const failures = [];
    for (const target of available) {
      try {
        await api({ action: "check", target });
      } catch (error) {
        failures.push(target + " · " + errorMessage(error));
      }
    }
    await refresh(true);
    available.forEach((id) => pending.delete(id));
    render();
    if (failures.length)
      toast(t("失败 ", "Failed ") + failures.length + " · " + failures[0], true);
    else
      toast(t("已提交检测 ", "Checks submitted · ") + available.length);
  }
  async function exportRows(format) {
    if (exporting)
      return;
    const selected = filteredRows.filter((row) => marked.has(row.id));
    const ids = (selected.length ? selected : filteredRows).map((row) => row.id);
    if (!ids.length)
      return;
    exporting = true;
    renderResults();
    try {
      const { path } = await api({ action: "export", format, ids });
      modal(t("已导出到本地", "Saved locally"), `<p>${escapeHtml(path)}</p>`);
    } catch (error) {
      toast(errorMessage(error), true);
    } finally {
      exporting = false;
      renderResults();
    }
  }
  function resetFilters() {
    const current = filters[tab];
    Object.keys(current).forEach((key) => current[key] = "");
    if (tab === "history") {
      period = undefined;
      marked.clear();
    }
    page = 0;
  }
  function navigate(next, target, interval) {
    tab = next;
    page = 0;
    if (target) {
      resetFilters();
      filters.history.target = target;
      period = interval;
    }
    if (state)
      renderFilters();
    render();
  }
  document.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button)
      return;
    const value = button.dataset.value || "";
    switch (button.dataset.action) {
      case "lang":
        english = !english;
        preference("guard-lang", english ? "en" : "zh");
        byId("notice").hidden = true;
        theme();
        if (state)
          renderFilters();
        render();
        break;
      case "theme":
        modeOverride = preference("guard-theme", document.documentElement.dataset.theme === "dark" ? "light" : "dark") ?? null;
        theme();
        break;
      case "refresh":
        refresh(true);
        break;
      case "runManual":
        runManual();
        break;
      case "stopManual":
        cancelManual([value]);
        break;
      case "cancelBatch":
        cancelManual([...manualTargets]);
        break;
      case "copyResult":
        copyResults(value);
        break;
      case "copyAll":
        copyResults();
        break;
      case "removeManual":
        manualTargets.delete(value);
        renderWorkbench();
        break;
      case "clearManual":
        for (const id of manualTargets)
          if (!busy(id))
            manualTargets.delete(id);
        renderWorkbench();
        break;
      case "tab":
        navigate(value);
        break;
      case "records":
        navigate("history", value);
        break;
      case "period": {
        const incident = state.incidents[Number(value)];
        navigate("history", incident.target, incident);
        break;
      }
      case "unpin":
        period = undefined;
        page = 0;
        marked.clear();
        renderResults();
        break;
      case "range":
        Object.assign(filters.history, { from: "", to: "", range: value });
        period = undefined;
        marked.clear();
        page = 0;
        renderFilters();
        renderResults();
        break;
      case "reset":
        resetFilters();
        renderFilters();
        renderResults();
        break;
      case "prev":
        page--;
        renderResults();
        break;
      case "next":
        page++;
        renderResults();
        break;
      case "detail":
        details(Number(value));
        break;
      case "alias":
        aliasDialog(value);
        break;
      case "settings":
        settings();
        break;
      case "apply":
        applyForm();
        break;
      case "close":
        dialog.close();
        break;
      case "batch":
        check(eligible().map((item) => item.id));
        break;
      case "check":
        check([value]);
        break;
      case "save":
        save();
        break;
      case "discard":
        resetDraft();
        render();
        break;
      case "export":
        exportRows(value);
        break;
    }
  });
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (input.dataset.account)
      accountChoices.set(input.dataset.account, input.value);
    if (input.id === "preset") {
      preset = input.value;
      headerText = presets().find((item) => item[0] === preset)?.[2] || "";
      const editor = byId("requestHeaders");
      editor.value = headerText;
    }
    if (input.id === "requestHeaders") {
      headerText = input.value;
      preset = headerText ? "custom" : "";
      const select = byId("preset");
      select.value = preset;
    }
    if (input.form?.id === "settings") {
      const data = new FormData(input.form);
      byId("forecast").textContent = estimate(Number(data.get("hours")), Number(data.get("limit")), data.has("enabled"));
    }
    const key = input.dataset.filter;
    if (key) {
      const current = filters[tab];
      current[key] = input.value;
      if (tab === "history") {
        marked.clear();
        if (key === "from" || key === "to")
          filters.history.range = "";
        if (key === "target" || key === "from" || key === "to")
          period = undefined;
      }
      page = 0;
      renderResults();
    }
    if (input.id === "find") {
      for (const option of dialog.querySelectorAll("option")) {
        option.hidden = !!option.value && !matches(input.value, option.value);
      }
    }
  });
  document.addEventListener("change", (event) => {
    const input = event.target;
    const { action, value } = input.dataset;
    if (action === "manualPick" || action === "manualAll") {
      const ids = action === "manualPick" ? [value] : visibleManual.filter((item) => item.expected).map((item) => item.id);
      for (const id of ids) {
        if (input.checked)
          manualTargets.add(id);
        else if (!busy(id))
          manualTargets.delete(id);
      }
      renderWorkbench();
      input.checked = action === "manualPick" ? manualTargets.has(value) : visibleManual.filter((item) => item.expected).every((item) => manualTargets.has(item.id));
      return;
    }
    if (!action || input.type !== "checkbox")
      return;
    if (["select", "selectAll", "group", "leaf"].includes(action)) {
      const ids = action === "selectAll" ? visibleTargets.map((item) => item.id) : groups.get(value) || [value];
      const selected = new Set(draft.selected);
      for (const id of ids)
        input.checked ? selected.add(id) : selected.delete(id);
      draft.selected = [...selected];
    } else {
      const ids = action === "mark" ? [Number(value)] : filteredRows.map((row) => row.id);
      for (const id of ids)
        input.checked ? marked.add(id) : marked.delete(id);
    }
    render();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      if (event.target.id !== "find")
        applyForm();
    }
  });
  function applyForm() {
    const form = dialog.querySelector("form");
    if (!form?.reportValidity())
      return;
    const data = new FormData(form);
    if (form.id === "settings") {
      draft.enabled = data.has("enabled");
      draft.hours = Number(data.get("hours"));
      draft.threshold = Number(data.get("threshold"));
      draft.limit = Number(data.get("limit"));
      dialog.close();
      save();
    } else {
      const id = form.dataset.id;
      const alias = String(data.get("model") || "");
      if (alias)
        draft.aliases[id] = alias;
      else
        delete draft.aliases[id];
      dialog.close();
      render();
    }
  }
  dialog.addEventListener("close", () => {
    if (!dialog.open)
      dialog.replaceChildren();
  });
  systemDark.addEventListener("change", theme);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden)
      refresh();
  });
  window.addEventListener("beforeunload", (event) => {
    if (dirty() || dialog.querySelector("form"))
      event.preventDefault();
  });
  theme();
  renderHeader();
  refresh();
  setInterval(() => {
    if (tab === "manual" && [...manualTargets].some(busy))
      refresh();
    else if (Date.now() - lastSync >= 5000)
      refresh();
  }, 1000);
})();
