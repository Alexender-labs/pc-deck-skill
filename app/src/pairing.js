// Pairing for devices on the USB (or opt-in Wi-Fi) network: the PC shows a 6-digit code (on the local-only page
// http://localhost:8787/pair), the phone types it once and receives a long random token in a
// cookie. Only SHA-256 hashes of tokens are stored on disk.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, '..', 'data', 'paired.json');
const CODE_TTL = 10 * 60e3;
const MAX_TRIES = 5;
const COOKIE = 'deck';

let devices = load();          // [{ hash, name, pairedAt, lastSeen }]
let code = null;               // { value, expires, tries }

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; } }
function save() {
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(devices, null, 2)); }
  catch { /* ignore */ }
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function newCode() {
  code = { value: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expires: Date.now() + CODE_TTL, tries: 0 };
  return code;
}
function currentCode() { return code && code.expires > Date.now() ? code : newCode(); }

function cookieToken(req) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})'));
  return m ? m[1] : null;
}

let seenSaveT = null;
function isPaired(req) {
  const t = cookieToken(req);
  if (!t) return false;
  const h = sha(t);
  const d = devices.find(x => typeof x.hash === 'string' && x.hash.length === 64 && crypto.timingSafeEqual(Buffer.from(x.hash, 'hex'), Buffer.from(h, 'hex')));
  if (!d) return false;
  d.lastSeen = Date.now();
  if (!seenSaveT) seenSaveT = setTimeout(() => { seenSaveT = null; save(); }, 60e3);
  return true;
}

// Returns { ok, cookie } or { ok:false, error }.
function tryPair(input, userAgent) {
  if (!code || code.expires <= Date.now()) return { ok: false, error: 'The code has expired. On the PC, press "New code" on the pairing page.' };
  if (code.tries >= MAX_TRIES) return { ok: false, error: 'Too many attempts. On the PC, press "New code" on the pairing page.' };
  const a = Buffer.from(String(input || '').replace(/\D/g, '').padEnd(6, 'x').slice(0, 6));
  const b = Buffer.from(code.value);
  if (!crypto.timingSafeEqual(a, b)) { code.tries++; return { ok: false, error: 'Wrong code.' }; }
  code = null; // one-time
  const token = crypto.randomBytes(32).toString('hex');
  devices.push({ hash: sha(token), name: deviceName(userAgent), pairedAt: Date.now(), lastSeen: Date.now() });
  save();
  return { ok: true, cookie: `${COOKIE}=${token}; Path=/; Max-Age=${5 * 365 * 86400}; HttpOnly; SameSite=Strict` };
}

// A readable name from the User-Agent: Android model, iPhone, iPad, or a generic name.
function deviceName(ua) {
  ua = String(ua || '');
  const model = (ua.match(/;\s*([^;)]+?)\s+Build\//) || [])[1];
  if (model) return model.slice(0, 60);
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile/.test(ua))) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  return 'device';
}

function listDevices() { return devices.map(({ name, pairedAt, lastSeen }) => ({ name, pairedAt, lastSeen })); }
function revokeAll() { devices = []; save(); }

module.exports = { currentCode, newCode, isPaired, tryPair, listDevices, revokeAll };
