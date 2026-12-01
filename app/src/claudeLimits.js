// Polls Claude plan limits (5h / weekly) from the same endpoint Claude Code uses.
// Unofficial endpoint: may change without notice. The token is read from Claude Code's
// login file on every poll and is never logged, stored elsewhere, or refreshed here
// (refreshing could log Claude Code out). If the token has expired, the last value is kept.
const fs = require('fs');
const path = require('path');
const os = require('os');

const CRED_FILE = path.join(os.homedir(), '.claude', '.credentials.json');
const CACHE_FILE = path.join(__dirname, '..', 'data', 'claude-limits.json');
const URL = 'https://api.anthropic.com/api/oauth/usage';
const EVERY = 2 * 60e3;

let state = loadCache();     // { observedAt, plan, primary, secondary }
let status = 'idle';         // idle | ok | expired | no-login | error
let nextAt = 0, backoff = EVERY, inflight = null;

function loadCache() { try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return null; } }
function saveCache() {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(state));
  } catch { /* ignore */ }
}

function readLogin() {
  try { return JSON.parse(fs.readFileSync(CRED_FILE, 'utf8')).claudeAiOauth || null; } catch { return null; }
}

function win(w, minutes) {
  if (!w || w.utilization == null) return null;
  return { usedPercent: Number(w.utilization), windowMinutes: minutes, resetsAt: w.resets_at ? Date.parse(w.resets_at) : null };
}

async function poll() {
  const login = readLogin();
  if (!login || !login.accessToken) { status = 'no-login'; return; }
  if (login.expiresAt && login.expiresAt < Date.now()) { status = 'expired'; return; }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(URL, {
      headers: { Authorization: 'Bearer ' + login.accessToken, 'anthropic-beta': 'oauth-2025-04-20', 'Content-Type': 'application/json' },
      signal: ctl.signal,
    });
    if (r.status === 401 || r.status === 403) { status = 'expired'; return; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    state = {
      observedAt: Date.now(),
      plan: login.subscriptionType || null,
      primary: win(j.five_hour, 300),
      secondary: win(j.seven_day, 10080),
      source: 'api',
    };
    saveCache();
    status = 'ok';
    backoff = EVERY;
  } catch (e) {
    status = 'error';
    backoff = Math.min(backoff * 2, 30 * 60e3);
    console.error('[claude-limits]', e.message);
  } finally { clearTimeout(t); }
}

// Called on each dashboard refresh; polls in the background at most every 5 minutes.
function getClaudeApiLimits() {
  const now = Date.now();
  if (!inflight && now >= nextAt) {
    nextAt = now + backoff;
    inflight = poll().finally(() => { inflight = null; if (status !== 'ok') nextAt = Date.now() + backoff; });
  }
  return state ? { ...state, status } : null;
}

module.exports = { getClaudeApiLimits };
