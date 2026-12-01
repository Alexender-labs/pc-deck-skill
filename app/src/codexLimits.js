// Polls Codex plan limits (5h / weekly) live by asking Codex itself: it starts
// `codex app-server` briefly and sends the `account/rateLimits/read` request.
// Codex handles its own login, so this file never reads or sees any token.
// Session logs only carry limits while a session runs on this PC, so usage from
// the cloud, web, or another device would otherwise show up late or not at all.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const CACHE_FILE = path.join(__dirname, '..', 'data', 'codex-limits.json');
const EVERY = 3 * 60e3;
const TIMEOUT = 15000;

let state = loadCache();   // { observedAt, plan, primary, secondary, source }
let status = 'idle';       // idle | ok | no-codex | no-login | error
let nextAt = 0, backoff = EVERY, inflight = null;
let exe = null, override = null;

function loadCache() { try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return null; } }
function saveCache() {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(state));
  } catch { /* ignore */ }
}

// The Store app's folder name contains its version, so it is looked up each time it's missing.
function findExe() {
  if (override) return Promise.resolve(override);
  return new Promise(resolve => {
    const ps = "$p=(Get-AppxPackage OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation; if ($p) { Join-Path $p 'app\\resources\\codex.exe' }";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15000 }, (err, out) => {
      const p = String(out || '').trim();
      resolve(!err && p && fs.existsSync(p) ? p : 'codex'); // fall back to a `codex` on PATH
    });
  });
}

function killTree(p) {
  if (p.exitCode !== null || p.killed) return;
  execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {});
}

function ask(bin) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['app-server'], { windowsHide: true });
    let buf = '', done = false;
    const finish = (err, val) => {
      if (done) return; done = true;
      clearTimeout(timer);
      try { p.stdin.end(); } catch { /* ignore */ }
      setTimeout(() => killTree(p), 2000); // let it exit on its own first
      err ? reject(err) : resolve(val);
    };
    const timer = setTimeout(() => { finish(new Error('timeout')); killTree(p); }, TIMEOUT);
    p.on('error', e => finish(e));
    p.on('exit', () => finish(new Error('codex exited')));
    p.stderr.resume();
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) msg.error ? finish(Object.assign(new Error(msg.error.message || 'rpc error'), { rpc: msg.error })) : finish(null, msg.result);
      }
    });
    const send = o => p.stdin.write(JSON.stringify(o) + '\n');
    send({ method: 'initialize', id: 0, params: { clientInfo: { name: 'pc_deck', title: 'PC Deck', version: '1.0.0' } } });
    send({ method: 'initialized' });
    send({ method: 'account/rateLimits/read', id: 1 });
  });
}

const win = w => w && w.usedPercent != null
  ? { usedPercent: Number(w.usedPercent), windowMinutes: w.windowDurationMins || null, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null }
  : null;

async function poll() {
  if (!exe) exe = await findExe();
  try {
    const res = await ask(exe);
    const rl = (res && (res.rateLimitsByLimitId && res.rateLimitsByLimitId.codex)) || (res && res.rateLimits);
    if (!rl) { status = 'no-login'; return; }
    state = { observedAt: Date.now(), plan: rl.planType || null, primary: win(rl.primary), secondary: win(rl.secondary), source: 'codex' };
    saveCache();
    status = 'ok';
    backoff = EVERY;
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EACCES') { status = 'no-codex'; exe = null; }
    else status = /auth|login|unauthor/i.test(e.message) ? 'no-login' : 'error';
    backoff = Math.min(backoff * 2, 30 * 60e3);
    console.error('[codex-limits]', e.message);
  }
}

// Called on each dashboard refresh; polls in the background at most every 3 minutes.
function getCodexLiveLimits(config) {
  override = (config && config.codexExe) || null;
  const now = Date.now();
  if (!inflight && now >= nextAt) {
    nextAt = now + backoff;
    inflight = poll().finally(() => { inflight = null; if (status !== 'ok') nextAt = Date.now() + backoff; });
  }
  return state ? { ...state, status } : null;
}

module.exports = { getCodexLiveLimits };
