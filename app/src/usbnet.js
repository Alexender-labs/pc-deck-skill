// Finds the PC's IPv4 addresses that the phone/tablet can reach:
//  - "usb":  the USB-tethering network (Android "Remote NDIS" adapter, or the iPhone/iPad
//            "Apple Mobile Device Ethernet" adapter). A private link between the device and this PC.
//  - "wifi": only when config.connection.wifi is true: the PC's address on the local network
//            (Wi-Fi or Ethernet), for tablets that cannot share their connection over USB.
// The server binds one listener per address found here, never 0.0.0.0.
const os = require('os');
const { execFile } = require('child_process');

// Keep in sync with scripts/detect.ps1 and scripts/allow-usb-firewall.ps1.
const USB_DESC = 'Remote NDIS|RNDIS|Apple Mobile Device Ethernet';
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

let names = { usb: [], lan: [] }, namesAt = 0, refreshing = false;

// Adapter names (e.g. "Ethernet 3") come from Windows; Node only sees the names, not the
// driver description, so they are looked up with PowerShell now and then.
function refreshNames(conn) {
  if (refreshing) return;
  refreshing = true;
  const wifi = conn.wifi === true;
  const alias = wifi && conn.wifiAdapter ? String(conn.wifiAdapter).replace(/'/g, "''") : '';
  const ps = [
    `$u = @(Get-NetAdapter | Where-Object { $_.InterfaceDescription -match '${USB_DESC}' } | ForEach-Object Name)`,
    !wifi ? '$l = @()'
      : alias ? `$l = @('${alias}')`
      // The adapter that carries the default route (lowest total metric), excluding the USB ones.
      : "$l = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object { $u -notcontains $_.InterfaceAlias } | Sort-Object { $_.RouteMetric + (Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4).InterfaceMetric } | Select-Object -First 1 | ForEach-Object InterfaceAlias)",
    'ConvertTo-Json -Compress -Depth 3 @{ usb = $u; lan = $l }',
  ].join('; ');
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15000 }, (err, out) => {
    refreshing = false;
    namesAt = Date.now();
    if (err) return;
    try {
      const j = JSON.parse(String(out).trim());
      const arr = v => (Array.isArray(v) ? v : v ? [v] : []).map(String).filter(Boolean);
      names = { usb: arr(j.usb), lan: arr(j.lan) };
    } catch { /* keep the previous names */ }
  });
}

function addrOf(alias) {
  return (os.networkInterfaces()[alias] || []).find(x => x.family === 'IPv4' && !x.internal && !x.address.startsWith('169.254.')) || null;
}

function find(conn) {
  const out = [];
  if (conn.usb !== false) {
    for (const alias of names.usb) {
      const a = addrOf(alias);
      if (a) out.push({ kind: 'usb', alias, ip: a.address, netmask: a.netmask });
    }
  }
  if (conn.wifi === true) {
    for (const alias of names.lan) {
      const a = addrOf(alias);
      // Only private LAN addresses: never listen on a public IP.
      if (a && PRIVATE.test(a.address) && !out.some(x => x.ip === a.address)) out.push({ kind: 'wifi', alias, ip: a.address, netmask: a.netmask });
    }
  }
  return out;
}

// Calls onChange(list) whenever the set of reachable addresses changes.
// getConn() returns config.connection ({ usb, wifi, wifiAdapter }); it is re-read every tick.
function watchNets(getConn, onChange, every = 3000) {
  let lastKey = null, ifNames = '', connKey = '';
  const tick = () => {
    const conn = getConn() || {};
    // Re-check adapter names when the set of adapters changes (a new adapter appears when the
    // phone starts sharing) or the connection settings change, plus every 5 minutes.
    const now = Object.keys(os.networkInterfaces()).sort().join('|');
    const ck = JSON.stringify(conn);
    if (now !== ifNames || ck !== connKey || Date.now() - namesAt > 5 * 60e3) { ifNames = now; connKey = ck; refreshNames(conn); }
    const found = find(conn);
    const key = found.map(x => x.kind + ':' + x.ip).sort().join(',');
    if (key !== lastKey) { lastKey = key; onChange(found); }
  };
  refreshNames(getConn() || {});
  setInterval(tick, every);
  setTimeout(tick, 1500);
}

module.exports = { watchNets, USB_DESC };
