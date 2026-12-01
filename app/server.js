// PC Deck server: usage stats + stream-deck buttons for a phone or tablet. No dependencies.
// Listens on 127.0.0.1 (this PC) and on the PC's address in the USB-tethering network of the
// phone (and, only if config.connection.wifi is true, on the PC's local Wi-Fi/LAN address).
// Devices on those networks must be paired first (6-digit code shown on http://localhost:<port>/pair).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { getUsage } = require('./src/usage');
const { runAction, buttonStates, warmUp, idleMs, media, mediaArt, netStats, netApps } = require('./src/actions');
const notices = require('./src/notices');
const { getPcStats } = require('./src/pcstats');
const { watchNets } = require('./src/usbnet');
const pairing = require('./src/pairing');
const theme = require('./src/theme');

const ROOT = __dirname;
const CONFIG_FILE = process.env.PCDECK_CONFIG ? path.resolve(process.env.PCDECK_CONFIG) : path.join(ROOT, 'config.json');
const PUBLIC = path.join(ROOT, 'public');

let config = loadConfig();
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
  catch (e) { console.error('config.json missing or invalid:', e.message); return config || { port: 8787, buttons: [], pricing: {} }; }
}
fs.watchFile(CONFIG_FILE, { interval: 1000 }, () => { config = loadConfig(); console.log('config.json reloaded'); });
const port = Number(process.env.PCDECK_PORT) || config.port || 8787;

const widgets = () => ({ claude: true, codex: true, pc: true, network: true, ...(config.widgets || {}) });

let cached = null, cachedAt = 0, building = false;
function usage() {
  if (!cached || Date.now() - cachedAt > 4000) {
    if (!building) {
      building = true;
      try { cached = getUsage(config); cachedAt = Date.now(); }
      catch (e) { console.error('usage error', e); }
      finally { building = false; }
    }
  }
  return cached;
}

// What the page should show (widgets, layout, footer, screen).
function uiConfig() {
  const L = config.layout || {};
  return {
    widgets: widgets(),
    layout: {
      deck: ['right', 'left', 'top', 'bottom', 'only', 'none'].includes(L.deck) ? L.deck : 'right',
      deckShare: Math.max(0.2, Math.min(0.8, Number(L.deckShare) || 0.45)),
      columns: { landscape: 3, portrait: 4, ...(L.columns || {}) },
      footer: { brand: true, tabs: true, nowPlaying: true, clock: true, ...(L.footer || {}) },
    },
    pc: { gpu: (config.pc || {}).gpu !== false, cpuTemp: (config.pc || {}).cpuTemp !== false },
    screen: config.screen || {},
  };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function send(res, code, body, type = 'application/json', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 2048) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.setEncoding('utf8');
    req.on('data', c => { s += c; if (s.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(s));
    req.on('error', reject);
  });
}

let nets = []; // [{ kind: 'usb' | 'wifi', alias, ip }] currently reachable addresses
const urlFor = ip => `http://${ip}${port === 80 ? '' : ':' + port}`;
const isLoopback = a => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
const plain = a => String(a || '').replace(/^::ffff:/, '');

function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const local = isLoopback(req.socket.localAddress);
  const [host, hostPort] = (req.headers.host || '').split(':');
  // Only accept requests addressed to the exact address they arrived on (blocks DNS rebinding).
  const own = plain(req.socket.localAddress);
  const okHost = local ? ['localhost', '127.0.0.1'].includes(host)
    : host === own && nets.some(n => n.ip === own) && String(hostPort || 80) === String(port);
  if (!okHost) return send(res, 403, { error: 'forbidden' });
  const ownOrigins = local ? [`http://localhost:${port}`, `http://127.0.0.1:${port}`] : [urlFor(own)];
  const sameOrigin = () => !req.headers.origin || ownOrigins.includes(req.headers.origin);

  // --- pairing ---
  if (url.pathname === '/pair' || url.pathname === '/api/pair-info') {
    if (!local) return send(res, 403, { error: 'only from this PC' });
    if (url.pathname === '/pair') return serveFile(res, path.join(PUBLIC, 'pair.html'));
    if (url.searchParams.get('new') === '1') pairing.newCode();
    const c = pairing.currentCode();
    return send(res, 200, { urls: nets.map(n => ({ kind: n.kind, adapter: n.alias, url: urlFor(n.ip) })),
      wifiEnabled: (config.connection || {}).wifi === true, code: c.value, expires: c.expires, devices: pairing.listDevices() });
  }
  if (url.pathname === '/api/pair-revoke' && req.method === 'POST') {
    if (!local || !sameOrigin() || req.headers['x-deck'] !== '1') return send(res, 403, { error: 'forbidden' });
    pairing.revokeAll();
    return send(res, 200, { ok: true });
  }
  if (url.pathname === '/api/pair' && req.method === 'POST') {
    if (local) return send(res, 200, { ok: true });
    if (!sameOrigin() || req.headers['x-deck'] !== '1') return send(res, 403, { error: 'forbidden' });
    readBody(req).then(b => {
      let code = ''; try { code = JSON.parse(b).code; } catch { /* ignore */ }
      const r = pairing.tryPair(code, req.headers['user-agent']);
      if (!r.ok) return send(res, 401, { error: r.error });
      console.log('Device paired');
      send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': r.cookie });
    }, () => send(res, 400, { error: 'bad request' }));
    return;
  }

  // --- notices from Claude Code hooks (hooks/deck-notify.js): only from this PC ---
  if (url.pathname === '/api/notify' && req.method === 'POST') {
    if (!local || !sameOrigin() || req.headers['x-deck'] !== '1') return send(res, 403, { error: 'forbidden' });
    readBody(req, 8192).then(b => {
      let d = {}; try { d = JSON.parse(b); } catch { /* ignore */ }
      if (d.clear) notices.clearSession(d.tool, d.session); else notices.add(d);
      send(res, 200, { ok: true });
    }, () => send(res, 400, { error: 'bad request' }));
    return;
  }

  // --- theme: colors only, no secrets, so it also styles the pairing screen ---
  if (url.pathname === '/theme.css') return send(res, 200, theme.css(config.theme), 'text/css; charset=utf-8');

  // --- API: devices on the USB / Wi-Fi network must be paired ---
  if (url.pathname.startsWith('/api/')) {
    if (!local && !pairing.isPaired(req)) return send(res, 401, { error: 'not paired' });
    const w = widgets();
    if (url.pathname === '/api/ui') return send(res, 200, uiConfig());
    if (url.pathname === '/api/usage') return send(res, 200, usage() || {});
    // Everything the device refreshes every second: button states, PC idle time, now playing, notices.
    if (url.pathname === '/api/live') {
      const n = config.notifications || {};
      const lf = (config.layout || {}).footer || {};
      Promise.all([
        buttonStates(config.buttons || []).catch(() => ({})),
        idleMs().catch(() => -1),
        lf.nowPlaying === false ? null : media((config.media || {}).apps).catch(() => null),
      ]).then(([buttons, idle, np]) => send(res, 200, {
        buttons, idleMs: idle, media: np, screen: config.screen || {},
        notices: notices.get().filter(x => n[x.tool] !== false),
      }));
      return;
    }
    if (url.pathname === '/api/notices/dismiss' && req.method === 'POST') {
      if (!sameOrigin() || req.headers['x-deck'] !== '1') return send(res, 403, { error: 'forbidden' });
      readBody(req).then(b => { let d = {}; try { d = JSON.parse(b); } catch { /* ignore */ } notices.dismiss(d.id); send(res, 200, { ok: true }); },
        () => send(res, 400, { error: 'bad request' }));
      return;
    }
    if (url.pathname === '/api/media/art') {
      mediaArt().then(a => a && /^image\/[a-z0-9.+-]+$/i.test(a.type) ? send(res, 200, a.data, a.type) : send(res, 404, 'none', 'text/plain'),
        () => send(res, 404, 'none', 'text/plain'));
      return;
    }
    if (url.pathname === '/api/media/toggle' && req.method === 'POST') {
      if (!sameOrigin() || req.headers['x-deck'] !== '1') return send(res, 403, { error: 'forbidden' });
      runAction({ type: 'media', key: 'playpause' }).then(() => send(res, 200, { ok: true }), e => send(res, 500, { error: e.message }));
      return;
    }
    if (url.pathname === '/api/net') {
      if (!w.network) return send(res, 404, { error: 'network widget is off' });
      Promise.all([netStats((config.network || {}).pingHost).catch(() => ({})), netApps().catch(() => null)])
        .then(([n, apps]) => send(res, 200, { ...(n || {}), usage: apps }));
      return;
    }
    if (url.pathname === '/api/buttons') {
      return send(res, 200, (config.buttons || []).map(({ id, label, icon, color, repeat, type, onLabel, onIcon }) =>
        ({ id, label, icon, color, repeat, type, onLabel, onIcon })));
    }
    if (url.pathname === '/api/pc') {
      if (!w.pc) return send(res, 404, { error: 'PC widget is off' });
      return send(res, 200, getPcStats(config.pc || {}));
    }
    if (url.pathname === '/api/state') {
      buttonStates(config.buttons || []).then(s => send(res, 200, s), e => send(res, 500, { error: e.message }));
      return;
    }
    if (url.pathname.startsWith('/api/press/') && req.method === 'POST') {
      // Block cross-site POSTs from other pages open in a browser.
      if (!sameOrigin() || req.headers['x-deck'] !== '1') return send(res, 403, { error: 'forbidden' });
      const id = decodeURIComponent(url.pathname.slice('/api/press/'.length));
      const btn = (config.buttons || []).find(b => b.id === id);
      if (!btn) return send(res, 404, { error: 'no such button' });
      runAction(btn).then(
        state => send(res, 200, { ok: true, state }),
        e => { console.error(e); send(res, 500, { error: e.message }); });
      return;
    }
    return send(res, 404, { error: 'not found' });
  }

  // --- static files (no secrets; the page asks for the pairing code when the API says 401) ---
  const p = url.pathname === '/' ? '/index.html' : url.pathname;
  if (p === '/pair.html') return send(res, 404, 'not found', 'text/plain');
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
  serveFile(res, file);
}

function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    send(res, 200, data, TYPES[path.extname(file)] || 'application/octet-stream');
  });
}

const server = http.createServer(handler);
// Exit code 2 = port already taken (usually PC Deck already runs): run-deck.cmd stops looping on it.
server.on('error', e => { console.error(`Cannot listen on 127.0.0.1:${port}: ${e.message}`); process.exit(e.code === 'EADDRINUSE' ? 2 : 1); });
server.listen(port, '127.0.0.1', () => {
  console.log(`PC Deck running: http://localhost:${port}  (pairing: http://localhost:${port}/pair)`);
  warmUp();
  buttonStates(config.buttons || []).catch(() => {}); // attaches to the headset right away
  usage();
});

// One extra listener per reachable address (USB tethering, and Wi-Fi/LAN only if enabled).
const listeners = new Map(); // ip -> http.Server
function bind(n, attempt = 0) {
  if (!nets.some(x => x.ip === n.ip) || listeners.has(n.ip)) return;
  const s = http.createServer(handler);
  s.on('error', e => {
    if (listeners.get(n.ip) === s) listeners.delete(n.ip);
    // A freshly added address can take a few seconds before it can be bound (EADDRNOTAVAIL).
    if (attempt < 20) setTimeout(() => bind(n, attempt + 1), 3000);
    else console.error(`Listener ${n.ip}:`, e.message);
  });
  s.listen(port, n.ip, () => console.log(`On the device (${n.kind === 'usb' ? 'USB' : 'Wi-Fi'}): ${urlFor(n.ip)}`));
  listeners.set(n.ip, s);
}
watchNets(() => config.connection || {}, found => {
  nets = found;
  for (const [ip, s] of listeners) {
    if (!found.some(x => x.ip === ip)) { s.close(); s.closeAllConnections && s.closeAllConnections(); listeners.delete(ip); }
  }
  if (!found.length) console.log('No USB tethering network (and no Wi-Fi listener) is active');
  for (const n of found) bind(n);
});
