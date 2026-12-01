---
name: pc-deck
description: Install and configure PC Deck on a Windows PC. PC Deck turns an Android or iOS phone or tablet into a dashboard plus stream deck for the PC, over a USB cable (or, opt-in, local Wi-Fi). It shows Claude Code and Codex usage limits, CPU/GPU/RAM, and network stats, plus touch buttons for media, mic mute, volume, apps, folders, URLs, hotkeys and scripts, now playing, and Claude/Codex "finished" notifications. Use when the user wants to set up, reconfigure, re-pair, or uninstall PC Deck, or wants to use a phone or tablet as a PC dashboard or stream deck on Windows.
---

# PC Deck installer

You are installing **PC Deck** for the user. It's a dependency-free Node.js server (in `app/`) plus a web page
that a phone or tablet opens in its browser. You'll ask the user what they want, detect what the PC has, generate
`config.json`, start the server, and pair the device. Steps that need admin rights or change persistent settings run
**only after the user says yes to that specific step**.

Files in this skill (paths are relative to this SKILL.md):
- `app/`: the application, copied to the user's folder.
- `scripts/detect.ps1`: read-only hardware/software detection that prints JSON.
- `scripts/build-config.js`: answers + detection → `config.json`.
- `scripts/install-hooks.js`: Claude Code notification hooks. It backs up and merges, never deletes others.
- `scripts/allow-usb-firewall.ps1`, `scripts/install-autostart.ps1`: admin steps.
- `references/questionnaire.md`: the exact questions and the `answers.json` schema. **Read it before step 4.**
- `references/config-reference.md`: every `config.json` key, for later edits.
- `references/devices.md`: per-device setup (Android, iPhone, iPad, tablets) and troubleshooting.

## Ground rules (always)

- **Windows only** (10/11). Use PowerShell. `.ps1` files are ASCII-only for Windows PowerShell 5.1. Keep them that way if you edit them.
- **Consent.** Before every admin step and every persistent change (firewall, fixed IP, scheduled tasks,
  `~/.claude/settings.json`, installing software), say in one or two sentences what it does and how to undo it, then wait
  for an explicit yes. A yes covers only that step.
- **Secrets.** Never open, print, copy or upload `~/.claude/.credentials.json` or any token. The app reads that file
  itself at runtime (Claude limits) and never refreshes, logs or stores the token. `detect.ps1` only checks that the
  file exists.
- **Codex:** never change Codex's `notify` setting or its `config.toml`. The Codex app uses it. Codex notifications come
  from Codex's local session logs instead.
- **Existing setup:** if `detect.json` → `existing` shows PC Deck tasks, firewall rules or a busy port, tell the user. Ask
  whether this is an update of that install or a second one (then use another port and folder). Never delete their
  `data/` folder (pairings) or overwrite their `config.json` without asking.
- **Elevated tasks** must only run programs from folders that standard users cannot write to. `install-autostart.ps1`
  copies LibreHardwareMonitor to Program Files for this reason. Don't work around it.
- Don't try to bypass device management (MDM), school or work profiles. If USB tethering is blocked on a managed
  device, offer the Wi-Fi option or another device.

## Step 1: Node.js

Run `node -v`. PC Deck needs **Node.js 18 or newer**. If it's missing or older, ask before installing:
`winget install OpenJS.NodeJS.LTS`. The user may need to open a new terminal afterwards.

## Step 2: Install folder and copy

Ask where to install. Default: `%USERPROFILE%\PC Deck`. Avoid OneDrive-synced folders. Then:

- **New folder:** copy everything inside `app/` into it, and copy `scripts/` to `<AppDir>\scripts\` (so admin
  scripts and uninstall are available later without the skill).
- **Existing PC Deck folder (update):** copy `app/` over it but **keep** `config.json` and `data/`.

Example (PowerShell, from this skill's folder):
```powershell
$AppDir = "$env:USERPROFILE\PC Deck"
New-Item -ItemType Directory -Force $AppDir | Out-Null
Copy-Item -Recurse -Force .\app\* $AppDir
Copy-Item -Recurse -Force .\scripts (Join-Path $AppDir 'scripts')
```

## Step 3: Detect

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "$AppDir\scripts\detect.ps1" -Out "$AppDir\data\detect.json"
```
This takes about 10 seconds and changes nothing. Read the JSON and summarize it for the user in a few lines:
- USB adapter found or not (`usb.adapters`, `kind` android/apple)
- local network adapter
- microphones and supported headsets
- NVIDIA GPU
- Claude Code and Codex available
- Spotify/Tidal
- LibreHardwareMonitor
- any existing PC Deck setup

`data/detect.json` contains local paths. It stays on the PC and is git-ignored.

## Step 4: Questionnaire

Follow `references/questionnaire.md`. Ask **before** building anything, in a few short rounds. Use your structured
question tool if you have one (e.g. AskUserQuestion), otherwise plain chat. Pre-fill answers from detection and only
offer what is available. For example, don't offer the GPU panel without NVIDIA; offer the Codex widget only if Codex was
found, and say why when you leave something out. The user can always add buttons, choose colors and change the
layout. Save the answers as `<AppDir>\data\answers.json` (schema in the reference).

## Step 5: Generate config.json

```powershell
node "$AppDir\scripts\build-config.js" --detect "$AppDir\data\detect.json" --answers "$AppDir\data\answers.json" --out "$AppDir\config.json"
```
It prints a summary with `notes` on stderr. Tell the user every note (e.g. "No NVIDIA GPU: GPU panel hidden"). If they
want something different, change `answers.json` and run it again. The server reloads `config.json` automatically.

## Step 6: Start and test locally (no admin)

Start it in the background without a window. Use the shell tool's background mode, or:
```powershell
Start-Process -WindowStyle Hidden -FilePath "$AppDir\run-deck.cmd" -WorkingDirectory $AppDir
```
Then check:
- `http://localhost:<port>/` returns 200 and the dashboard renders. If you have a browser tool, open it and look at it.
- `http://localhost:<port>/pair` shows a 6-digit code and lists the device address(es).
- `<AppDir>\data\server.err.log` has no errors.

Without the firewall step, the device usually can't connect yet. That is expected.

## Step 7: Admin and persistent steps (one consent each)

The agent usually is not elevated. For admin scripts, either ask the user to run the command in an
**administrator** PowerShell, or (with consent) start it with a UAC prompt the user approves:
```powershell
Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',"`"$AppDir\scripts\allow-usb-firewall.ps1`"",'-AppDir',"`"$AppDir`""
```
Offer each of these separately. Skip the ones that don't apply.

1. **Firewall + fixed USB address** (`allow-usb-firewall.ps1 -AppDir <AppDir>`, admin). Needed for USB.
   - **What it does:** a firewall rule for node.exe on the port, only on the phone's USB adapter and its subnet. Lowest
     route priority for that adapter, so internet traffic never goes through the phone. A fixed PC address there (`.55`
     in the phone's subnet, or the last usable host in small subnets such as iPhone `/28`), with no gateway and no DNS.
   - Turn the device's USB tethering or Personal Hotspot **on first**.
   - **Undo:** `-Remove`.
2. **Wi-Fi access** (same script with `-Wifi`, admin). Only if the user chose Wi-Fi.
   - **What it does:** a firewall rule for node.exe on the port, Private networks only, local subnet only. It never
     changes the Wi-Fi adapter's IP settings.
   - Recommend a DHCP reservation for the PC in the router.
3. **Autostart** (`install-autostart.ps1 -AppDir <AppDir> -User <user>`, admin to create the task; the task itself runs
   with normal rights).
   - Always pass `-User "$env:USERDOMAIN\$env:USERNAME"`, computed in the **non-elevated** shell. On a standard-user PC,
     UAC elevates as a different admin account, and the task must belong to the person who signs in.
   - If LibreHardwareMonitor is used, add `-LhmSource <folder>` from `detect.json` → `lhm.installedIn`. It copies LHM to
     Program Files and runs that copy elevated.
   - Then **stop the server you started in step 6** (close that process) and run `Start-ScheduledTask 'PC Deck'`, so only
     one copy runs. A second copy would exit by itself, because the port is taken.
   - **Undo:** `-Remove`.
4. **Claude Code notifications** (not admin, but changes `~/.claude/settings.json`). Run:
   `node "$AppDir\scripts\install-hooks.js" --app "$AppDir"`. It backs up first, keeps all existing hooks, and adds one
   entry each for Stop, Notification and UserPromptSubmit. The hooks apply only to sessions started afterwards.
   - **Undo:** `--uninstall`.
5. **LibreHardwareMonitor** (optional, for CPU temperature). If it's not installed and the user wants CPU temperature,
   ask before `winget install LibreHardwareMonitor.LibreHardwareMonitor`. Then tell them to open it as admin once and
   enable **Options → Remote Web Server → Run** (port 8085).

## Step 8: Connect the device

Follow `references/devices.md` for the user's device type. In short:
1. Turn on USB tethering or Personal Hotspot (or join the same Wi-Fi).
2. Open the address shown on `http://localhost:<port>/pair` in the device browser.
3. Type the 6-digit code.
4. Make it full screen: on Android, tap the "Tap for full screen" hint or add it to the home screen. On iOS, use
   Share → Add to Home Screen.
5. Keep the screen on: on Android Chrome, set the flag in `devices.md` with the exact address. On iOS, set Auto-Lock to
   Never while docked.

## Step 9: Verify with the user

- `http://localhost:<port>/pair` lists the device under "Paired devices".
- Pressing **Vol +** on the device changes the PC volume. The **Mic** button turns red when the mic is muted in Windows.
- Each enabled widget shows data. PC and Network only measure while their tab is open.
- If notifications were installed: in a **new** Claude Code session, finish a prompt and see "Claude finished" on
  the device.

Then summarize:
- what was installed and where
- which consents were used
- how to change things later
- how to uninstall

## Later changes

Edit `<AppDir>\config.json` directly (reference: `references/config-reference.md`), or re-run the questionnaire for
just that part and step 5. The server reloads the config, and the device picks up layout and button changes within a
minute. A port change needs a server restart and a firewall re-run.

## Uninstall

Stop the server, then run each of these if it was set up:
- `Stop-ScheduledTask 'PC Deck'`, then `install-autostart.ps1 -Remove` (admin)
- `allow-usb-firewall.ps1 -Remove` (admin)
- `install-hooks.js --uninstall`

Then delete `<AppDir>` after asking: it contains the pairings and logs.
