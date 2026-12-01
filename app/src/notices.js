// Short-lived notices for the phone: "Claude finished", "Claude is waiting for you", "Codex finished".
// Claude Code reports them through hooks (hooks/deck-notify.js); Codex through its session logs.
const path = require('path');

const MAX = 6;
const TTL = { done: 20 * 60e3, wait: 60 * 60e3 };
let list = [];   // { id, tool, kind: 'done' | 'wait', session, project, text, t }
let seq = 0;

function prune() {
  const now = Date.now();
  list = list.filter(n => now - n.t < (TTL[n.kind] || TTL.done));
}

function add({ tool, kind, session, cwd, project, text }) {
  if (!['claude', 'codex'].includes(tool) || !['done', 'wait'].includes(kind)) return null;
  const n = {
    id: ++seq, tool, kind,
    session: String(session || '').slice(0, 100),
    project: String(project || (cwd ? path.basename(String(cwd)) : '') || '').slice(0, 60),
    text: String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160),
    t: Date.now(),
  };
  // One notice per session: the newest replaces the previous one.
  list = list.filter(x => !(x.tool === n.tool && x.session && x.session === n.session));
  list.push(n);
  if (list.length > MAX) list = list.slice(-MAX);
  return n;
}

// The user is back in that session (sent a new prompt / Codex started a new turn).
function clearSession(tool, session) { list = list.filter(x => !(x.tool === tool && x.session === String(session || ''))); }
function dismiss(id) { list = id === 'all' ? [] : list.filter(x => x.id !== Number(id)); }
function get() { prune(); return list; }

module.exports = { add, clearSession, dismiss, get };
