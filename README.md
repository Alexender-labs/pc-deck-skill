# PC Deck

Turn an old (or current) **Android or iOS phone or tablet** into a **dashboard + stream deck** for your Windows PC.
It connects over a USB cable (or, opt-in, local Wi-Fi), with no cloud, account or app on the device: just the
browser.

PC Deck ships as an **agent skill** (the [SKILL.md](https://agentskills.io) standard) that works in **Claude Code** and
**OpenAI Codex**. The agent asks what you want to see, the color theme, the layout and the buttons. Then it detects your
hardware, generates the config, starts the server, and walks you through pairing the device. Every admin or
persistent step needs your explicit consent.

## What it shows

- **AI:** Claude Code and Codex usage: real 5h and weekly limits, with time to reset. The estimated API-price cost
  of your Claude Code usage. Tokens today / this week / this month. Gauges turn **yellow at 70%** and **red at 90%**.
- **PC:** CPU usage and threads, RAM, and CPU temperature (with LibreHardwareMonitor). GPU usage, temperature, VRAM
  and power (NVIDIA, via `nvidia-smi`).
- **Network:** ping to the internet and to the router, live down/up speed, connections, and today's data use per app.
- **Buttons** (default set, fully editable):
  - Media and sound: Play/Pause, Previous, Next, **Mic on/off**, Vol −, Vol +.
  - Apps and places: Claude, Codex, Spotify, Terminal, Documents, Browser, Task Manager.
  - Add your own: open any app, folder or URL, press a **hotkey**, send a media key, or run a command.
- **Now playing:** title, artist, cover and progress from any app using Windows media controls. Tap for play/pause.
- **Notifications:** "Claude finished", "Claude is waiting for you" and "Codex finished" pop up on the device and
  vibrate.
- **Screen care:** goes fully black when you're away from the PC, dims at night, and shifts a few pixels every 3
  minutes against OLED burn-in.

Anything your PC doesn't have (no NVIDIA, no Codex, no LibreHardwareMonitor, no supported headset) is simply hidden.

## Install the skill

The skill folder must be named `pc-deck`, matching the `name` in `SKILL.md`.

**Claude Code** (personal skills):
```powershell
git clone https://github.com/Alexender-labs/pc-deck-skill "$env:USERPROFILE\.claude\skills\pc-deck"
```
Then, in Claude Code: *"Install PC Deck"* (or `/pc-deck`).

**Codex** (user skills live in `~/.agents/skills`, per the Codex docs):
```powershell
git clone https://github.com/Alexender-labs/pc-deck-skill "$env:USERPROFILE\.agents\skills\pc-deck"
```
Then, in Codex: *"Install PC Deck"* (or `$pc-deck`). Codex picks up new skills automatically; restart it if the skill
doesn't appear.

Requirements: Windows 10/11, [Node.js](https://nodejs.org) 18+ (the skill offers to install it), and a phone or tablet
with a browser.

## Manual install (without an agent)

```powershell
$AppDir = "$env:USERPROFILE\PC Deck"
Copy-Item -Recurse .\app $AppDir; Copy-Item -Recurse .\scripts "$AppDir\scripts"
powershell -ExecutionPolicy Bypass -File "$AppDir\scripts\detect.ps1" -Out "$AppDir\data\detect.json"
node "$AppDir\scripts\build-config.js" --detect "$AppDir\data\detect.json" --out "$AppDir\config.json"   # add --answers answers.json to customize
& "$AppDir\run-deck.cmd"
```
Then open `http://localhost:8787/pair`. See [references/questionnaire.md](references/questionnaire.md) for the
`answers.json` options, [references/config-reference.md](references/config-reference.md) for every config key, and
[references/devices.md](references/devices.md) for device setup.

## Privacy and security

**The connection is local only.**
- The server listens on `127.0.0.1` (the PC itself) and on the PC's address in the **USB tethering** network. That
  network is a private link between the device and the PC.
- Only if you enable Wi-Fi mode does it also listen on the PC's private LAN address. It never listens on `0.0.0.0` or a
  public address.
- Nothing is sent anywhere except the two limit lookups described below.

**Pairing.**
- A device must enter a 6-digit code shown only on `http://localhost:<port>/pair`, a page that opens only on the PC.
- Codes expire after 10 minutes, work once, and lock after 5 wrong tries.
- The device then gets a random token in an `HttpOnly; SameSite=Strict` cookie. Only SHA-256 hashes are stored, in
  `data/paired.json`.
- Every request is checked against the exact address it arrived on (Host/Origin). Actions need an `X-Deck` header.
  The device only ever sends a button id; what a button runs lives only in `config.json` on the PC.

**Claude limits.**
- To show your real Claude Code 5h and weekly limits, the server reads your local Claude Code login token from
  `~/.claude/.credentials.json`. It calls `https://api.anthropic.com/api/oauth/usage`, which is an **unofficial,
  undocumented endpoint** (the one Claude Code itself uses).
- The token is **never displayed, logged, copied, stored elsewhere or refreshed**. When it expires, PC Deck keeps the
  last value until Claude Code refreshes it.
- The endpoint may stop working after an update.
- You can turn this off (`"claudeLimits": false`); then the panel shows an estimate from local logs.

**Codex limits.**
- PC Deck asks the locally installed Codex (`codex app-server`, `account/rateLimits/read`) every 3 minutes. Codex
  handles its own login; PC Deck never sees a Codex token.
- Codex notifications come from Codex's local session logs. PC Deck **never changes Codex's `notify` setting** or its
  config.

**Local data** stays in `<AppDir>\data\`: pairings, logs, caches and the detection result. It's never committed
(see `.gitignore`).

### What each admin / persistent step does

Each one runs only after you agree to it, and each can be undone.

| Step | Needs admin | What it changes | Undo |
|---|---|---|---|
| `scripts/allow-usb-firewall.ps1` | yes | See below | `-Remove` |
| `allow-usb-firewall.ps1 -Wifi` (opt-in) | yes | Firewall rule "PC Deck (Wi-Fi)": node.exe, that port, LAN adapter, local subnet, **Private** networks only. The Wi-Fi adapter's IP settings are not touched. | `-Remove` |
| `scripts/install-autostart.ps1` | yes (to register) | Task "PC Deck" at sign-in, running with **normal rights**, no window. With `-LhmSource`: copies LibreHardwareMonitor to `C:\Program Files\LibreHardwareMonitor` and adds the task "LibreHardwareMonitor (PC Deck)", **elevated** (needed for CPU temperature). Elevated tasks never run from user-writable folders. | `-Remove` |
| `scripts/install-hooks.js` | no | Backs up `~/.claude/settings.json` (`.bak-pcdeck-<time>`). Adds one `Stop`, `Notification` and `UserPromptSubmit` hook that runs `hooks/deck-notify.js`, which only POSTs to `127.0.0.1`. Existing hooks are kept. | `--uninstall` |

What `allow-usb-firewall.ps1` changes:
- Firewall rule "PC Deck (USB device)": inbound TCP on the PC Deck port, `node.exe` only, the USB tethering adapter
  only, local subnet only.
- Metric 1000 on that adapter, so internet traffic and DNS never go through the phone.
- A fixed PC address on that adapter: `.55` of the phone's subnet, or the last usable host for small subnets such as
  iPhone `/28`. No gateway and no DNS.

## Uninstall

```powershell
Stop-ScheduledTask 'PC Deck' -ErrorAction SilentlyContinue
powershell -ExecutionPolicy Bypass -File "$AppDir\scripts\install-autostart.ps1" -Remove      # admin
powershell -ExecutionPolicy Bypass -File "$AppDir\scripts\allow-usb-firewall.ps1" -Remove     # admin
node "$AppDir\scripts\install-hooks.js" --uninstall
```
Then delete the app folder.

## Repository layout

```
SKILL.md                  instructions for the installing agent (Claude Code / Codex)
app/                      the PC Deck server (Node.js, no dependencies) and web UI
scripts/detect.ps1        read-only detection -> JSON
scripts/build-config.js   answers + detection -> config.json
scripts/install-hooks.js  Claude Code notification hooks (backup + merge)
scripts/allow-usb-firewall.ps1, scripts/install-autostart.ps1   admin steps
references/               questionnaire, config reference, device setup
config.example.json       every option, plus ready-made snippets under "_examples"
```

## Notes

- The Claude cost is an **estimate at API prices** (`pricing` in config). On a subscription you don't pay this.
- The CPU, network and media helpers use Windows APIs through one long-lived PowerShell process (`app/src/winhost.ps1`).
  Typical load: about 1–1.5% CPU, with Node using ~70 MB and the helper ~110 MB.

## Pe scurt, în română

PC Deck transformă un telefon sau o tabletă (Android, iPhone, iPad) într-un dashboard și stream deck pentru PC-ul cu
Windows:
- limitele Claude Code și Codex;
- procesorul, placa video și rețeaua;
- butoane pentru media, microfon, aplicații, scurtături și scripturi.

Legătura merge prin cablu USB (partajare internet prin USB sau Personal Hotspot) sau, opțional, prin Wi-Fi-ul de
acasă, cu împerechere printr-un cod de 6 cifre. Nimic nu trece prin internet. Excepție fac cele două citiri de limite
descrise mai sus. Pentru limitele Claude, tokenul local din `~/.claude/.credentials.json` e citit printr-un endpoint
neoficial. Tokenul nu e afișat, salvat sau reînnoit.

Instalare: clonează repo-ul în `%USERPROFILE%\.claude\skills\pc-deck` (Claude Code) sau în
`%USERPROFILE%\.agents\skills\pc-deck` (Codex) și cere agentului „Install PC Deck”. Agentul te întreabă ce vrei să
vezi, ce culori, ce așezare și ce butoane vrei. Pașii de administrator îi rulează doar cu acordul tău.

## License

MIT, see [LICENSE](LICENSE).
