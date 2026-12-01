// Optional Claude Code statusline bridge.
// Claude Code pipes session JSON to the statusline command on stdin; we save it so the
// dashboard can show real 5h / weekly limit percentages when Claude Code provides them.
const fs = require('fs');
const path = require('path');

let input = '';
process.stdin.on('data', c => { input += c; });
process.stdin.on('end', () => {
  let data = null;
  try { data = JSON.parse(input); } catch { /* ignore */ }
  if (data) {
    const dir = path.join(__dirname, 'data');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = path.join(dir, 'claude-status.json.tmp');
      fs.writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), data }));
      fs.renameSync(tmp, path.join(dir, 'claude-status.json'));
    } catch { /* never break the statusline */ }
  }
  const model = data && data.model && (data.model.display_name || data.model.id);
  const rl = data && data.rate_limits;
  const five = rl && rl.five_hour && (rl.five_hour.used_percentage ?? rl.five_hour.used_percent);
  const parts = [model, five != null ? `5h ${Math.round(five)}%` : null].filter(Boolean);
  process.stdout.write(parts.join(' · '));
});
