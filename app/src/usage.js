// Reads Claude Code and Codex session logs and aggregates token usage.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { getClaudeApiLimits } = require('./claudeLimits');
const { getCodexLiveLimits } = require('./codexLimits');
const notices = require('./notices');

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude', 'projects');
const CODEX_DIR = path.join(HOME, '.codex', 'sessions');
const DATA_DIR = path.join(__dirname, '..', 'data');
const CLAUDE_STATUS_FILE = path.join(DATA_DIR, 'claude-status.json');

const HOUR = 3600e3;
const DAY = 24 * HOUR;

// file path -> { size, mtimeMs, offset, rest, records: [], codexModel, rateLimits }
const fileCache = new Map();

function walk(dir, out, minMtime) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, minMtime);
    else if (e.name.endsWith('.jsonl')) {
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs >= minMtime) out.push({ p, st });
      } catch { /* file vanished */ }
    }
  }
  return out;
}

function readAppended(p, st, entry) {
  if (st.size < entry.offset) { // truncated or rewritten: start over
    Object.assign(entry, { offset: 0, rest: '', records: [], rateLimits: null, codexModel: null });
  }
  if (st.size === entry.offset) return [];
  const fd = fs.openSync(p, 'r');
  try {
    const len = st.size - entry.offset;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, entry.offset);
    entry.offset = st.size;
    const text = entry.rest + buf.toString('utf8');
    const lines = text.split('\n');
    entry.rest = lines.pop(); // last piece may be an incomplete line
    return lines;
  } finally { fs.closeSync(fd); }
}

function parseClaudeLine(line, entry) {
  if (!line.includes('"usage"')) return;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  const m = d.message;
  if (!m || typeof m !== 'object' || !m.usage || d.type !== 'assistant' || m.model === '<synthetic>') return;
  const u = m.usage;
  const cc = u.cache_creation || {};
  const cwTotal = u.cache_creation_input_tokens || 0;
  const cw1 = cc.ephemeral_1h_input_tokens || 0;
  const cw5 = cc.ephemeral_5m_input_tokens != null ? cc.ephemeral_5m_input_tokens : Math.max(0, cwTotal - cw1);
  entry.records.push({
    key: 'c:' + (m.id || '') + ':' + (d.requestId || ''),
    t: Date.parse(d.timestamp),
    model: m.model || 'unknown',
    in: u.input_tokens || 0,
    out: u.output_tokens || 0,
    cr: u.cache_read_input_tokens || 0,
    cw5, cw1,
  });
}

function parseCodexLine(line, entry, file) {
  const isRecord = line.includes('"token_usage_record"');
  const isCount = line.includes('"token_count"') && line.includes('"rate_limits"');
  const isCtx = line.includes('"turn_context"') || line.includes('"session_meta"');
  const isTask = line.includes('"task_complete"') || line.includes('"task_started"');
  if (!isRecord && !isCount && !isCtx && !isTask) return;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  const pl = d.payload || {};
  if (d.type === 'turn_context' || d.type === 'session_meta') {
    if (pl.model) entry.codexModel = pl.model;
    if (pl.cwd) entry.codexCwd = pl.cwd;
    return;
  }
  if (d.type === 'event_msg' && (pl.type === 'task_complete' || pl.type === 'task_started')) {
    // Only fresh events become notices (not the history read when the server starts).
    if (Date.now() - Date.parse(d.timestamp) > 2 * 60e3) return;
    if (pl.type === 'task_started') notices.clearSession('codex', file);
    else notices.add({ tool: 'codex', kind: 'done', session: file, cwd: entry.codexCwd, text: pl.last_agent_message });
    return;
  }
  if (d.type === 'token_usage_record' && pl.usage) {
    const u = pl.usage;
    const cached = u.cached_input_tokens || 0;
    entry.records.push({
      key: 'x:' + (pl.response_id || d.timestamp + ':' + d.ordinal),
      t: Date.parse(d.timestamp),
      model: entry.codexModel || 'codex',
      in: Math.max(0, (u.input_tokens || 0) - cached), // Codex input includes cached
      out: u.output_tokens || 0,
      cr: cached,
      cw5: u.cache_write_input_tokens || 0,
      cw1: 0,
    });
    return;
  }
  if (d.type === 'event_msg' && pl.type === 'token_count' && pl.rate_limits) {
    const t = Date.parse(d.timestamp);
    if (!entry.rateLimits || t >= entry.rateLimits.t) entry.rateLimits = { t, ...pl.rate_limits };
  }
}

function scan(dir, parser, minMtime) {
  const files = walk(dir, [], minMtime);
  const seen = new Set();
  for (const { p, st } of files) {
    seen.add(p);
    let entry = fileCache.get(p);
    if (!entry) {
      entry = { offset: 0, rest: '', records: [], rateLimits: null, codexModel: null };
      fileCache.set(p, entry);
    }
    if (entry.size === st.size && entry.mtimeMs === st.mtimeMs) continue;
    for (const line of readAppended(p, st, entry)) parser(line, entry, p);
    entry.size = st.size;
    entry.mtimeMs = st.mtimeMs;
  }
  return files.map(f => fileCache.get(f.p));
}

function priceFor(model, pricing) {
  if (pricing[model]) return pricing[model];
  // longest prefix match, e.g. claude-opus-4-8 -> claude-opus-4
  let best = null, bestLen = 0;
  for (const k of Object.keys(pricing)) {
    if (model.startsWith(k) && k.length > bestLen) { best = pricing[k]; bestLen = k.length; }
  }
  return best;
}

function costOf(r, pricing) {
  const p = priceFor(r.model, pricing);
  if (!p) return null;
  const cr = p.cacheRead != null ? p.cacheRead : p.input * 0.1;
  const c5 = p.cacheWrite5m != null ? p.cacheWrite5m : p.input * 1.25;
  const c1 = p.cacheWrite1h != null ? p.cacheWrite1h : p.input * 2;
  return (r.in * p.input + r.out * p.output + r.cr * cr + r.cw5 * c5 + r.cw1 * c1) / 1e6;
}

function emptyTotals() {
  return { in: 0, out: 0, cr: 0, cw: 0, total: 0, cost: 0, priced: true, calls: 0 };
}
function add(tot, r) {
  tot.in += r.in; tot.out += r.out; tot.cr += r.cr; tot.cw += r.cw5 + r.cw1;
  tot.total += r.in + r.out + r.cr + r.cw5 + r.cw1;
  if (r.cost == null) tot.priced = false; else tot.cost += r.cost;
  tot.calls++;
}

function startOfDay(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
function startOfWeek(t) { // Monday
  const d = new Date(startOfDay(t));
  const dow = (d.getDay() + 6) % 7;
  return d.getTime() - dow * DAY;
}

// 5-hour billing-style blocks: a block starts at the hour of the first message
// after the previous block ended, and lasts 5 hours.
function activeBlock(records, now) {
  let start = null;
  for (const r of records) {
    if (start === null || r.t >= start + 5 * HOUR) {
      const d = new Date(r.t); d.setMinutes(0, 0, 0);
      start = d.getTime();
    }
  }
  if (start === null || now >= start + 5 * HOUR) return null;
  const tot = emptyTotals();
  for (const r of records) if (r.t >= start) add(tot, r);
  return { start, end: start + 5 * HOUR, ...tot };
}

function summarize(records, now) {
  const today = startOfDay(now), week = startOfWeek(now);
  const month = new Date(now); month.setDate(1); month.setHours(0, 0, 0, 0);
  const res = { today: emptyTotals(), week: emptyTotals(), month: emptyTotals(), last5h: emptyTotals(), models: {} };
  const hourly = Array.from({ length: 24 }, () => ({ total: 0, cost: 0 }));
  const daily = Array.from({ length: 14 }, () => ({ total: 0, cost: 0 }));
  const hourStart = (() => { const d = new Date(now); d.setMinutes(0, 0, 0); return d.getTime() - 23 * HOUR; })();
  const dayStart = today - 13 * DAY;
  for (const r of records) {
    const tok = r.in + r.out + r.cr + r.cw5 + r.cw1;
    if (r.t >= today) add(res.today, r);
    if (r.t >= week) add(res.week, r);
    if (r.t >= month.getTime()) add(res.month, r);
    if (r.t >= now - 5 * HOUR) add(res.last5h, r);
    if (r.t >= month.getTime()) {
      res.models[r.model] = res.models[r.model] || emptyTotals();
      add(res.models[r.model], r);
    }
    if (r.t >= hourStart) {
      const i = Math.floor((r.t - hourStart) / HOUR);
      if (hourly[i]) { hourly[i].total += tok; hourly[i].cost += r.cost || 0; }
    }
    if (r.t >= dayStart) {
      const i = Math.floor((startOfDay(r.t) - dayStart) / DAY + 0.01);
      if (daily[i]) { daily[i].total += tok; daily[i].cost += r.cost || 0; }
    }
  }
  res.hourly = { start: hourStart, values: hourly };
  res.daily = { start: dayStart, values: daily };
  res.block = activeBlock(records, now);
  res.lastActivity = records.length ? records[records.length - 1].t : null;
  return res;
}

function collect(entries, minT, pricing) {
  const byKey = new Map();
  for (const e of entries) for (const r of e.records) {
    if (r.t >= minT && !byKey.has(r.key)) byKey.set(r.key, r);
  }
  const list = [...byKey.values()].sort((a, b) => a.t - b.t);
  for (const r of list) if (r.cost === undefined) r.cost = costOf(r, pricing);
  return list;
}

function codexLimits(entries) {
  let latest = null;
  for (const e of entries) if (e.rateLimits && (!latest || e.rateLimits.t > latest.t)) latest = e.rateLimits;
  if (!latest) return null;
  const win = w => w ? { usedPercent: w.used_percent, windowMinutes: w.window_minutes, resetsAt: w.resets_at ? w.resets_at * 1000 : null } : null;
  return { observedAt: latest.t, plan: latest.plan_type || null, primary: win(latest.primary), secondary: win(latest.secondary) };
}

// Merge a live reading (a: Claude API / Codex app-server) with a file-based one (b: Claude
// statusline / Codex session logs). Prefer the live reading while it is fresh; the files can
// be rewritten with stale numbers, so they only win when the live reading is missing or old.
function freshest(a, b) {
  if (!a) return b;
  if (!b) return a;
  const apiFresh = a.status === 'ok' && Date.now() - (a.observedAt || 0) < 15 * 60e3;
  if (apiFresh) return a;
  return (b.observedAt || 0) > (a.observedAt || 0) ? { ...b, plan: b.plan || a.plan } : a;
}

function claudeLimits() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(CLAUDE_STATUS_FILE, 'utf8')); } catch { return null; }
  const rl = raw.data && (raw.data.rate_limits || raw.data.rateLimits);
  if (!rl) return null;
  const pick = (...names) => { for (const n of names) if (rl[n]) return rl[n]; return null; };
  const win = (w, minutes) => {
    if (!w) return null;
    const pct = w.used_percentage ?? w.used_percent ?? w.utilization ?? w.usedPercent;
    let reset = w.resets_at ?? w.reset_at ?? w.resetsAt;
    if (typeof reset === 'number' && reset < 1e12) reset *= 1000;
    if (typeof reset === 'string') reset = Date.parse(reset);
    return pct == null ? null : { usedPercent: Number(pct), windowMinutes: minutes, resetsAt: reset || null };
  };
  const primary = win(pick('five_hour', 'fiveHour', 'primary'), 300);
  const secondary = win(pick('seven_day', 'sevenDay', 'weekly', 'secondary'), 10080);
  if (!primary && !secondary) return null;
  return { observedAt: raw.savedAt || null, primary, secondary };
}

function getUsage(config) {
  const now = Date.now();
  const days = config.historyDays || 30;
  const minT = Math.min(now - days * DAY, startOfDay(now) - 14 * DAY);
  const pricing = config.pricing || {};
  // A disabled widget does no work at all: no log scan, no token read, no codex process.
  const w = config.widgets || {}, n = config.notifications || {};
  const out = { generatedAt: now };
  if (w.claude !== false) {
    const claudeEntries = scan(CLAUDE_DIR, parseClaudeLine, minT);
    // Claude limits read the local login token (unofficial endpoint); "claudeLimits": false turns that off.
    const api = config.claudeLimits === false ? null : getClaudeApiLimits();
    out.claude = { ...summarize(collect(claudeEntries, minT, pricing), now), limits: freshest(api, claudeLimits()) };
  }
  // Codex session logs also feed the "Codex finished" notices, so they are read when either is on.
  if (w.codex !== false || n.codex !== false) {
    const codexEntries = scan(CODEX_DIR, parseCodexLine, minT);
    if (w.codex !== false) {
      out.codex = { ...summarize(collect(codexEntries, minT, pricing), now), limits: freshest(getCodexLiveLimits(config), codexLimits(codexEntries)) };
    }
  }
  return out;
}

module.exports = { getUsage, DATA_DIR, CLAUDE_STATUS_FILE };

if (require.main === module) {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
  const t0 = Date.now();
  const u = getUsage(cfg);
  const fmt = x => ({ total: x.total, out: x.out, cost: +x.cost.toFixed(2), calls: x.calls });
  for (const k of ['claude', 'codex']) {
    console.log(k.toUpperCase(), 'today', fmt(u[k].today), 'week', fmt(u[k].week));
    console.log('  block', u[k].block && { start: new Date(u[k].block.start).toLocaleString(), ...fmt(u[k].block) });
    console.log('  limits', JSON.stringify(u[k].limits));
    console.log('  models', Object.fromEntries(Object.entries(u[k].models).map(([m, v]) => [m, fmt(v)])));
  }
  console.log('scan ms', Date.now() - t0);
  const t1 = Date.now(); getUsage(cfg); console.log('rescan ms', Date.now() - t1);
}
