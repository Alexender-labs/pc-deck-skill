// Color themes. config.theme = { preset: "indigo" | "amoled" | "graphite" | "light", colors: { <token>: "#rrggbb" } }.
// Every token below can be overridden one by one in theme.colors. Served as /theme.css.
const TOKENS = {
  bg: 'page background', panel: 'panels', tile: 'tiles and buttons', tilePress: 'pressed button / active tab',
  line: 'borders', track: 'empty part of gauges', text: 'main text', muted: 'secondary text', faint: 'hints',
  knob: 'gauge knob', claude: 'Claude accent', codex: 'Codex accent', cpu: 'CPU accent', gpu: 'GPU accent',
  net: 'network accent', net2: 'second network accent', ok: 'good / connected', warn: 'warning (70%+)', bad: 'critical (90%+)',
  badBg: 'background of a critical tile / muted mic', badText: 'text on a muted mic button',
  notice: 'notification background', noticeWait: '"waiting for you" notification background', overlay: 'fullscreen hint overlay',
};

const PRESETS = {
  indigo: {
    bg: '#16163a', panel: '#23255a', tile: '#2b2e68', tilePress: '#393d84', line: '#34386f', track: '#44477e',
    text: '#ffffff', muted: '#b4b8e0', faint: '#7d82b8', knob: '#ffffff',
    claude: '#ff8a5c', codex: '#1ec8f5', cpu: '#a78bfa', gpu: '#76e05b', net: '#4f9dff', net2: '#f472b6',
    ok: '#1fd15f', warn: '#ffcc33', bad: '#f2556a', badBg: '#3a2a5a', badText: '#ffd0d6',
    notice: '#2d3070', noticeWait: '#3d2f5e', overlay: '#0a0a23cc',
  },
  // Pure black background: AMOLED pixels stay off, least burn-in.
  amoled: {
    bg: '#000000', panel: '#0e0e10', tile: '#18181c', tilePress: '#2a2a31', line: '#26262c', track: '#2c2c33',
    text: '#f5f5f7', muted: '#a1a1aa', faint: '#6b6b74', knob: '#ffffff',
    claude: '#ff8a5c', codex: '#1ec8f5', cpu: '#a78bfa', gpu: '#76e05b', net: '#4f9dff', net2: '#f472b6',
    ok: '#22c55e', warn: '#facc15', bad: '#f43f5e', badBg: '#2a1015', badText: '#ffd0d6',
    notice: '#1c1c22', noticeWait: '#26162a', overlay: '#000000cc',
  },
  graphite: {
    bg: '#17191c', panel: '#212429', tile: '#2a2e34', tilePress: '#3a3f47', line: '#33373e', track: '#3d424a',
    text: '#f1f3f5', muted: '#b0b6bf', faint: '#7c838d', knob: '#ffffff',
    claude: '#f59e6b', codex: '#38bdf8', cpu: '#a78bfa', gpu: '#84cc16', net: '#60a5fa', net2: '#f472b6',
    ok: '#22c55e', warn: '#fbbf24', bad: '#ef4444', badBg: '#3b2326', badText: '#fecaca',
    notice: '#2b3038', noticeWait: '#3a2b34', overlay: '#101214cc',
  },
  light: {
    bg: '#eef0f6', panel: '#ffffff', tile: '#e6e9f2', tilePress: '#cfd5e6', line: '#d3d8e4', track: '#d5dae6',
    text: '#141826', muted: '#4b5368', faint: '#7a8297', knob: '#141826',
    claude: '#e0662f', codex: '#0891b2', cpu: '#7c3aed', gpu: '#4d9a1f', net: '#2563eb', net2: '#db2777',
    ok: '#16a34a', warn: '#d97706', bad: '#dc2626', badBg: '#fde2e4', badText: '#9f1239',
    notice: '#ffffff', noticeWait: '#fdf0f5', overlay: '#eef0f6cc',
  },
};

const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const kebab = s => s.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

// Returns the resolved token map; invalid or unknown entries are ignored (never emitted as CSS).
function resolve(theme) {
  const t = theme || {};
  const base = PRESETS[t.preset] || PRESETS.indigo;
  const out = { ...base };
  for (const [k, v] of Object.entries(t.colors || {})) {
    if (Object.prototype.hasOwnProperty.call(TOKENS, k) && COLOR.test(String(v))) out[k] = String(v);
  }
  return out;
}

function isLight(hex) {
  const h = hex.replace('#', '');
  const f = h.length <= 4 ? h.slice(0, 3).split('').map(c => c + c).join('') : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(f.slice(i, i + 2), 16));
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150;
}

function css(theme) {
  const c = resolve(theme);
  const vars = Object.entries(c).map(([k, v]) => `--${kebab(k)}: ${v};`).join(' ');
  return `:root { ${vars} --grid: ${c.line}; color-scheme: ${isLight(c.bg) ? 'light' : 'dark'}; }\n`;
}

module.exports = { css, resolve, PRESETS, TOKENS };
