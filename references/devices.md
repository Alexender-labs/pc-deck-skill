# Connecting a device

The device needs nothing installed: it only opens a web page. Use **Chrome** on Android and **Safari** on
iPhone/iPad. Any modern browser works; only some extras, like keeping the screen on, differ.

## Android phone or tablet (USB, recommended)

1. Use a **data** cable (charge-only cables don't work). Wi-Fi and mobile data on the phone can stay off. Nothing goes
   to the internet.
2. Turn on **Settings → Network & internet (or Connections) → Hotspot & tethering → USB tethering**. The exact menu
   differs by brand. Many phones turn it off when the cable is unplugged, so turn it on again after reconnecting.
3. On the PC, Windows adds a "Remote NDIS" network adapter. The admin step `allow-usb-firewall.ps1` pins the PC to
   `.55` in that network. Re-run it if the phone ever picks a new subnet, i.e. when the page stops loading.
4. Open the address shown on `http://localhost:<port>/pair` (e.g. `http://192.168.42.55:8787`) in Chrome, and type the
   code.
5. **Full screen:** tap "Tap for full screen", or Chrome menu → **Add to Home screen**, which opens it full screen.
6. **Keep the screen on:** Chrome only allows the screen Wake Lock on secure origins, and `http://<ip>` is not one.
   - Open `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, add the exact address (e.g.
     `http://192.168.42.55:8787`), and set it to **Enabled**, then **Relaunch**.
   - The flag is tied to that address, which is why the PC address is pinned.
   - The alternative is to set **Display → Screen timeout** to the maximum.

**Tablets without USB tethering** (most Wi-Fi-only tablets) use Wi-Fi mode, below.

## iPhone, or iPad with cellular (USB)

1. On the PC, install Apple's **Apple Devices** app (Microsoft Store), or iTunes. It provides the USB network driver
   ("Apple Mobile Device Ethernet"). `detect.ps1` reports `usb.appleDriver`.
2. On the device, go to **Settings → Personal Hotspot → Allow Others to Join** (on), then connect the cable and tap
   **Trust** if asked. Personal Hotspot needs a cellular plan that allows it.
3. iPhone hotspots use a small subnet (`172.20.10.0/28`), so the PC is pinned to the last usable host (`172.20.10.14`)
   instead of `.55`.
4. Open the pairing address in Safari and type the code. Then **Share → Add to Home Screen** for full screen.
5. **Keep the screen on:** Safari has no Wake Lock on `http://`. Set **Settings → Display & Brightness → Auto-Lock →
   Never** while the device is docked. Battery health: keep it on a charger with optimized charging on.
6. Vibration on notifications isn't available on iOS. The notification banner still appears.

## Wi-Fi mode (any tablet or phone on the same network)

Opt-in (`connection.wifi: true` + `allow-usb-firewall.ps1 -Wifi`):
- The server also listens on the PC's private LAN address. It never uses `0.0.0.0` or a public IP.
- Every device must still pair with the code from the PC. Wrong codes lock after 5 tries.
- The firewall rule only applies on networks Windows marks as **Private**. Don't mark public or work networks Private.
- Traffic on Wi-Fi is plain HTTP inside your home network. Use it only on a network you trust.
- Reserve the PC's address in the router (DHCP reservation), so the bookmark and the Chrome flag keep working.
- Same browser tips as above (Chrome flag with the Wi-Fi address on Android, Auto-Lock on iPad).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Pair page says "No USB tethering network is active" | Tethering or Personal Hotspot is off, the cable is charge-only, or (iPhone) the Apple driver is missing. Re-run `detect.ps1`. |
| Page doesn't load on the device, but the pair page shows an address | The firewall step wasn't run, or the phone moved to a new subnet: re-run `allow-usb-firewall.ps1` (admin). |
| Wi-Fi: page doesn't load | Network marked Public, the PC's IP changed (reserve it in the router), or the `-Wifi` rule wasn't added. |
| Device asks for the code again | The cookie was cleared, the address changed, or the device was revoked on the pair page. Pair again. |
| Screen turns off | Android: set the Chrome flag for the exact address. iOS: Auto-Lock → Never. |
| GPU panel missing | No NVIDIA GPU / `nvidia-smi`. Expected; the CPU panel fills the space. |
| No CPU temperature | LibreHardwareMonitor isn't running elevated, or its Remote Web Server (port 8085) is off. |
| Codex limits show "—" | The Codex app or CLI isn't installed or not logged in; tokens still come from local logs. |
| Claude limits stale | The token expired because Claude Code wasn't used for a while. Using Claude Code refreshes it. The server never refreshes it itself. |
| No "Claude finished" | The hooks weren't installed, or the session started before they were installed. |
| Logs | `<AppDir>\data\server.log`, `server.err.log` |
