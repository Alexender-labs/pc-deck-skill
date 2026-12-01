// Claude Code hook (Stop, Notification, UserPromptSubmit): tells the PC Deck server so the phone can
// show "Claude finished" / "Claude is waiting for you". Always exits 0 quickly and prints nothing,
// so it can never block or change what Claude Code does. Only talks to 127.0.0.1.
const http = require('http');
const fs = require('fs');
const path = require('path');

// The port comes from the app's own config.json (one folder up), so nothing here is machine-specific.
const PORT = (() => {
  try { return Number(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8')).port) || 8787; }
  catch { return 8787; }
})();
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => { input += c; if (input.length > 1e6) process.exit(0); });
process.stdin.on('end', main);
setTimeout(() => process.exit(0), 4000).unref();

// Last assistant text from the transcript tail (for "Claude finished: <first words>").
function lastAssistantText(file) {
  try {
    const st = fs.statSync(file);
    const len = Math.min(st.size, 256 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n').reverse();
    for (const l of lines) {
      if (!l.includes('"assistant"')) continue;
      let d; try { d = JSON.parse(l); } catch { continue; }
      const c = d.type === 'assistant' && d.message && d.message.content;
      if (!Array.isArray(c)) continue;
      const t = c.filter(x => x && x.type === 'text').map(x => x.text).join(' ').trim();
      if (t) return t;
    }
  } catch { /* ignore */ }
  return '';
}

function main() {
  let d = {};
  try { d = JSON.parse(input || '{}'); } catch { return; }
  const ev = d.hook_event_name;
  let body;
  if (ev === 'UserPromptSubmit') body = { tool: 'claude', clear: true, session: d.session_id };
  else if (ev === 'Notification') {
    // "Waiting for your input" comes ~1 min after Stop: already covered by "Claude finished".
    if (d.notification_type === 'idle_prompt' || /waiting for your input/i.test(d.message || '')) return;
    body = { tool: 'claude', kind: 'wait', session: d.session_id, cwd: d.cwd, text: d.message };
  }
  else if (ev === 'Stop') {
    if (d.stop_hook_active) return;
    body = { tool: 'claude', kind: 'done', session: d.session_id, cwd: d.cwd,
      text: d.last_assistant_message || (d.transcript_path ? lastAssistantText(d.transcript_path) : '') };
  } else return;
  const data = JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/notify', method: 'POST', timeout: 1500,
    headers: { 'Content-Type': 'application/json', 'X-Deck': '1', 'Content-Length': Buffer.byteLength(data) } },
    res => { res.resume(); res.on('end', () => process.exit(0)); });
  req.on('error', () => process.exit(0));
  req.on('timeout', () => { req.destroy(); process.exit(0); });
  req.end(data);
}
