# PC Deck: detects what this PC has, and prints one JSON object on stdout.
# Read-only: changes nothing, needs no admin rights, never reads file contents with secrets
# (for Claude it only checks that the login file EXISTS).
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File detect.ps1 [-Out detect.json]
# ASCII only (Windows PowerShell 5.1).
param([string]$Out)
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

# Keep in sync with app/src/usbnet.js and scripts/allow-usb-firewall.ps1.
$UsbDesc = 'Remote NDIS|RNDIS|Apple Mobile Device Ethernet'

function Test-Cmd($name) { $c = Get-Command $name -ErrorAction SilentlyContinue; if ($c) { $c.Source } else { $null } }
function First($x) { @($x) | Select-Object -First 1 }

$startApps = @(Get-StartApps)
function Find-StartApp([string]$pattern, [string]$exclude) {
  $m = $startApps | Where-Object { $_.Name -match $pattern -and (-not $exclude -or $_.Name -notmatch $exclude) } | Select-Object -First 1
  if ($m) { [ordered]@{ name = $m.Name; appId = $m.AppID; target = 'shell:AppsFolder\' + $m.AppID } } else { $null }
}

# ---------------- Node.js ----------------
$nodePath = Test-Cmd 'node'
$nodeVer = $null
if ($nodePath) { $nodeVer = (& node -v 2>$null) }

# ---------------- network: USB tethering + local network ----------------
function Get-AdapterInfo($a) {
  $ip = Get-NetIPAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1
  $cfg = Get-NetIPConfiguration -InterfaceIndex $a.ifIndex
  $prof = Get-NetConnectionProfile -InterfaceIndex $a.ifIndex
  [ordered]@{
    name = $a.Name; description = $a.InterfaceDescription; status = "$($a.Status)"
    ipv4 = $(if ($ip) { $ip.IPAddress } else { $null })
    prefixLength = $(if ($ip) { [int]$ip.PrefixLength } else { $null })
    origin = $(if ($ip) { "$($ip.PrefixOrigin)" } else { $null })
    gateway = $(if ($cfg.IPv4DefaultGateway) { (First $cfg.IPv4DefaultGateway).NextHop } else { $null })
    networkCategory = $(if ($prof) { "$((First $prof).NetworkCategory)" } else { $null })
  }
}
$adapters = @(Get-NetAdapter)
$usb = @()
foreach ($a in ($adapters | Where-Object { $_.InterfaceDescription -match $UsbDesc })) {
  $i = Get-AdapterInfo $a
  $i.kind = $(if ($a.InterfaceDescription -match 'Apple') { 'apple' } else { 'android' })
  $usb += $i
}
$appleDriver = [bool]((Get-Service 'Apple Mobile Device Service') -or (Get-AppxPackage -Name 'AppleInc.AppleDevices*') -or (Get-AppxPackage -Name 'AppleInc.iTunes*'))
# iPhone/iPad plugged in (seen as a USB device) but no network adapter: usually the Apple driver or Personal Hotspot is missing.
$applePlugged = [bool](Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match 'VID_05AC' })

$usbNames = @($usb | ForEach-Object { $_.name })
$defRoute = Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Where-Object { $usbNames -notcontains $_.InterfaceAlias } |
  Sort-Object { $_.RouteMetric + (Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4).InterfaceMetric } | Select-Object -First 1
$lan = @()
foreach ($a in ($adapters | Where-Object { $_.Status -eq 'Up' -and $_.InterfaceDescription -notmatch $UsbDesc -and $_.InterfaceDescription -notmatch 'Hyper-V|VirtualBox|VMware|WireGuard|TAP-|Loopback|Bluetooth' })) {
  $i = Get-AdapterInfo $a
  $i.wireless = [bool]($a.PhysicalMediaType -match '802\.11' -or $a.InterfaceDescription -match 'Wi-?Fi|Wireless|WLAN|802\.11')
  $i.defaultRoute = [bool]($defRoute -and $defRoute.InterfaceAlias -eq $a.Name)
  $lan += $i
}

# ---------------- audio: microphones and HID headsets ----------------
# Capture endpoints have instance ids with {0.0.1.00000000}; playback ones {0.0.0.00000000}.
$mics = @(Get-PnpDevice -PresentOnly -Class AudioEndpoint | Where-Object { $_.InstanceId -match '\{0\.0\.1\.00000000\}' -and $_.Status -eq 'OK' } |
  ForEach-Object { $_.FriendlyName } | Sort-Object -Unique)

# Headsets whose hardware mute button can be followed over HID. The report layout is device specific,
# so only devices in this table get mute sync; every other headset gets a plain Windows mic toggle.
$known = @(
  @{ id = 'hyperx-cloud-iii-s'; label = 'HyperX Cloud III S'; vid = '03F0'; pid = '06BE'; prefix = '0D02030003'; index = 5; micMatch = 'HyperX' }
)
$headsets = @()
$hid = @(Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match 'VID_([0-9A-F]{4})&PID_([0-9A-F]{4})' })
foreach ($k in $known) {
  $hit = $hid | Where-Object { $_.InstanceId -match "VID_$($k.vid)&PID_$($k.pid)" } | Select-Object -First 1
  if ($hit) { $headsets += [ordered]@{ profile = $k.id; label = $k.label; vid = $k.vid; pid = $k.pid; prefix = $k.prefix; index = $k.index; micMatch = $k.micMatch } }
}
# Other USB headsets (information only: no mute sync).
$audioVendors = '046D|0951|03F0|1038|1B1C|1532|0B05|1395|047F|0D8C|31B2|3434'
$otherHeadsets = @($hid | Where-Object { $_.Class -eq 'MEDIA' -and $_.InstanceId -match "VID_($audioVendors)" } | ForEach-Object { $_.FriendlyName } | Sort-Object -Unique)

# ---------------- GPU ----------------
$smi = Test-Cmd 'nvidia-smi'
if (-not $smi -and (Test-Path "$env:SystemRoot\System32\nvidia-smi.exe")) { $smi = "$env:SystemRoot\System32\nvidia-smi.exe" }
$nvName = $null
if ($smi) { $nvName = (& $smi --query-gpu=name --format=csv,noheader 2>$null | Select-Object -First 1) }
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })

# ---------------- AI tools ----------------
$home_ = [Environment]::GetFolderPath('UserProfile')
$codexPkg = Get-AppxPackage OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1
$codexExe = $null
if ($codexPkg) { $p = Join-Path $codexPkg.InstallLocation 'app\resources\codex.exe'; if (Test-Path $p) { $codexExe = $p } }
$codex = [ordered]@{
  app = [bool]$codexPkg; exe = $codexExe; cli = (Test-Cmd 'codex')
  sessions = (Test-Path (Join-Path $home_ '.codex\sessions'))
  startApp = (Find-StartApp '^Codex$|^OpenAI Codex$|^ChatGPT Codex$')
}
if (-not $codex.startApp -and $codexPkg) {
  # Store app not listed under an obvious Start menu name: build the AppsFolder id from its manifest.
  $appEl = First ((Get-AppxPackageManifest $codexPkg).Package.Applications.Application)
  if ($appEl) {
    $id = "$($codexPkg.PackageFamilyName)!$($appEl.Id)"
    $codex.startApp = [ordered]@{ name = 'Codex'; appId = $id; target = 'shell:AppsFolder\' + $id }
  }
}
$codex.available = [bool]($codex.app -or $codex.cli -or $codex.sessions)

$claudeDir = Join-Path $home_ '.claude'
$claude = [ordered]@{
  configDir = (Test-Path $claudeDir)
  projects = (Test-Path (Join-Path $claudeDir 'projects'))
  loginFileExists = (Test-Path (Join-Path $claudeDir '.credentials.json'))   # existence only, never read here
  settingsFile = (Test-Path (Join-Path $claudeDir 'settings.json'))
  cli = (Test-Cmd 'claude')
  startApp = (Find-StartApp '^Claude$')
}
$claude.available = [bool]($claude.projects -or $claude.cli -or $claude.startApp)
$claude.hooksInstalled = $false
if ($claude.settingsFile) { $claude.hooksInstalled = [bool](Select-String -Path (Join-Path $claudeDir 'settings.json') -Pattern 'deck-notify' -SimpleMatch -Quiet) }

# ---------------- media apps ----------------
$spotifyExe = Join-Path $env:APPDATA 'Spotify\Spotify.exe'
$spotify = [ordered]@{
  startApp = (Find-StartApp '^Spotify')
  store = [bool](Get-AppxPackage SpotifyAB.SpotifyMusic)
  exe = $(if (Test-Path $spotifyExe) { $spotifyExe } else { $null })
}
$spotify.installed = [bool]($spotify.startApp -or $spotify.store -or $spotify.exe)
$tidal = [ordered]@{ startApp = (Find-StartApp '^TIDAL$') }
$tidal.installed = [bool]$tidal.startApp

# ---------------- LibreHardwareMonitor (CPU temperature) ----------------
$lhmPaths = @()
foreach ($p in @("$env:ProgramFiles\LibreHardwareMonitor")) { if (Test-Path (Join-Path $p 'LibreHardwareMonitor.exe')) { $lhmPaths += $p } }
Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Directory -Filter 'LibreHardwareMonitor*' | ForEach-Object {
  $exe = Get-ChildItem $_.FullName -Recurse -Filter 'LibreHardwareMonitor.exe' | Select-Object -First 1
  if ($exe) { $lhmPaths += $exe.DirectoryName }
}
$lhmWeb = $false
try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:8085/data.json'; $lhmWeb = ($r.StatusCode -eq 200) } catch { }
$lhm = [ordered]@{
  installedIn = @($lhmPaths | Sort-Object -Unique)
  running = [bool](Get-Process LibreHardwareMonitor)
  webServer8085 = $lhmWeb
  programFilesCopy = (Test-Path "$env:ProgramFiles\LibreHardwareMonitor\LibreHardwareMonitor.exe")
}

# ---------------- apps for the default buttons ----------------
$apps = [ordered]@{
  windowsTerminal = [bool](Test-Cmd 'wt')
  terminal = (Find-StartApp '^Terminal$|^Windows Terminal$')
  documents = [Environment]::GetFolderPath('MyDocuments')
  chrome = (Find-StartApp '^Google Chrome$')
  edge = (Find-StartApp '^Microsoft Edge$')
  firefox = (Find-StartApp '^Firefox')
}

# ---------------- existing PC Deck setup ----------------
$existing = [ordered]@{
  firewallRules = @(Get-NetFirewallRule -DisplayName 'PC Deck*' | ForEach-Object { $_.DisplayName })
  tasks = @(Get-ScheduledTask | Where-Object { $_.TaskName -like '*PC Deck*' } | ForEach-Object { $_.TaskName })
  portsInUse = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 8787, 8788, 8789, 8790 } | ForEach-Object { $_.LocalPort } | Sort-Object -Unique)
}

$os = Get-CimInstance Win32_OperatingSystem
$result = [ordered]@{
  schema = 1
  os = [ordered]@{ caption = $os.Caption; build = $os.BuildNumber }
  node = [ordered]@{ path = $nodePath; version = $nodeVer }
  usb = [ordered]@{ adapters = @($usb); appleDriver = $appleDriver; applePluggedIn = $applePlugged }
  lan = [ordered]@{ adapters = @($lan) }
  audio = [ordered]@{ microphones = @($mics); headsets = @($headsets); otherHeadsets = @($otherHeadsets) }
  gpu = [ordered]@{ nvidia = [bool]$nvName; nvidiaName = $nvName; nvidiaSmi = $smi; all = @($gpus) }
  claude = $claude
  codex = $codex
  spotify = $spotify
  tidal = $tidal
  lhm = $lhm
  apps = $apps
  existing = $existing
}
$json = $result | ConvertTo-Json -Depth 8
if ($Out) { [IO.File]::WriteAllText($Out, $json, (New-Object Text.UTF8Encoding $false)) }
$json
