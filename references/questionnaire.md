# PC Deck questionnaire

Ask these questions **before** building anything. Group them into 3 or 4 short rounds. Use a structured question tool
(multiple choice) if you have one, with the recommended option first. Pre-fill from `detect.json`, and don't offer
features the PC lacks: say in one line why something isn't offered. Every answer maps to a field in `answers.json`
(schema at the end), which `scripts/build-config.js` turns into `config.json`.

## Round 1: device and connection

1. **Which device will show PC Deck?** → `device`
   - Android phone (`android-phone`), Android tablet (`android-tablet`), iPhone (`iphone`), iPad (`ipad`), other (`other`).
   - This sets sensible column counts and which setup steps you show from `devices.md`.
2. **How does it connect?** → `connection.usb`, `connection.wifi`
   - **USB cable (recommended):** a private link between the device and the PC, with no other devices on it. It needs USB
     tethering (Android) or Personal Hotspot (iPhone or iPad with cellular).
   - **USB + Wi-Fi:** also listen on the PC's local network address. Use it for tablets that can't share their
     connection over USB (most Wi-Fi-only tablets, Wi-Fi-only iPads). Pairing is still required. The firewall rule
     covers Private networks only.
   - **Wi-Fi only:** `usb: false, wifi: true`.
   - If detection found several local adapters, ask which one (→ `connection.wifiAdapter`). Otherwise leave it empty
     (auto: the adapter that carries the default route).
3. **Orientation the device will mostly sit in:** landscape (default), portrait, or both. This only affects the column
   defaults you suggest in round 3.

## Round 2: what to show (widgets)

4. **Which panels?** (multi-select) → `widgets`
   - **Claude Code** (`claude`): 5h and weekly limits, estimated API-price cost, tokens. Offer only if
     `detect.claude.available`.
     - If chosen, ask: **"Read your Claude login token locally to show the real limits?"** → `claudeLimits`.
     - Explain it plainly: the server reads `~/.claude/.credentials.json` on the PC and calls an **unofficial** Anthropic
       endpoint (`/api/oauth/usage`), the same one Claude Code uses. The token is never shown, logged, copied or
       refreshed, and the endpoint may stop working after an update.
     - With `false`, the panel shows only an estimated 5h block from local logs.
   - **Codex** (`codex`): 5h and weekly limits via the local Codex app (`codex app-server`), tokens. Offer only if
     `detect.codex.available`. It reads no token. Codex handles its own login.
   - **PC** (`pc`): CPU usage, RAM, and threads.
     - GPU usage, temperature, VRAM and power only with NVIDIA (`detect.gpu.nvidia`).
     - CPU temperature only with LibreHardwareMonitor. If it's missing, ask whether to install it (that's a separate
       consent in SKILL.md step 7) or skip CPU temperature (`pc.cpuTemp: false`).
   - **Network** (`network`): ping to the internet and to the router, current down/up speed, connections, and today's
     data use per app.
     - Ping target → `network.pingHost` (default `1.1.1.1`).
5. **Notifications on the device?** (multi-select) → `notifications`
   - **"Claude finished / is waiting for you"**. Needs the Claude Code hooks (a separate consent in step 7).
   - **"Codex finished"**. Read from Codex's local session logs. Codex settings are never changed.

## Round 3: look and layout

6. **Color theme** → `theme.preset`
   - `indigo` (default, deep blue)
   - `amoled` (pure black: least burn-in and battery on OLED)
   - `graphite` (neutral dark gray)
   - `light`
7. **Customize colors?** → `theme.colors`
   - Any token can be overridden with a `#hex` color. Ask which ones in plain words (e.g. "background", "button
     color", "Claude accent") and map them to tokens:

   | Token | Meaning | Token | Meaning |
   |---|---|---|---|
   | `bg` | page background | `claude` | Claude accent |
   | `panel` | panels | `codex` | Codex accent |
   | `tile` | tiles and buttons | `cpu` / `gpu` | PC accents |
   | `tilePress` | pressed button, active tab | `net` / `net2` | network accents |
   | `line` | borders | `ok` | good / connected |
   | `track` | empty part of gauges | `warn` | 70%+ |
   | `text` | main text | `bad` | 90%+ |
   | `muted` | secondary text | `badBg` / `badText` | muted mic / critical tile |
   | `faint` | hints | `notice` / `noticeWait` | notification backgrounds |
   | `knob` | gauge knob | `overlay` | fullscreen hint |

8. **Where do the buttons go?** → `layout.deck`
   - `right` of the stats (default; in portrait they go under the stats)
   - `left`
   - `bottom`
   - `top`
   - `only`: buttons only, no stats
   - `none`: stats only, no buttons
9. **How much space for the buttons?** → `layout.deckShare`, from 0.2 to 0.8 (default 0.45). For example: "about half"
   is 0.5, "a third" is 0.33.
10. **Columns of buttons** → `layout.columns.landscape` / `layout.columns.portrait` (1 to 8). Defaults: phone 3 / 4,
    tablet 4 / 5.
11. **Footer items** (multi-select, all on by default) → `layout.footer`
    - `brand`: logo
    - `tabs`: AI / PC / Network tabs. Swiping on the stats also switches.
    - `nowPlaying`: song title, cover and progress; tap for play/pause
    - `clock`
    - If now playing is on, ask **which apps** → `media.apps`
      - Leave the list empty for any app.
      - Otherwise use parts of Windows app ids, e.g. `["Spotify"]`, `["TIDAL"]`, `["Chrome"]`.

## Round 4: buttons

12. **Default button set.** Show it, and ask which to keep and in what order (→ `buttons.defaults`, which is also the
    display order).

    | id | Button | What it does on this PC |
    |---|---|---|
    | `playpause` | Play / Pause | media key |
    | `prev` | Previous | media key |
    | `next` | Next | media key |
    | `mic` | Mic on/off | mutes the Windows microphone; turns red when muted |
    | `voldown` | Vol − | media key, repeats while held |
    | `volup` | Vol + | media key, repeats while held |
    | `claude` | Claude | opens the Claude app (or claude.ai if the app isn't installed) |
    | `codex` | Codex | opens the Codex app (or chatgpt.com/codex) |
    | `spotify` | Spotify | opens Spotify (or open.spotify.com) |
    | `terminal` | Terminal | Windows Terminal (`wt.exe`), else PowerShell |
    | `documents` | Documents | the Documents folder (`shell:Personal`, works with OneDrive too) |
    | `browser` | Browser | the default browser at a start page → ask for the URL (`browserUrl`, default google.com) |
    | `taskmgr` | Task Manager | `taskmgr` |

13. **Microphone for the Mic button** → `mic.device`
    - List `detect.audio.microphones`. The value is any part of the name (e.g. `"HyperX"`, `"USB"`). Leave it empty for
      the Windows default communications mic.
    - If `detect.audio.headsets` has a supported headset (currently the HyperX Cloud III S), ask whether the button
      should also follow the **headset's own mute button** (`mic.headsetSync`, default true).
    - Don't promise this for other headsets: their mute reports are device-specific, so they get the normal Windows
      mic toggle.
14. **Add your own buttons?** Collect as many as the user wants → `buttons.custom[]`. For each one: label, icon
    (emoji), optional `color` (#hex), and one of these types:
    - **Open an app:** `{ "type": "launch", "target": "shell:AppsFolder\\<AppID>" }`. Find AppIDs with
      `Get-StartApps | Where-Object Name -like '*name*'`.
    - **Open a program, folder or URL:** `{ "type": "launch", "target": "C:\\Path\\app.exe" }`, `"%USERPROFILE%\\Downloads"`,
      `"https://..."`. `args` is optional.
    - **Keyboard shortcut:** `{ "type": "hotkey", "keys": "ctrl+shift+m" }`. It accepts letters, digits, F1–F24, ctrl,
      shift, alt, win, enter, esc, tab, space, arrows, home/end, pageup/pagedown, delete, printscreen, and media key names.
    - **Media key:** `{ "type": "media", "key": "playpause|next|prev|stop|mute|volup|voldown" }`. `"repeat": true` repeats
      it while held.
    - **Run a command:** `{ "type": "script", "command": "..." }`. It runs with `cmd /c`; `cwd` and `showWindow` are
      optional. Show the command back to the user before saving it: it runs on every tap.
    - **Another mic:** `{ "type": "mic", "device": "part of name" }`.
15. **Final order** (optional) → `buttons.order`: a list of ids. Buttons not in it keep their place at the end.

## Round 5 (short): screen and port

16. **Black screen when away from the PC** → `screen.awayAfterMin`
    - After this many minutes without keyboard or mouse input, or when the PC is locked, the device goes fully black. On
      OLED that means pixels off.
    - It wakes when you use the PC or tap. Default 5; 0 = never.
17. **Night dimming** → `screen.nightFrom`, `screen.nightTo` (HH:MM), `screen.nightDim` (0.1–1, default 23:00–07:00 at
    0.45).
18. **Port** → `port`. Default 8787. Use another one only if `detect.existing.portsInUse` shows 8787 is busy.

## answers.json schema

All fields are optional. Missing fields get the defaults shown.

```json
{
  "port": 8787,
  "device": "android-phone",
  "connection": { "usb": true, "wifi": false, "wifiAdapter": "" },
  "widgets": { "claude": true, "codex": true, "pc": true, "network": true },
  "claudeLimits": true,
  "pc": { "gpu": true, "cpuTemp": true, "lhmPort": 8085 },
  "notifications": { "claude": true, "codex": true },
  "theme": { "preset": "indigo", "colors": { "claude": "#ff7a45" } },
  "layout": {
    "deck": "right",
    "deckShare": 0.45,
    "columns": { "landscape": 3, "portrait": 4 },
    "footer": { "brand": true, "tabs": true, "nowPlaying": true, "clock": true }
  },
  "media": { "apps": [] },
  "mic": { "device": "", "headsetSync": true },
  "browserUrl": "https://www.google.com",
  "buttons": {
    "defaults": ["playpause", "prev", "next", "mic", "voldown", "volup", "claude", "codex", "spotify", "terminal", "documents", "browser", "taskmgr"],
    "custom": [
      { "id": "snip", "label": "Snip", "icon": "✂", "type": "hotkey", "keys": "win+shift+s" },
      { "id": "obs", "label": "OBS", "icon": "⏺", "type": "launch", "target": "shell:AppsFolder\\<AppID from Get-StartApps>" }
    ],
    "order": []
  },
  "screen": { "awayAfterMin": 5, "nightFrom": "23:00", "nightTo": "07:00", "nightDim": 0.45 },
  "network": { "pingHost": "1.1.1.1" }
}
```

Rules that `build-config.js` applies, so you don't have to:
- A widget is turned off when the PC lacks it.
- GPU and CPU temperature are turned off without NVIDIA or LibreHardwareMonitor.
- Invalid colors, unknown tokens, unknown button types and incomplete custom buttons are dropped, with a note.
- Duplicate ids get a suffix.
- The headset config is added only for a detected supported headset.
- With all widgets off, the layout becomes `only`. With no buttons, it becomes `none`.
