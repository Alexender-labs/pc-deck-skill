# config.json reference

The server reloads `config.json` within a second of every save. The device picks up layout, widget and button changes
within a minute, or right away on reload. A changed `port` needs a server restart, plus a re-run of the firewall
script. `config.example.json` in the repo root shows every key, plus ready-made snippets under `_examples`, which the
server ignores.

| Key | Default | Meaning |
|---|---|---|
| `port` | `8787` | HTTP port on 127.0.0.1 and on the device-facing address(es). Also read by the Claude hook. |
| `historyDays` | `30` | How far back Claude/Codex logs are read for today/week/month. |
| `widgets.claude` / `.codex` / `.pc` / `.network` | `true` | Which panels and tabs exist. A widget that is off does no work on the server: no log scan, no token read, no `codex` process, no `nvidia-smi`. |
| `claudeLimits` | `true` | Read the local Claude login token to show real 5h/weekly limits (unofficial endpoint). `false` = estimated block only. |
| `pc.gpu` | auto | `false` hides the GPU panel and never starts `nvidia-smi`. It also hides automatically when no NVIDIA GPU answers. |
| `pc.cpuTemp` | auto | `false` = don't query LibreHardwareMonitor; the CPU panel shows RAM instead of temperature. |
| `pc.lhmPort` | `8085` | LibreHardwareMonitor Remote Web Server port. |
| `notifications.claude` / `.codex` | `true` | Show "finished / waiting" notices on the device. Claude ones need the hooks (`scripts/install-hooks.js`). |
| `connection.usb` | `true` | Listen on the USB tethering adapter (Android RNDIS, Apple Mobile Device Ethernet). |
| `connection.wifi` | `false` | Also listen on the PC's private LAN address (opt-in). Needs `allow-usb-firewall.ps1 -Wifi`. |
| `connection.wifiAdapter` | auto | Adapter name for Wi-Fi mode. Default: the adapter with the default route. |
| `theme.preset` | `indigo` | `indigo`, `amoled`, `graphite` or `light`. |
| `theme.colors` | `{}` | Per-token overrides, `#rgb`/`#rrggbb`/`#rrggbbaa`. Tokens are listed in `questionnaire.md`, question 7. Invalid values are ignored. |
| `layout.deck` | `right` | Buttons `right`, `left`, `top`, `bottom` of the stats, or `only` (buttons only) / `none` (stats only). In portrait, right/bottom → under the stats and left/top → above. |
| `layout.deckShare` | `0.45` | Share of the screen for the buttons (0.2–0.8). |
| `layout.columns.landscape` / `.portrait` | `3` / `4` | Button columns (1–8). Rows grow as needed and keys shrink to fit. |
| `layout.footer.brand` / `.tabs` / `.nowPlaying` / `.clock` | `true` | Footer items. |
| `screen.awayAfterMin` | `5` | Black screen after N minutes without PC input. `0` = never. |
| `screen.nightFrom` / `.nightTo` / `.nightDim` | `23:00` / `07:00` / `0.45` | Night dimming window and brightness. |
| `network.pingHost` | `1.1.1.1` | Internet ping target. |
| `media.apps` | `[]` | Apps shown under "now playing" (parts of the Windows app id, e.g. `Spotify`, `TIDAL`). Empty = any. |
| `pricing` | Claude models | USD per 1M tokens, used for the estimated API cost. Longest model-name prefix wins. |
| `codexExe` | auto | Full path to `codex.exe` if auto-detection fails. |
| `buttons` | default set | See below. |

## Buttons

Common fields:
- `id`: unique.
- `label`
- `icon`: an emoji or a character.
- `color`: optional, #hex background.
- `repeat`: repeats while held.

| `type` | Fields | Notes |
|---|---|---|
| `media` | `key`: `playpause`, `next`, `prev`, `stop`, `mute`, `volup`, `voldown` | Windows media keys. |
| `launch` | `target`, optional `args[]`, `cwd` | Runs `start "" <target>`: an `.exe` on PATH, a full path, a folder, a URL, `shell:Personal`, or `shell:AppsFolder\<AppID>` (`Get-StartApps`). `%VARS%` are expanded. |
| `hotkey` | `keys`, e.g. `ctrl+shift+m`, `win+shift+s`, `alt+f4` | Presses the keys in order, releases them in reverse. |
| `script` | `command`, optional `cwd`, `showWindow` | `cmd /c <command>`. Runs as the signed-in user on every tap. |
| `mic` | optional `device` (part of the mic name), `onLabel`, `onIcon`, `headset` | Toggles the Windows mute of that mic. Without `device`, it uses the default communications mic. The button turns red when muted, and dims if no mic is found. |

`headset` (only for supported devices, e.g. HyperX Cloud III S): `{ "vid": "03F0", "pid": "06BE", "prefix": "0D02030003", "index": 5 }`.
The button then also follows the mute button on the headset. The headset's own mute can't be switched from the PC, so
a tap changes only the Windows mute.

The device only sends a button **id**. Commands, targets and keys live only in `config.json` on the PC.
