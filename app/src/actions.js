// Executes whitelisted button actions from config.json. The phone only sends a button id.
const { spawn } = require('child_process');
const path = require('path');

const VK = { playpause: 0xB3, next: 0xB0, prev: 0xB1, stop: 0xB2, mute: 0xAD, voldown: 0xAE, volup: 0xAF };

// One long-lived PowerShell helper (src/winhost.ps1) so key presses and mic toggles are instant.
let host = null, nextId = 1, buf = '';
const pending = new Map();

function winHost() {
  if (host && host.exitCode === null) return host;
  // -MTA: the WinRT media calls (now playing) are awaited synchronously, which needs an MTA thread.
  host = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'winhost.ps1')], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  host.stdout.setEncoding('utf8');
  host.stdout.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      const sep = line.indexOf('|');
      const id = line.slice(0, sep), rest = line.slice(sep + 1);
      const p = pending.get(id);
      if (p) { pending.delete(id); clearTimeout(p.timer); rest.startsWith('error|') ? p.reject(new Error(rest.slice(6))) : p.resolve(rest); }
    }
  });
  host.stderr.on('data', d => console.error('[winhost]', d.toString().trim()));
  host.on('exit', () => {
    host = null;
    for (const p of pending.values()) p.reject(new Error('helper stopped'));
    pending.clear();
  });
  return host;
}

function call(...args) {
  return new Promise((resolve, reject) => {
    const id = String(nextId++);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('timeout')); }, 5000);
    pending.set(id, { resolve, reject, timer });
    winHost().stdin.write([id, ...args].join('\t') + '\n');
  });
}

function parseMic(res) {
  const [state, ...name] = res.split('|');
  return { pcMuted: state === 'muted', device: name.join('|') };
}

// ---- headset hardware mute (HID reports), see "headset" in config.json ----
const fs = require('fs');
const HS_FILE = path.join(__dirname, '..', 'data', 'headset-state.json');
let hsKnown = (() => { try { return JSON.parse(fs.readFileSync(HS_FILE, 'utf8')).state; } catch { return -1; } })();
let hsEnsuredAt = 0;

async function headsetState(hs) {
  if (!hs) return -1;
  if (Date.now() - hsEnsuredAt > 15000) { // (re)attach to the headset, e.g. after replugging the dongle
    hsEnsuredAt = Date.now();
    try { await call('hs-ensure', hs.vid, hs.pid, hs.prefix, hs.index); } catch { /* ignore */ }
  }
  const s = Number(await call('hs-get'));
  if (s !== -1 && s !== hsKnown) {
    hsKnown = s;
    try { fs.mkdirSync(path.dirname(HS_FILE), { recursive: true }); fs.writeFileSync(HS_FILE, JSON.stringify({ state: s, at: Date.now() })); } catch { /* ignore */ }
  }
  return hsKnown; // last known state survives restarts (the headset only reports on change)
}

async function micState(btn, res) {
  const s = parseMic(res);
  const hs = await headsetState(btn.headset).catch(() => -1);
  s.headsetMuted = hs === 1;
  s.muted = s.pcMuted || s.headsetMuted;
  s.source = s.pcMuted && s.headsetMuted ? 'headset + PC' : s.headsetMuted ? 'headset' : s.pcMuted ? 'PC' : '';
  return s;
}

// 'ctrl+shift+m' -> virtual-key codes. Letters, digits, F1-F24 and the names below.
const NAMED = { ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5B, cmd: 0x5B, enter: 0x0D, esc: 0x1B, escape: 0x1B,
  tab: 0x09, space: 0x20, backspace: 0x08, delete: 0x2E, del: 0x2E, insert: 0x2D, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, printscreen: 0x2C, ...VK };
function hotkeyCodes(keys) {
  const parts = String(keys || '').toLowerCase().split('+').map(x => x.trim()).filter(Boolean);
  if (!parts.length || parts.length > 5) throw new Error('hotkey: set "keys", e.g. "ctrl+shift+m"');
  return parts.map(k => {
    if (NAMED[k] !== undefined) return NAMED[k];
    if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
    const f = k.match(/^f([1-9]|1\d|2[0-4])$/);
    if (f) return 0x6F + Number(f[1]);
    throw new Error('hotkey: unknown key ' + k);
  });
}

function expandEnv(s) {
  return String(s).replace(/%([^%]+)%/g, (m, n) => process.env[n] ?? m);
}

function launch(btn) {
  const target = expandEnv(btn.target);
  const args = (btn.args || []).map(expandEnv);
  // `start` resolves apps on PATH, App Paths, URLs, protocol handlers, folders and shell:AppsFolder.
  const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', target, ...args], {
    detached: true, stdio: 'ignore', windowsHide: true, cwd: btn.cwd ? expandEnv(btn.cwd) : undefined,
  });
  child.unref();
}

function runScript(btn) {
  const child = spawn('cmd.exe', ['/d', '/c', expandEnv(btn.command)], {
    detached: true, stdio: 'ignore', windowsHide: !btn.showWindow, cwd: btn.cwd ? expandEnv(btn.cwd) : undefined,
  });
  child.unref();
}

// Returns optional state for the button (e.g. { muted }).
async function runAction(btn) {
  switch (btn.type) {
    case 'media': {
      const vk = VK[btn.key];
      if (vk === undefined) throw new Error('Unknown media key: ' + btn.key);
      await call('key', vk);
      return null;
    }
    case 'mic': {
      // The headset's own mute can't be switched from the PC, so the button toggles the Windows mute.
      const cur = parseMic(await call('mic-get', btn.device || ''));
      return micState(btn, await call('mic-set', btn.device || '', cur.pcMuted ? 0 : 1));
    }
    case 'hotkey': await call('combo', hotkeyCodes(btn.keys).join(',')); return null;
    case 'launch': launch(btn); return null;
    case 'script': runScript(btn); return null;
    default: throw new Error('Unknown button type: ' + btn.type);
  }
}

// Current state of stateful buttons, keyed by button id.
async function buttonStates(buttons) {
  const out = {};
  for (const b of buttons) {
    if (b.type === 'mic') {
      try { out[b.id] = await micState(b, await call('mic-get', b.device || '')); } catch (e) { out[b.id] = { error: e.message }; }
    }
  }
  return out;
}

function warmUp() { try { winHost(); } catch (e) { console.error(e); } }

// ---- small cached readers used by /api/live and /api/net ----
function cached(ms, fn) {
  let val = null, at = 0, inflight = null;
  return () => {
    if (!inflight && Date.now() - at > ms) {
      inflight = fn().then(v => { val = v; at = Date.now(); }, () => { at = Date.now(); }).finally(() => { inflight = null; });
    }
    return inflight && !val ? inflight.then(() => val) : Promise.resolve(val);
  };
}
const idleMs = cached(900, async () => Number(await call('idle')));
let mediaApps = '';
const mediaCached = cached(1800, async () => { try { return JSON.parse(await call('media', mediaApps)); } catch { return null; } });
// apps: list of app-id fragments to show (config "media.apps", e.g. ["TIDAL"]); empty = any app.
function media(apps) { mediaApps = (apps || []).join(','); return mediaCached(); }
const netApps = cached(30000, async () => { try { const r = JSON.parse(await call('net-apps')); return Array.isArray(r) ? r : [r]; } catch { return null; } });
async function mediaArt() {
  const r = await call('media-art');
  const i = r.indexOf('|');
  return i > 0 ? { type: r.slice(0, i) || 'image/png', data: Buffer.from(r.slice(i + 1), 'base64') } : null;
}
let netHost = '1.1.1.1';
const net = cached(1500, async () => { try { return JSON.parse(await call('net-get', netHost)); } catch { return {}; } });
function netStats(host) { if (host) netHost = host; return net(); }

module.exports = { runAction, buttonStates, warmUp, idleMs, media, mediaArt, netStats, netApps };
