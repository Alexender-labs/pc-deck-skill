'use strict';
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const COLORS = { claude: 'var(--claude)', codex: 'var(--codex)' };
let range = localGet('range') || 'today';
let last = null;
let buttons = [];
const keyEls = new Map();
// From /api/ui (config.json): which widgets exist, layout, footer. Defaults until it loads.
let ui = { widgets: { claude: true, codex: true, pc: true, network: true },
  layout: { deck: 'right', deckShare: 0.45, columns: { landscape: 3, portrait: 4 }, footer: { brand: true, tabs: true, nowPlaying: true, clock: true } },
  pc: { gpu: true, cpuTemp: true } };

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- formatting: returns [number, unit] so units render smaller ----------
function tok(n) {
  if (n >= 1e9) return [(n / 1e9).toFixed(2), 'B'];
  if (n >= 1e6) return [(n / 1e6).toFixed(n >= 1e8 ? 0 : 1), 'M'];
  if (n >= 1e3) return [(n / 1e3).toFixed(n >= 1e5 ? 0 : 1), 'k'];
  return [String(Math.round(n)), ''];
}
const cost = c => ['$' + (c >= 100 ? c.toFixed(0) : c.toFixed(2)), ''];
const num = ([n, u], cls = 'big') => `<span class="${cls}">${n}<span class="u">${u}</span></span>`;
const txt = ([n, u]) => n + u;
function dur(ms) {
  if (ms <= 0) return 'now';
  const m = Math.round(ms / 60000);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}
const hhmm = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const ago = t => !t ? 'no activity' : Date.now() - t < 60000 ? 'active now' : 'active ' + dur(Date.now() - t) + ' ago';

// ---------- gauge ----------
function gaugeSvg(pct, color, center, unit) {
  const p = Math.max(0, Math.min(100, pct || 0));
  const th = Math.PI * (1 - p / 100);
  const kx = 60 + 46 * Math.cos(th), ky = 60 - 46 * Math.sin(th);
  const arc = 'M14 60 A46 46 0 0 1 106 60';
  return `<svg viewBox="0 0 120 72" aria-hidden="true">
    <path d="${arc}" fill="none" stroke="var(--track)" stroke-width="12" pathLength="100"/>
    ${p > 0 ? `<path d="${arc}" fill="none" stroke="${color}" stroke-width="12" pathLength="100" stroke-dasharray="${p} 100"/>` : ''}
    <circle cx="${kx.toFixed(1)}" cy="${ky.toFixed(1)}" r="6.5" fill="var(--knob)"/>
    <text x="60" y="63" text-anchor="middle"><tspan class="g-num${String(center).length >= 3 ? ' long' : ''}">${esc(center)}</tspan><tspan class="g-unit" dx="1">${esc(unit || '')}</tspan></text>
  </svg>`;
}
// Limits: yellow from 70 %, red from 90 %. The gauge arc itself takes the color, not just the border.
function level(p) { return p >= 90 ? 'bad' : p >= 70 ? 'warn' : ''; }
const lvColor = (cls, color) => cls === 'bad' ? 'var(--bad)' : cls === 'warn' ? 'var(--warn)' : color;
function setTile(el, cls, html) {
  el.className = 'tile gauge-tile' + (cls ? ' ' + cls : '');
  el.innerHTML = html + (cls === 'bad' ? '<span class="badge bad">!</span>' : '');
}

function limitGauge(el, label, win, color, observedAt) {
  if (!win) return false;
  const now = Date.now();
  const expired = win.resetsAt && win.resetsAt < now;
  const pct = expired ? 0 : win.usedPercent;
  let foot = expired ? 'reset' : win.resetsAt ? 'resets in ' + dur(win.resetsAt - now) : '';
  if (!expired && observedAt && now - observedAt > 10 * 60e3) foot += ' · read ' + dur(now - observedAt) + ' ago';
  const cls = level(pct);
  setTile(el, cls, `<span class="g-label">${label}</span>${gaugeSvg(pct, lvColor(cls, color), Math.round(pct), '%')}<span class="g-foot">${esc(foot)}</span>`);
  return true;
}

function renderGauges(panel, d, tool) {
  const color = COLORS[tool], g1 = panel.querySelector('[data-f=g1]'), g2 = panel.querySelector('[data-f=g2]');
  const L = d.limits || {};
  if (!limitGauge(g1, '5h limit', L.primary, color, L.observedAt)) {
    // No real data: estimated 5h block (time elapsed in the block, cost inside it).
    const b = d.block, now = Date.now();
    if (b) {
      const p = (now - b.start) / (b.end - b.start) * 100;
      setTile(g1, '', `<span class="g-label">5h block · est.</span>${gaugeSvg(p, color, tool === 'claude' ? txt(cost(b.cost)) : txt(tok(b.total)), '')}<span class="g-foot">ends in ${dur(b.end - now)}</span>`);
    } else {
      setTile(g1, '', `<span class="g-label">5h block · est.</span>${gaugeSvg(0, color, '—', '')}<span class="g-foot">no active block</span>`);
    }
  }
  if (!limitGauge(g2, 'Weekly limit', L.secondary, color, L.observedAt)) {
    setTile(g2, '', `<span class="g-label">Weekly limit</span>${gaugeSvg(0, color, '—', '')}<span class="g-foot">no data yet</span>`);
  }
}

// ---------- stats ----------
function renderStats(el, d, tool) {
  const t = d[range];
  const label = { today: 'today', week: 'this week', month: 'this month' }[range];
  el.innerHTML = tool === 'claude'
    ? `<div class="main">${num(cost(t.cost))}<div class="k">est. API cost ${label}</div></div>
       <div>${num(tok(t.in + t.out + t.cw), 'mid')}<div class="k">tokens</div></div>
       <div>${num(tok(t.out), 'mid')}<div class="k">output</div></div>`
    : `<div class="main">${num(tok(t.total))}<div class="k">tokens ${label}</div></div>
       <div>${num(tok(t.in + t.out), 'mid')}<div class="k">uncached</div></div>
       <div>${num(tok(t.out), 'mid')}<div class="k">output</div></div>`;
}

function render() {
  if (!last) return;
  for (const tool of ['claude', 'codex']) {
    const d = last[tool], panel = $(`.panel[data-tool=${tool}]`);
    if (!d || !panel || panel.hidden) continue;
    renderGauges(panel, d, tool);
    renderStats(panel.querySelector('[data-f=stats]'), d, tool);
    const plan = d.limits && d.limits.plan ? d.limits.plan.toUpperCase() + ' · ' : '';
    panel.querySelector('[data-f=sub]').textContent = plan + ago(d.lastActivity);
  }
}

// ---------- API + pairing (device on the USB / Wi-Fi network) ----------
let unpaired = false;
async function api(path, opts = {}) {
  const r = await fetch(path, { cache: 'no-store', ...opts });
  if (r.status === 401) { showPair(); throw new Error('unpaired'); }
  return r;
}
function showPair() {
  if (unpaired) return;
  unpaired = true;
  $('#pairHint').textContent = `http://localhost${location.port ? ':' + location.port : ''}/pair`;
  $('#pair').hidden = false;
  setTimeout(() => $('#pairCode').focus(), 50);
}
$('#pair').addEventListener('submit', async e => {
  e.preventDefault();
  const code = $('#pairCode').value.replace(/\D/g, '');
  if (code.length !== 6) { $('#pairErr').textContent = 'The code has 6 digits.'; return; }
  try {
    const r = await fetch('/api/pair', { method: 'POST', headers: { 'X-Deck': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { $('#pairErr').textContent = j.error || 'That did not work.'; $('#pairCode').select(); return; }
    unpaired = false;
    $('#pair').hidden = true; $('#pairErr').textContent = ''; $('#pairCode').value = '';
    start();
  } catch { $('#pairErr').textContent = 'The PC is not answering.'; }
});

// ---------- UI config: widgets, layout, footer ----------
let presets = [];
async function loadUi() {
  try { ui = await api('/api/ui').then(r => r.json()); } catch (e) { if (unpaired) throw e; /* keep defaults */ }
  const w = ui.widgets, L = ui.layout;
  document.body.dataset.deck = L.deck;
  const share = L.deckShare;
  document.documentElement.style.setProperty('--deck-fr', share + 'fr');
  document.documentElement.style.setProperty('--usage-fr', (1 - share).toFixed(3) + 'fr');
  // Panels and presets that are turned off (or not available on this PC) disappear completely.
  $('.panel[data-tool=claude]').hidden = !w.claude;
  $('.panel[data-tool=codex]').hidden = !w.codex;
  $('.panel[data-hw=gpu]').hidden = !ui.pc.gpu;
  presets = [];
  if (w.claude || w.codex) presets.push('ai');
  if (w.pc) presets.push('pc');
  if (w.network) presets.push('net');
  $$('.presets .tab').forEach(t => { t.hidden = !presets.includes(t.dataset.preset); });
  const f = L.footer;
  $('#brand').hidden = !f.brand;
  $('#presetTabs').hidden = !f.tabs || presets.length < 2;
  $('#clock').hidden = !f.clock;
  if (!presets.length && L.deck !== 'only') document.body.dataset.deck = 'only'; // nothing to show but buttons
  setPreset(presets.includes(preset) ? preset : presets[0] || 'ai');
  // Theme colors: re-read so config.json color changes show up without reloading the page.
  try {
    const css = await fetch('theme.css', { cache: 'no-store' }).then(r => r.ok ? r.text() : '');
    if (css && $('#themeLive').textContent !== css) $('#themeLive').textContent = css;
  } catch { /* keep the current colors */ }
  applyThemeColor();
}
// Browser bar / video fallback use the theme's background color.
function applyThemeColor() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#000000';
  $('#themeColor').setAttribute('content', bg);
}

// ---------- polling ----------
async function poll() {
  // Also called with the AI widgets off: reading the Codex logs is what produces "Codex finished" notices.
  if (unpaired) return;
  try {
    last = await api('/api/usage').then(r => r.json());
    $('#conn').classList.add('ok');
    render();
  } catch {
    $('#conn').classList.remove('ok');
  }
}

// Every second: button states (mic mute), PC idle time, now playing, notices.
let statePending = false, lastOkAt = Date.now(), idle = 0, screenCfg = {};
async function pollState() {
  if (statePending || unpaired) return;
  statePending = true;
  try {
    const st = await api('/api/live').then(r => r.json());
    lastOkAt = Date.now();
    $('#conn').classList.add('ok');
    for (const [id, s] of Object.entries(st.buttons || {})) applyState(id, s);
    idle = st.idleMs >= 0 ? st.idleMs : 0;
    screenCfg = st.screen || {};
    renderMedia(st.media);
    renderNotices(st.notices || []);
  } catch { /* ignore */ }
  finally { statePending = false; updateScreen(); }
}

// ---------- notices: Claude / Codex finished or waiting ----------
let seenNotice = Number(localGet('seenNotice')) || 0;
const NOTICE_MS = 5000, noticeShownAt = new Map();
function renderNotices(list) {
  const box = $('#notices');
  const sig = list.map(n => n.id).join(',');
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    box.innerHTML = '';
    for (const n of list.slice().reverse()) {
      const el = document.createElement('button');
      el.className = 'notice ' + n.tool + ' ' + n.kind;
      const who = n.tool === 'claude' ? 'Claude' : 'Codex';
      const what = n.kind === 'wait' ? `${who} is waiting for you` : `${who} finished`;
      el.innerHTML = '<i class="dot"></i><span class="n-body"><b></b><span class="n-text"></span></span><span class="n-time"></span>';
      el.querySelector('b').textContent = what + (n.project ? ' · ' + n.project : '');
      el.querySelector('.n-text').textContent = n.text || '';
      el.querySelector('.n-time').textContent = hhmm(n.t);
      el.addEventListener('click', () => dismissNotice(n.id, el));
      box.appendChild(el);
      // Disappears by itself 5 s after it first appeared on this device.
      if (!noticeShownAt.has(n.id)) noticeShownAt.set(n.id, Date.now());
      setTimeout(() => dismissNotice(n.id, el), Math.max(0, NOTICE_MS - (Date.now() - noticeShownAt.get(n.id))));
    }
  }
  const newest = list.reduce((m, n) => Math.max(m, n.id), 0);
  if (newest > seenNotice) {
    // New notice: vibrate (waiting = longer pattern; ignored where vibration isn't supported) and wake the screen.
    const fresh = list.filter(n => n.id > seenNotice);
    try { navigator.vibrate && navigator.vibrate(fresh.some(n => n.kind === 'wait') ? [250, 120, 250, 120, 250] : [200, 100, 200]); } catch { /* ignore */ }
    seenNotice = newest; localSet('seenNotice', newest);
    wakeUntil = Date.now() + 60e3;
  }
  // Server restarted: ids start again from 1.
  if (newest && newest < seenNotice && !list.some(n => n.id >= seenNotice)) { seenNotice = newest; localSet('seenNotice', newest); }
}
async function dismissNotice(id, el) {
  if (!el.isConnected) return;
  el.classList.add('gone');
  setTimeout(() => el.remove(), 300);
  try { await api('/api/notices/dismiss', { method: 'POST', headers: { 'X-Deck': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); } catch { /* ignore */ }
}

// ---------- now playing (Spotify, Tidal, browser... via Windows media controls) ----------
let np = null, npAt = 0;
function renderMedia(m) {
  const box = $('#np');
  if (!ui.layout.footer.nowPlaying || !m || !m.ok || m.none || !m.title) { box.hidden = true; np = null; return; }
  box.hidden = false;
  box.classList.toggle('paused', !m.playing);
  $('#npTitle').textContent = m.title;
  $('#npArtist').textContent = m.artist || m.album || '';
  $('#npState').textContent = m.playing ? '' : '❚❚';
  const img = $('#npArt');
  const want = m.art ? '/api/media/art?k=' + encodeURIComponent(m.key) : '';
  if (img.dataset.src !== want) { img.dataset.src = want; if (want) img.src = want; else img.removeAttribute('src'); }
  box.classList.toggle('noart', !m.art);
  np = m; npAt = Date.now();
  npProgress();
}
function npProgress() {
  if (!np || !np.dur) { $('#npBar').style.width = '0'; return; }
  const pos = np.pos + (np.playing ? (Date.now() - npAt) / 1000 : 0);
  $('#npBar').style.width = Math.min(100, pos / np.dur * 100).toFixed(1) + '%';
}
$('#np').addEventListener('click', async () => {
  try { navigator.vibrate && navigator.vibrate(12); } catch { /* ignore */ }
  try { await api('/api/media/toggle', { method: 'POST', headers: { 'X-Deck': '1' } }); } catch { /* ignore */ }
  setTimeout(pollState, 300);
});

// ---------- screen: black while you're away from the PC, dimmed at night ----------
let wakeUntil = 0;
function inHours(from, to) {
  if (!from || !to) return false;
  const m = s => { const [h, mi] = String(s).split(':').map(Number); return h * 60 + (mi || 0); };
  const d = new Date(), now = d.getHours() * 60 + d.getMinutes(), a = m(from), b = m(to);
  return a <= b ? now >= a && now < b : now >= a || now < b;
}
function updateScreen() {
  const awayMin = Number(screenCfg.awayAfterMin) || 0;
  const pcIdle = awayMin > 0 && idle >= awayMin * 60e3;
  const pcGone = Date.now() - lastOkAt > 90e3;          // PC off / asleep / cable out
  const hasNotice = $('#notices').children.length > 0;
  const away = (pcIdle || pcGone) && !hasNotice && Date.now() > wakeUntil && !unpaired;
  const sleep = $('#sleep');
  if (away !== !sleep.hidden) {
    if (away) { sleep.hidden = false; requestAnimationFrame(() => sleep.classList.add('on')); }
    else { sleep.classList.remove('on'); setTimeout(() => { if (!sleep.classList.contains('on')) sleep.hidden = true; }, 600); }
  }
  const night = inHours(screenCfg.nightFrom, screenCfg.nightTo);
  $('#night').hidden = !night;
  if (night) $('#night').style.opacity = String(1 - Math.max(0.1, Math.min(1, Number(screenCfg.nightDim) || 0.5)));
}
// Tapping the black screen shows the dashboard for a minute.
$('#sleep').addEventListener('pointerdown', e => { e.preventDefault(); wakeUntil = Date.now() + 60e3; updateScreen(); });

// ---------- deck ----------
function applyState(id, s) {
  const el = keyEls.get(id), b = buttons.find(x => x.id === id);
  if (!el || !b || !s) return;
  // No microphone found: the button stays, dimmed, instead of showing an error.
  el.classList.toggle('na', !!s.error);
  if (s.error) { el.title = 'No microphone found'; return; }
  const on = !!s.muted;
  el.classList.toggle('on', on);
  el.querySelector('.ic').textContent = on ? (b.onIcon || b.icon) : b.icon;
  el.querySelector('.lb').textContent = on ? (b.onLabel || b.label) + (s.source ? ' · ' + s.source : '') : b.label;
  let badge = el.querySelector('.badge');
  if (on && !badge) { badge = document.createElement('span'); badge.className = 'badge bad'; badge.textContent = '!'; el.appendChild(badge); }
  if (!on && badge) badge.remove();
  el.title = s.device || '';
}

function setColumns() {
  const portrait = matchMedia('(orientation: portrait)').matches;
  const c = ui.layout.columns || {};
  const n = Math.max(1, Math.min(8, Number(portrait ? c.portrait : c.landscape) || (portrait ? 4 : 3)));
  $('#deck').style.setProperty('--cols', n);
}

async function loadButtons() {
  const list = await api('/api/buttons').then(r => r.json());
  const deck = $('#deck');
  setColumns();
  const sig = JSON.stringify(list);
  if (sig === deck.dataset.sig) return; // unchanged: keep the keys (and their mic state)
  deck.dataset.sig = sig;
  buttons = list;
  deck.innerHTML = '';
  keyEls.clear();
  for (const b of buttons) {
    const el = document.createElement('button');
    el.className = 'key';
    if (b.color && /^#[0-9a-f]{3,8}$/i.test(b.color)) el.style.background = b.color;
    el.innerHTML = '<span class="ic"></span><span class="lb"></span>';
    el.querySelector('.ic').textContent = b.icon || '•';
    el.querySelector('.lb').textContent = b.label || b.id;
    attachPress(el, b);
    deck.appendChild(el);
    keyEls.set(b.id, el);
  }
}

async function press(el, b) {
  try { navigator.vibrate && navigator.vibrate(12); } catch { /* ignore */ }
  try {
    const r = await api('/api/press/' + encodeURIComponent(b.id), { method: 'POST', headers: { 'X-Deck': '1' } });
    const j = await r.json().catch(() => ({}));
    if (j.state) applyState(b.id, j.state);
    flash(el, r.ok ? 'flash-ok' : 'flash-err');
  } catch { flash(el, 'flash-err'); }
}
function flash(el, cls) { el.classList.add(cls); setTimeout(() => el.classList.remove(cls), 350); }

function attachPress(el, b) {
  let timer = null, rep = null;
  const stop = () => { el.classList.remove('down'); clearTimeout(timer); clearInterval(rep); timer = rep = null; };
  el.addEventListener('pointerdown', e => {
    e.preventDefault();
    el.classList.add('down');
    press(el, b);
    if (b.repeat) timer = setTimeout(() => { rep = setInterval(() => press(el, b), 120); }, 400);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => el.addEventListener(t, stop));
  el.addEventListener('contextmenu', e => e.preventDefault());
}

// ---------- PC preset: CPU / GPU ----------
const HW = { cpu: 'var(--cpu)', gpu: 'var(--gpu)' };
let pc = null;

function gb(bytes) { return [(bytes / 1073741824).toFixed(1), 'GB']; }
function hwGauge(el, label, value, max, unit, color, cls, foot) {
  const has = value != null && !isNaN(value);
  const pct = has ? value / max * 100 : 0;
  setTile(el, has ? cls : '', `<span class="g-label">${label}</span>${gaugeSvg(pct, lvColor(has ? cls : '', color), has ? Math.round(value) : '—', has ? unit : '')}<span class="g-foot">${esc(foot || '')}</span>`);
}
const tempLevel = t => t >= 90 ? 'bad' : t >= 80 ? 'warn' : '';
const loadLevel = u => u >= 95 ? 'warn' : '';

function renderPc() {
  if (!pc) return;
  // CPU
  let p = $('.panel[data-hw=cpu]');
  const ramPct = Math.round(pc.ram.used / pc.ram.total * 100);
  p.querySelector('[data-f=name]').textContent = pc.cpu.name;
  p.querySelector('[data-f=sub]').textContent = pc.cpu.cores + ' threads';
  hwGauge(p.querySelector('[data-f=g1]'), 'Usage', pc.cpu.usage, 100, '%', HW.cpu, loadLevel(pc.cpu.usage), 'all cores');
  // CPU temperature only exists with LibreHardwareMonitor; without it this gauge shows RAM instead.
  if (pc.cpu.temp != null) hwGauge(p.querySelector('[data-f=g2]'), 'Temperature', pc.cpu.temp, 100, '°C', HW.cpu, tempLevel(pc.cpu.temp), 'CPU package');
  else hwGauge(p.querySelector('[data-f=g2]'), 'RAM', ramPct, 100, '%', HW.cpu, loadLevel(ramPct), txt(gb(pc.ram.total)) + ' total');
  p.querySelector('[data-f=stats]').innerHTML =
    `<div class="main">${num(gb(pc.ram.used))}<div class="k">RAM used of ${txt(gb(pc.ram.total))}</div></div>
     <div>${num([ramPct, '%'], 'mid')}<div class="k">RAM</div></div>
     <div>${num([pc.cpu.cores, ''], 'mid')}<div class="k">threads</div></div>`;
  // GPU (NVIDIA only, via nvidia-smi). No NVIDIA card: the panel is hidden and the CPU panel fills the space.
  p = $('.panel[data-hw=gpu]');
  const g = pc.gpu;
  p.hidden = !ui.pc.gpu || !g;
  if (!g) return;
  p.querySelector('[data-f=name]').textContent = g.name;
  p.querySelector('[data-f=sub]').textContent = g.clock ? g.clock + ' MHz' : '';
  hwGauge(p.querySelector('[data-f=g1]'), 'Usage', g.usage, 100, '%', HW.gpu, loadLevel(g.usage), 'graphics core');
  hwGauge(p.querySelector('[data-f=g2]'), 'Temperature', g.temp, 100, '°C', HW.gpu, tempLevel(g.temp), g.fan != null ? 'fan ' + g.fan + '%' : '');
  p.querySelector('[data-f=stats]').innerHTML =
    `<div class="main"><span class="big">${(g.memUsed / 1024).toFixed(1)}<span class="u">/${Math.round(g.memTotal / 1024)} GB</span></span><div class="k">video memory</div></div>
     <div>${num([g.power != null ? Math.round(g.power) : '—', 'W'], 'mid')}<div class="k">power</div></div>
     <div>${num([Math.round(g.memUsed / g.memTotal * 100), '%'], 'mid')}<div class="k">VRAM</div></div>`;
}

async function pollPc() {
  if (preset !== 'pc' || unpaired || !ui.widgets.pc) return;
  try {
    pc = await api('/api/pc').then(r => r.json());
    $('#conn').classList.add('ok');
    renderPc();
  } catch { $('#conn').classList.remove('ok'); }
}

// ---------- Network preset ----------
let netData = null;
function mbps(bps) {
  if (bps == null || bps < 0) return ['—', ''];
  const m = bps / 1e6;
  return m >= 100 ? [Math.round(m), 'Mb/s'] : m >= 1 ? [m.toFixed(1), 'Mb/s'] : [Math.round(bps / 1e3), 'kb/s'];
}
function bytes(b) {
  if (b >= 1e9) return [(b / 1e9).toFixed(b >= 1e10 ? 0 : 1), 'GB'];
  if (b >= 1e6) return [(b / 1e6).toFixed(b >= 1e8 ? 0 : 1).replace(/\.0$/, ''), 'MB'];
  return [Math.round(b / 1e3), 'KB'];
}
const pingLevel = (ms, warn, bad) => ms < 0 ? 'bad' : ms >= bad ? 'bad' : ms >= warn ? 'warn' : '';
function pingGauge(el, label, ms, max, warn, bad, foot) {
  const cls = pingLevel(ms, warn, bad);
  const ok = ms >= 0;
  setTile(el, cls, `<span class="g-label">${label}</span>${gaugeSvg(ok ? ms / max * 100 : 100, lvColor(cls, 'var(--net)'), ok ? ms : '—', ok ? 'ms' : '')}<span class="g-foot">${esc(ok ? foot || '' : 'no reply')}</span>`);
}
function renderNet() {
  const n = netData;
  if (!n) return;
  let p = $('.panel[data-net=internet]');
  if (!n.adapter) {
    p.querySelector('[data-f=sub]').textContent = 'starting measurements…';
  } else {
    p.querySelector('[data-f=name]').textContent = 'Internet · ' + n.adapter;
    p.querySelector('[data-f=sub]').textContent = n.speed ? 'link ' + (n.speed >= 1e9 ? n.speed / 1e9 + ' Gb/s' : n.speed / 1e6 + ' Mb/s') : '';
    pingGauge(p.querySelector('[data-f=g1]'), 'Internet ping', n.pingNet, 200, 60, 150, n.host);
    pingGauge(p.querySelector('[data-f=g2]'), 'Router ping', n.pingGw, 50, 10, 30, n.gw);
    p.querySelector('[data-f=stats]').innerHTML =
      `<div class="main">${num(mbps(n.down))}<div class="k">↓ download now</div></div>
       <div>${num(mbps(n.up), 'mid')}<div class="k">↑ upload</div></div>
       <div>${num([n.apps ? n.apps.total : '—', ''], 'mid')}<div class="k">connections</div></div>`;
  }
  // Data used today per app (Windows updates these numbers about once a minute).
  p = $('.panel[data-net=apps]');
  const list = n.usage || [];
  p.querySelector('[data-f=sub]').textContent = 'today · ↓ download ↑ upload';
  const max = Math.max(1, ...list.map(a => a.down + a.up));
  p.querySelector('[data-f=apps]').innerHTML = list.length
    ? list.map(a => `<div class="app-row"><span class="app-n">${esc(a.name)}</span>`
      + `<span class="app-bar"><i class="dn" style="width:${(a.down / max * 100).toFixed(1)}%"></i><i class="upb" style="width:${(a.up / max * 100).toFixed(1)}%"></i></span>`
      + `<span class="app-c"><b>${txt(bytes(a.down + a.up))}</b> <span>↓${txt(bytes(a.down))} ↑${txt(bytes(a.up))}</span></span></div>`).join('')
    : `<div class="k">${n.usage === null ? 'Windows provides no data' : 'loading…'}</div>`;
}
async function pollNet() {
  if (preset !== 'net' || unpaired || !ui.widgets.network) return;
  try { netData = await api('/api/net').then(r => r.json()); $('#conn').classList.add('ok'); renderNet(); }
  catch { $('#conn').classList.remove('ok'); }
}

// ---------- presets & tabs ----------
let preset = ['ai', 'pc', 'net'].includes(localGet('preset')) ? localGet('preset') : 'ai';
function setPreset(p) {
  preset = p; localSet('preset', p);
  $$('.usage[data-preset]').forEach(s => { s.hidden = s.dataset.preset !== p; });
  $$('.presets .tab').forEach(x => x.classList.toggle('active', x.dataset.preset === p));
  $('.tabs.ranges').classList.toggle('off', p !== 'ai');
  $('.tabs.ranges').hidden = !presets.includes('ai') || !ui.layout.footer.tabs;
  if (p === 'ai') render(); else if (p === 'pc') pollPc(); else pollNet();
}
$$('.presets .tab').forEach(t => t.addEventListener('click', () => setPreset(t.dataset.preset)));

// swipe left/right on the stats area switches preset
let sx = null, sy = null;
document.addEventListener('pointerdown', e => { if (e.target.closest('.usage')) { sx = e.clientX; sy = e.clientY; } });
document.addEventListener('pointerup', e => {
  if (sx == null) return;
  const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
  if (presets.length > 1 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    const i = presets.indexOf(preset) + (dx < 0 ? 1 : -1);
    setPreset(presets[(i + presets.length) % presets.length]);
  }
});

$$('.ranges .tab').forEach(t => {
  t.classList.toggle('active', t.dataset.range === range);
  t.addEventListener('click', () => {
    range = t.dataset.range; localSet('range', range);
    $$('.ranges .tab').forEach(x => x.classList.toggle('active', x === t));
    render();
  });
});

// ---------- clock, wake lock, fullscreen, burn-in shift ----------
function tick() { $('#clock').textContent = hhmm(Date.now()); }

let wakeLock = null;
async function keepAwake() {
  if ('wakeLock' in navigator && window.isSecureContext) {
    try { if (!wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } }
    catch { /* needs a user gesture */ }
  } else videoWake(); // plain http: no Wake Lock API (see README: Chrome flag / Auto-Lock)
}
// Fallback: an invisible, muted, full-screen video made from a canvas. Chrome on Android keeps
// the screen on while a large video is playing in the visible page.
let wakeVideo = null;
function videoWake() {
  try {
    if (!wakeVideo) {
      const c = document.createElement('canvas'); c.width = c.height = 16;
      const g = c.getContext('2d');
      let n = 0;
      const paint = () => { g.fillStyle = (n++ % 2) ? '#000000' : '#010101'; g.fillRect(0, 0, 16, 16); };
      paint(); setInterval(paint, 10000);
      if (!c.captureStream) return;
      wakeVideo = document.createElement('video');
      wakeVideo.className = 'wake';
      wakeVideo.muted = true; wakeVideo.playsInline = true; wakeVideo.setAttribute('aria-hidden', 'true');
      wakeVideo.srcObject = c.captureStream(1);
      document.body.appendChild(wakeVideo);
    }
    if (wakeVideo.paused) wakeVideo.play().catch(() => {});
  } catch { /* ignore */ }
}
function needFullscreen() {
  const standalone = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
  return !standalone && !document.fullscreenElement && document.fullscreenEnabled && /Android/i.test(navigator.userAgent);
}
function updateOverlay() { $('#overlay').hidden = !needFullscreen(); }
$('#overlay').addEventListener('click', async () => {
  try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { /* ignore */ }
  keepAwake(); updateOverlay();
});
document.addEventListener('fullscreenchange', updateOverlay);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { keepAwake(); poll(); } });
document.addEventListener('pointerdown', keepAwake);

// Shift the UI by a few pixels every few minutes to limit OLED burn-in.
function shift() {
  const x = Math.round(Math.random() * 6 - 3), y = Math.round(Math.random() * 6 - 3);
  $('#shift').style.transform = `translate(${x}px, ${y}px)`;
}

matchMedia('(orientation: portrait)').addEventListener('change', setColumns);
let resizeT = null;
addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { render(); renderPc(); }, 150); });

// Start (again after pairing): config first, then buttons and data. Retries while the PC is unreachable.
async function start() {
  try {
    await loadUi();
    await loadButtons();
    poll(); pollState();
  } catch { if (!unpaired) setTimeout(start, 3000); }
}

tick(); setInterval(tick, 5000);
setPreset(preset);
start();
setInterval(poll, 5000); setInterval(pollState, 1000); setInterval(pollPc, 2000); setInterval(pollNet, 2000);
setInterval(npProgress, 1000);
setInterval(render, 30000);
setInterval(shift, 180000);
keepAwake(); updateOverlay();
// Reload config (layout, widgets, buttons) every minute, so config.json edits show up without touching the device.
setInterval(() => { if (!unpaired) start(); }, 60000);
