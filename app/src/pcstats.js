// CPU / GPU usage and temperatures. Sampling only runs while the PC preset is being viewed.
const os = require('os');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const HISTORY = 90;        // samples kept for charts
const SAMPLE_MS = 2000;
const IDLE_STOP_MS = 30000; // stop sampling this long after the last request

const state = {
  cpu: { name: cpuName(), cores: os.cpus().length, usage: null, temp: null, tempSource: null },
  ram: { used: 0, total: os.totalmem() },
  gpu: null,
  history: { t: [], cpu: [], gpu: [], cpuTemp: [], gpuTemp: [] },
};

function cpuName() {
  const n = (os.cpus()[0] || {}).model || 'CPU';
  return n.replace(/\(R\)|\(TM\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim();
}

let timer = null, lastReq = 0, prevTimes = null;
let smi = null, smiBuf = '', gpuName = null;
let lhmOk = false, lhmCheckedAt = 0;
let opts = { gpu: true, cpuTemp: true, lhmPort: 8085 }; // from config.pc
let smiMissingAt = 0;

function cpuTimes() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

// --- NVIDIA: one long-lived nvidia-smi streaming a CSV line per interval ---
function startSmi() {
  if (smi || !opts.gpu) return;
  if (Date.now() - smiMissingAt < 10 * 60e3) return; // no NVIDIA driver: don't retry on every view
  try { gpuName = execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0]; }
  catch { gpuName = null; smiMissingAt = Date.now(); return; } // no NVIDIA driver
  smi = spawn('nvidia-smi', ['--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,fan.speed,clocks.gr',
    '--format=csv,noheader,nounits', '-lms', String(SAMPLE_MS)], { windowsHide: true });
  smi.stdout.setEncoding('utf8');
  smi.stdout.on('data', d => {
    smiBuf += d;
    let i;
    while ((i = smiBuf.indexOf('\n')) >= 0) {
      const line = smiBuf.slice(0, i).trim(); smiBuf = smiBuf.slice(i + 1);
      const v = line.split(',').map(s => parseFloat(s));
      if (v.length >= 7 && !isNaN(v[0])) {
        state.gpu = { name: (gpuName || 'GPU').replace(/^NVIDIA\s+/, ''), usage: v[0], temp: v[1], memUsed: v[2], memTotal: v[3],
          power: isNaN(v[4]) ? null : v[4], fan: isNaN(v[5]) ? null : v[5], clock: isNaN(v[6]) ? null : v[6] };
      }
    }
  });
  smi.on('error', () => { smi = null; smiMissingAt = Date.now(); });
  smi.on('exit', () => { smi = null; });
}
function stopSmi() { if (smi) { smi.kill(); smi = null; } }

// --- CPU temperature from LibreHardwareMonitor's web server (Options → Remote Web Server, port 8085) ---
function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 1500 }, res => {
      let s = ''; res.setEncoding('utf8');
      res.on('data', c => { s += c; });
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}
// LHM tree: Sensor → PC → <hardware, e.g. "AMD Ryzen 7 5800X"> → "Temperatures" → sensors.
const CPU_HW = /intel.*core|core.*i\d|ryzen|threadripper|xeon|athlon|pentium|celeron|\bcpu\b/i;
const NOT_CPU = /nvidia|geforce|radeon rx|arc a\d|kingston|samsung|micron|wd|seagate|ssd|nvme/i;
const PREFER = [/^CPU Package$/i, /Tctl\/Tdie|^Core \(Tctl/i, /^Core Average$/i, /^Core Max$/i];
function findCpuTemp(node, parentText = '') {
  if (!node) return null;
  if (node.Text === 'Temperatures' && CPU_HW.test(parentText) && !NOT_CPU.test(parentText)) {
    const kids = node.Children || [];
    for (const re of PREFER) {
      const k = kids.find(c => re.test(c.Text || ''));
      const v = k && parseFloat(String(k.Value).replace(',', '.'));
      if (v != null && !isNaN(v)) return v;
    }
  }
  for (const ch of node.Children || []) {
    const r = findCpuTemp(ch, node.Text || '');
    if (r != null) return r;
  }
  return null;
}
async function readCpuTemp() {
  if (!opts.cpuTemp) { state.cpu.temp = null; state.cpu.tempSource = null; return; }
  const now = Date.now();
  if (!lhmOk && now - lhmCheckedAt < 30000) return;
  lhmCheckedAt = now;
  try {
    const t = findCpuTemp(await getJson('http://127.0.0.1:' + (Number(opts.lhmPort) || 8085) + '/data.json'));
    lhmOk = t != null;
    state.cpu.temp = t; state.cpu.tempSource = t != null ? 'LibreHardwareMonitor' : null;
  } catch { lhmOk = false; state.cpu.temp = null; state.cpu.tempSource = null; }
}

function push(arr, v) { arr.push(v); if (arr.length > HISTORY) arr.shift(); }

async function sample() {
  const cur = cpuTimes();
  if (prevTimes) {
    const dt = cur.total - prevTimes.total, di = cur.idle - prevTimes.idle;
    state.cpu.usage = dt > 0 ? Math.max(0, Math.min(100, (1 - di / dt) * 100)) : 0;
  }
  prevTimes = cur;
  state.ram = { used: os.totalmem() - os.freemem(), total: os.totalmem() };
  await readCpuTemp();
  const h = state.history;
  push(h.t, Date.now());
  push(h.cpu, state.cpu.usage);
  push(h.gpu, state.gpu ? state.gpu.usage : null);
  push(h.cpuTemp, state.cpu.temp);
  push(h.gpuTemp, state.gpu ? state.gpu.temp : null);
  if (Date.now() - lastReq > IDLE_STOP_MS) stop();
}

function start() {
  if (timer) return;
  prevTimes = cpuTimes();
  startSmi();
  timer = setInterval(sample, SAMPLE_MS);
  setTimeout(sample, 500);
}
function stop() { clearInterval(timer); timer = null; stopSmi(); }

// pc = config.pc: { gpu: false } skips nvidia-smi, { cpuTemp: false } skips LibreHardwareMonitor.
function getPcStats(pc = {}) {
  opts = { gpu: pc.gpu !== false, cpuTemp: pc.cpuTemp !== false, lhmPort: pc.lhmPort || 8085 };
  if (!opts.gpu) { stopSmi(); state.gpu = null; }
  lastReq = Date.now();
  start();
  return state;
}

module.exports = { getPcStats };
