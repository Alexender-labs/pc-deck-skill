#!/usr/bin/env node
// PC Deck: builds config.json from the questionnaire answers + what detect.ps1 found.
// Deterministic: same inputs, same output. Prints a short report (warnings, what was turned off) on stderr.
//
//   node build-config.js --detect detect.json --answers answers.json --out <AppDir>/config.json
//   node build-config.js --example --out config.example.json      (no detection, generic defaults)
//
// answers.json: every field is optional; see references/questionnaire.md for the full schema.
'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const arg = name => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined; };
const flag = name => args.includes('--' + name);
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));

const example = flag('example');
const detect = example ? null : (arg('detect') ? readJson(arg('detect')) : null);
const answers = arg('answers') ? readJson(arg('answers')) : {};
const out = arg('out');
const notes = [];   // shown to the user by the agent
const warn = m => notes.push(m);

// PowerShell 5.1 sometimes turns 1-element arrays into objects: always normalize.
const list = v => Array.isArray(v) ? v : v == null ? [] : [v];
const get = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
const bool = (v, d) => typeof v === 'boolean' ? v : d;

// ---------- what this PC has (everything "available" when building the generic example) ----------
const has = {
  claude: example || !!get(detect, 'claude.available'),
  codex: example || !!get(detect, 'codex.available'),
  nvidia: example || !!get(detect, 'gpu.nvidia'),
  lhm: example || list(get(detect, 'lhm.installedIn')).length > 0,
};

// ---------- widgets ----------
const wantW = { claude: true, codex: true, pc: true, network: true, ...(answers.widgets || {}) };
const widgets = {
  claude: !!wantW.claude && has.claude,
  codex: !!wantW.codex && has.codex,
  pc: !!wantW.pc,
  network: !!wantW.network,
};
if (wantW.claude && !has.claude) warn('Claude Code was not found on this PC: the Claude widget is off.');
if (wantW.codex && !has.codex) warn('Codex was not found on this PC: the Codex widget is off.');

const pc = {
  gpu: has.nvidia && get(answers, 'pc.gpu') !== false,
  cpuTemp: has.lhm && get(answers, 'pc.cpuTemp') !== false,
  lhmPort: Number(get(answers, 'pc.lhmPort')) || 8085,
};
if (widgets.pc && !has.nvidia) warn('No NVIDIA GPU (nvidia-smi) found: the GPU panel is hidden; the CPU panel fills the space.');
if (widgets.pc && !has.lhm) warn('LibreHardwareMonitor not found: CPU temperature is off (the CPU panel shows RAM instead).');

// ---------- connection ----------
const usbAdapters = list(get(detect, 'usb.adapters'));
const connection = {
  usb: bool(get(answers, 'connection.usb'), true),
  wifi: bool(get(answers, 'connection.wifi'), false),
};
if (get(answers, 'connection.wifiAdapter')) connection.wifiAdapter = String(answers.connection.wifiAdapter);
if (!example && connection.usb && !usbAdapters.length) {
  warn(get(detect, 'usb.applePluggedIn') && !get(detect, 'usb.appleDriver')
    ? 'An Apple device is plugged in but no USB network adapter exists: install Apple\'s "Apple Devices" app (driver) and turn on Personal Hotspot.'
    : 'No USB tethering adapter right now: turn on USB tethering / Personal Hotspot on the device, then re-run detect.ps1.');
}

// ---------- theme ----------
const PRESETS = ['indigo', 'amoled', 'graphite', 'light'];
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const TOKENS = ['bg', 'panel', 'tile', 'tilePress', 'line', 'track', 'text', 'muted', 'faint', 'knob', 'claude', 'codex', 'cpu', 'gpu',
  'net', 'net2', 'ok', 'warn', 'bad', 'badBg', 'badText', 'notice', 'noticeWait', 'overlay'];
const themeIn = answers.theme || {};
const theme = { preset: PRESETS.includes(themeIn.preset) ? themeIn.preset : 'indigo', colors: {} };
if (themeIn.preset && !PRESETS.includes(themeIn.preset)) warn(`Unknown theme "${themeIn.preset}": using indigo.`);
for (const [k, v] of Object.entries(themeIn.colors || {})) {
  if (!TOKENS.includes(k)) warn(`Unknown color token "${k}" ignored.`);
  else if (!COLOR.test(String(v))) warn(`Color "${k}": "${v}" is not a #hex color, ignored.`);
  else theme.colors[k] = String(v).toLowerCase();
}

// ---------- layout ----------
const L = answers.layout || {};
const DECK = ['right', 'left', 'top', 'bottom', 'only', 'none'];
const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const device = answers.device || 'android-phone';
const tablet = /tablet|ipad/.test(device);
const layout = {
  deck: DECK.includes(L.deck) ? L.deck : 'right',
  deckShare: Math.max(0.2, Math.min(0.8, Number(L.deckShare) || 0.45)),
  columns: {
    landscape: clampInt(get(L, 'columns.landscape'), 1, 8, tablet ? 4 : 3),
    portrait: clampInt(get(L, 'columns.portrait'), 1, 8, tablet ? 5 : 4),
  },
  footer: { brand: true, tabs: true, nowPlaying: true, clock: true, ...(L.footer || {}) },
};
if (!widgets.claude && !widgets.codex && !widgets.pc && !widgets.network && layout.deck !== 'only') {
  layout.deck = 'only';
  warn('All widgets are off: the layout is buttons only.');
}

// ---------- buttons ----------
const firstHeadset = list(get(detect, 'audio.headsets'))[0] || null;
const mic = answers.mic || {};
const micDevice = mic.device != null ? String(mic.device) : (firstHeadset ? firstHeadset.micMatch : '');
const launchOr = (startApp, fallback) => (startApp && startApp.target) || fallback;

const DEFAULTS = {
  playpause: { label: 'Play / Pause', icon: '⏯', type: 'media', key: 'playpause' },
  prev: { label: 'Previous', icon: '⏮', type: 'media', key: 'prev' },
  next: { label: 'Next', icon: '⏭', type: 'media', key: 'next' },
  mic: { label: 'Mic on', icon: '🎙', onLabel: 'Mic off', onIcon: '🎙', type: 'mic' },
  voldown: { label: 'Vol −', icon: '🔉', type: 'media', key: 'voldown', repeat: true },
  volup: { label: 'Vol +', icon: '🔊', type: 'media', key: 'volup', repeat: true },
  claude: { label: 'Claude', icon: '✳', type: 'launch' },
  codex: { label: 'Codex', icon: '◎', type: 'launch' },
  spotify: { label: 'Spotify', icon: '♫', type: 'launch' },
  terminal: { label: 'Terminal', icon: '⌨', type: 'launch' },
  documents: { label: 'Documents', icon: '📁', type: 'launch', target: 'shell:Personal' },
  browser: { label: 'Browser', icon: '🌐', type: 'launch' },
  taskmgr: { label: 'Task Manager', icon: '📊', type: 'launch', target: 'taskmgr' },
};
const DEFAULT_ORDER = Object.keys(DEFAULTS);

function defaultButton(id) {
  const b = { id, ...DEFAULTS[id] };
  switch (id) {
    case 'mic':
      if (micDevice) b.device = micDevice;
      if (firstHeadset && mic.headsetSync !== false && (!micDevice || firstHeadset.micMatch === micDevice)) {
        b.headset = { vid: firstHeadset.vid, pid: firstHeadset.pid, prefix: firstHeadset.prefix, index: firstHeadset.index };
      }
      if (!example && !list(get(detect, 'audio.microphones')).length) warn('No microphone found: the Mic button shows dimmed until one is connected.');
      break;
    case 'claude':
      b.target = launchOr(get(detect, 'claude.startApp'), 'https://claude.ai');
      if (!example && !get(detect, 'claude.startApp')) warn('Claude desktop app not found: the Claude button opens claude.ai in the browser.');
      break;
    case 'codex':
      b.target = launchOr(get(detect, 'codex.startApp'), 'https://chatgpt.com/codex');
      if (!example && !get(detect, 'codex.startApp')) warn('Codex app not found: the Codex button opens chatgpt.com/codex in the browser.');
      break;
    case 'spotify':
      b.target = launchOr(get(detect, 'spotify.startApp'), get(detect, 'spotify.exe') || 'https://open.spotify.com');
      if (!example && !get(detect, 'spotify.installed')) warn('Spotify not found: the Spotify button opens open.spotify.com.');
      break;
    case 'terminal':
      b.target = example || get(detect, 'apps.windowsTerminal') ? 'wt.exe' : 'powershell.exe';
      break;
    case 'browser':
      b.target = typeof answers.browserUrl === 'string' && /^https?:\/\//i.test(answers.browserUrl) ? answers.browserUrl : 'https://www.google.com';
      break;
  }
  return b;
}

const MEDIA_KEYS = ['playpause', 'next', 'prev', 'stop', 'mute', 'volup', 'voldown'];
function checkCustom(b, i) {
  const where = `custom button #${i + 1}`;
  if (!b || typeof b !== 'object') { warn(`${where} ignored: not an object.`); return null; }
  const c = { ...b };
  c.id = String(c.id || c.label || 'custom' + (i + 1)).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'custom' + (i + 1);
  c.label = String(c.label || c.id);
  if (!c.icon) c.icon = '•';
  if (c.color && !COLOR.test(String(c.color))) { warn(`${where}: color "${c.color}" ignored.`); delete c.color; }
  switch (c.type) {
    case 'launch': if (!c.target) { warn(`${where} (${c.label}) ignored: "launch" needs "target".`); return null; } break;
    case 'script': if (!c.command) { warn(`${where} (${c.label}) ignored: "script" needs "command".`); return null; } break;
    case 'hotkey': if (!c.keys) { warn(`${where} (${c.label}) ignored: "hotkey" needs "keys", e.g. "ctrl+shift+m".`); return null; } break;
    case 'media': if (!MEDIA_KEYS.includes(c.key)) { warn(`${where} (${c.label}) ignored: media "key" must be one of ${MEDIA_KEYS.join(', ')}.`); return null; } break;
    case 'mic': break;
    default: warn(`${where} (${c.label}) ignored: unknown type "${c.type}".`); return null;
  }
  return c;
}

const B = answers.buttons || {};
const keep = Array.isArray(B.defaults) ? B.defaults.filter(id => DEFAULTS[id]) : DEFAULT_ORDER;
for (const id of Array.isArray(B.defaults) ? B.defaults : []) if (!DEFAULTS[id]) warn(`Unknown default button "${id}" ignored.`);
let buttons = keep.map(defaultButton);
list(B.custom).forEach((b, i) => { const c = checkCustom(b, i); if (c) buttons.push(c); });
// Unique ids (a custom button with the same id as a default gets a suffix).
const seen = new Set();
for (const b of buttons) { let id = b.id, n = 2; while (seen.has(id)) id = `${b.id}-${n++}`; b.id = id; seen.add(id); }
if (Array.isArray(B.order)) {
  const pos = id => { const i = B.order.indexOf(id); return i < 0 ? 1e6 : i; };
  buttons = buttons.map((b, i) => [b, i]).sort((x, y) => pos(x[0].id) - pos(y[0].id) || x[1] - y[1]).map(x => x[0]);
}
if (!buttons.length && layout.deck !== 'none') { layout.deck = 'none'; warn('No buttons: the layout is stats only.'); }

// ---------- the rest ----------
const config = {
  port: clampInt(answers.port, 1024, 65535, 8787),
  historyDays: 30,
  widgets,
  claudeLimits: widgets.claude && answers.claudeLimits !== false,
  pc,
  notifications: {
    claude: has.claude && get(answers, 'notifications.claude') !== false,
    codex: has.codex && get(answers, 'notifications.codex') !== false,
  },
  connection,
  theme,
  layout,
  screen: {
    awayAfterMin: clampInt(get(answers, 'screen.awayAfterMin'), 0, 1440, 5),
    nightFrom: /^\d{1,2}:\d{2}$/.test(get(answers, 'screen.nightFrom') || '') ? answers.screen.nightFrom : '23:00',
    nightTo: /^\d{1,2}:\d{2}$/.test(get(answers, 'screen.nightTo') || '') ? answers.screen.nightTo : '07:00',
    nightDim: Math.max(0.1, Math.min(1, Number(get(answers, 'screen.nightDim')) || 0.45)),
  },
  network: { pingHost: typeof get(answers, 'network.pingHost') === 'string' ? answers.network.pingHost : '1.1.1.1' },
  media: { apps: list(get(answers, 'media.apps')).map(String) },
  pricingNote: 'USD per 1M tokens, API-equivalent estimate for Claude Code. cacheWrite5m/1h default to 1.25x / 2x input, cacheRead to 0.1x input.',
  pricing: {
    'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
    'claude-fable-5': { input: 10, output: 50 },
    'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
    'claude-opus-5': { input: 5, output: 25 },
    'claude-opus-4': { input: 5, output: 25 },
    'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
    'claude-sonnet-5': { input: 2, output: 10 },
    'claude-sonnet-4': { input: 3, output: 15 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5 },
    'claude-haiku-4': { input: 1, output: 5 },
  },
  buttons,
};
// codex.exe is found at runtime (its Store folder changes with every update), so it is not pinned here.

// JSON has no comments, so the example file carries ready-to-copy snippets under "_examples"
// (the server ignores keys it doesn't know).
if (example) {
  config._examples = {
    _readme: 'Not used by the server. Copy a snippet into the real key above. Full reference: references/config-reference.md',
    micWithHeadsetSync: { id: 'mic', label: 'Mic on', icon: '🎙', onLabel: 'Mic off', onIcon: '🎙', type: 'mic', device: 'HyperX',
      headset: { vid: '03F0', pid: '06BE', prefix: '0D02030003', index: 5 },
      _note: 'HyperX Cloud III S only: follows the mute button on the headset. Other headsets: leave out "headset".' },
    launchApp: { id: 'tidal', label: 'Tidal', icon: '♫', type: 'launch', target: 'shell:AppsFolder\\com.squirrel.TIDAL.TIDAL',
      _note: 'AppIDs: run Get-StartApps in PowerShell. target can also be an .exe, a folder or a URL.' },
    launchFolder: { id: 'downloads', label: 'Downloads', icon: '⬇', type: 'launch', target: '%USERPROFILE%\\Downloads' },
    hotkey: { id: 'screenshot', label: 'Snip', icon: '✂', type: 'hotkey', keys: 'win+shift+s' },
    script: { id: 'lock', label: 'Lock PC', icon: '🔒', type: 'script', command: 'rundll32.exe user32.dll,LockWorkStation' },
    nowPlayingOnlyTidal: { media: { apps: ['TIDAL'] } },
    customColors: { theme: { preset: 'amoled', colors: { claude: '#ff7a45', bg: '#000000' } } },
  };
}

const json = JSON.stringify(config, null, 2) + '\n';
if (out) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, json);
}
else process.stdout.write(json);

const summary = {
  wrote: out ? path.resolve(out) : null,
  widgets, pc: { gpu: pc.gpu, cpuTemp: pc.cpuTemp }, connection, theme: theme.preset,
  layout: layout.deck, buttons: buttons.map(b => b.id), notes,
};
process.stderr.write(JSON.stringify(summary, null, 2) + '\n');
