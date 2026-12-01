# PC Deck: lets the phone/tablet reach the dashboard. RUN AS ADMINISTRATOR, only with the user's consent.
#
# What it does (USB, always):
#   1. Firewall rule "PC Deck (USB device)": inbound TCP <port>, program node.exe only, only on the
#      USB tethering adapter(s) (Android "Remote NDIS" / Apple "Mobile Device Ethernet"), only from
#      that adapter's own subnet (LocalSubnet).
#   2. Lowest priority for that adapter (interface metric 1000), so Windows never sends internet
#      traffic or DNS through the phone.
#   3. Fixed PC address on that adapter: host .55 of the subnet the phone uses (or the last usable
#      host when the subnet is too small, e.g. iPhone /28), with NO gateway and NO DNS. Phones give
#      the PC a new address every time sharing restarts; the bookmark, the Chrome flag and the
#      pairing cookie are tied to the address, so it is pinned. Skip with -NoFixedIp.
# With -Wifi (opt-in), additionally:
#   4. Firewall rule "PC Deck (Wi-Fi)": same port, node.exe only, only on the local network adapter
#      (Wi-Fi/Ethernet carrying the default route, or -WifiAdapter), only LocalSubnet, only when
#      Windows treats that network as Private. The Wi-Fi adapter's IP settings are NEVER changed.
# -Remove undoes 1, 2 and 4 and switches the USB adapter back to automatic (DHCP).
#
# Safe to re-run (e.g. after plugging the phone into another USB port, or when the phone moved to a new
# subnet and the dashboard stopped loading: it goes back to DHCP, learns the new subnet, pins again).
#
#   powershell -ExecutionPolicy Bypass -File allow-usb-firewall.ps1 -AppDir <folder> [-Port 8787] [-Wifi] [-WifiAdapter <name>] [-NoFixedIp] [-HostPart 55]
#   powershell -ExecutionPolicy Bypass -File allow-usb-firewall.ps1 -Remove [-AppDir <folder>]
# ASCII only (Windows PowerShell 5.1).
param(
  [string]$AppDir,
  [int]$Port = 0,
  [switch]$Wifi,
  [string]$WifiAdapter,
  [switch]$NoFixedIp,
  [int]$HostPart = 55,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$UsbDesc = 'Remote NDIS|RNDIS|Apple Mobile Device Ethernet'   # keep in sync with app/src/usbnet.js
$RuleUsb = 'PC Deck (USB device)'
$RuleWifi = 'PC Deck (Wi-Fi)'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Write-Host 'Run this script as administrator (right-click PowerShell > Run as administrator).'; exit 1 }

# App folder: given, or the parent of this script when it was copied next to the app.
if (-not $AppDir) {
  $guess = Split-Path $PSScriptRoot -Parent
  if (Test-Path (Join-Path $guess 'server.js')) { $AppDir = $guess }
}
if ($AppDir) { $AppDir = (Resolve-Path $AppDir).Path }
if ($Port -eq 0) {
  $Port = 8787
  if ($AppDir -and (Test-Path (Join-Path $AppDir 'config.json'))) {
    $cfg = Get-Content (Join-Path $AppDir 'config.json') -Raw | ConvertFrom-Json
    if ($cfg.port) { $Port = [int]$cfg.port }
  }
}

$aliases = @(Get-NetAdapter | Where-Object { $_.InterfaceDescription -match $UsbDesc } | ForEach-Object { $_.Name })

if ($Remove) {
  Get-NetFirewallRule -DisplayName $RuleUsb -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Get-NetFirewallRule -DisplayName $RuleWifi -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  foreach ($a in $aliases) {
    Get-NetIPAddress -InterfaceAlias $a -AddressFamily IPv4 -ErrorAction SilentlyContinue | Remove-NetIPAddress -Confirm:$false
    Set-NetIPInterface -InterfaceAlias $a -Dhcp Enabled -AutomaticMetric Enabled -ErrorAction SilentlyContinue
    Set-DnsClientServerAddress -InterfaceAlias $a -ResetServerAddresses -ErrorAction SilentlyContinue
  }
  Write-Host "Removed the PC Deck firewall rules. USB adapter(s) back to automatic: $($aliases -join ', ')"
  exit 0
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host 'Node.js not found on PATH.'; exit 1 }

# ---------------- USB ----------------
if (-not $aliases) {
  Write-Host 'No USB tethering adapter found. Turn on USB tethering (Android) or Personal Hotspot (iPhone/iPad), then run again.'
  if (-not $Wifi) { exit 1 }
} else {
  Get-NetFirewallRule -DisplayName $RuleUsb -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $RuleUsb -Description 'PC Deck dashboard, only for the phone/tablet connected over USB.' `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Program $node `
    -InterfaceAlias $aliases -RemoteAddress LocalSubnet -Profile Any | Out-Null
  Write-Host "Firewall rule '$RuleUsb' (TCP $Port, node.exe) for: $($aliases -join ', ')"

  foreach ($a in $aliases) {
    Set-NetIPInterface -InterfaceAlias $a -AutomaticMetric Disabled -InterfaceMetric 1000 -ErrorAction SilentlyContinue
  }
  Write-Host "Lowest priority (metric 1000) for: $($aliases -join ', ')"

  if (-not $NoFixedIp) {
    $dataDir = if ($AppDir) { Join-Path $AppDir 'data' } else { Join-Path $env:LOCALAPPDATA 'PC Deck' }
    $state = Join-Path $dataDir 'usb-phone.txt'   # the phone's address seen last time (not secret)
    function Get-UsbIp($a) {
      Get-NetIPAddress -InterfaceAlias $a -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1
    }
    function ConvertTo-UInt([string]$ip) { $b = ([Net.IPAddress]::Parse($ip)).GetAddressBytes(); [Array]::Reverse($b); [BitConverter]::ToUInt32($b, 0) }
    function ConvertFrom-UInt([uint32]$n) { $b = [BitConverter]::GetBytes($n); [Array]::Reverse($b); ([Net.IPAddress]$b).ToString() }

    foreach ($a in $aliases) {
      $ip = Get-UsbIp $a
      if ($ip -and $ip.PrefixOrigin -eq 'Manual') {
        $phone = if (Test-Path $state) { (Get-Content $state -Raw).Trim() } else { $null }
        if ($phone -and (Test-Connection $phone -Count 2 -Quiet)) { Write-Host "$a`: fixed address $($ip.IPAddress) still works"; continue }
        Write-Host "$a`: the phone does not answer on the old network, switching back to DHCP..."
        Get-NetIPAddress -InterfaceAlias $a -AddressFamily IPv4 -ErrorAction SilentlyContinue | Remove-NetIPAddress -Confirm:$false
        Set-NetIPInterface -InterfaceAlias $a -Dhcp Enabled
        $ip = $null
        for ($i = 0; $i -lt 30 -and -not $ip; $i++) { Start-Sleep 1; $ip = Get-UsbIp $a }
      }
      if (-not $ip) { Write-Host "$a`: no address yet. Turn on USB tethering / Personal Hotspot and run again."; continue }
      $gw = (Get-NetIPConfiguration -InterfaceAlias $a).IPv4DefaultGateway.NextHop
      # Pick host .$HostPart inside the subnet; if the subnet is too small, the last usable host.
      $prefix = [int]$ip.PrefixLength
      $size = [uint32][math]::Pow(2, 32 - $prefix)
      $net = (ConvertTo-UInt $ip.IPAddress) -band ([uint32]([math]::Pow(2, 32) - $size))
      $hostN = if ($HostPart -ge 1 -and $HostPart -le ($size - 2)) { [uint32]$HostPart } else { [uint32]($size - 2) }
      $want = ConvertFrom-UInt ($net + $hostN)
      if ($gw -and $want -eq $gw) { $want = ConvertFrom-UInt ($net + $hostN - 1) }
      Set-NetIPInterface -InterfaceAlias $a -Dhcp Disabled
      Get-NetRoute -InterfaceAlias $a -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Remove-NetRoute -Confirm:$false
      Get-NetIPAddress -InterfaceAlias $a -AddressFamily IPv4 -ErrorAction SilentlyContinue | Remove-NetIPAddress -Confirm:$false
      New-NetIPAddress -InterfaceAlias $a -IPAddress $want -PrefixLength $prefix | Out-Null
      Set-DnsClientServerAddress -InterfaceAlias $a -ResetServerAddresses
      if ($gw) { New-Item -ItemType Directory -Force $dataDir | Out-Null; Set-Content $state $gw -Encoding ascii }
      Write-Host "$a`: fixed address $want/$prefix, no gateway, no DNS (phone: $gw)"
      Write-Host "On the device: http://$want`:$Port"
    }
  }
}

# ---------------- Wi-Fi / local network (opt-in) ----------------
if ($Wifi) {
  $lan = $WifiAdapter
  if (-not $lan) {
    $r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object { $aliases -notcontains $_.InterfaceAlias } |
      Sort-Object { $_.RouteMetric + (Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4).InterfaceMetric } | Select-Object -First 1
    if ($r) { $lan = $r.InterfaceAlias }
  }
  if (-not $lan) { Write-Host 'No local network adapter with a default route found; pass -WifiAdapter <name>.'; exit 1 }
  $cat = (Get-NetConnectionProfile -InterfaceAlias $lan -ErrorAction SilentlyContinue | Select-Object -First 1).NetworkCategory
  Get-NetFirewallRule -DisplayName $RuleWifi -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $RuleWifi -Description 'PC Deck dashboard over the local network (opt-in). Devices still need the pairing code.' `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Program $node `
    -InterfaceAlias $lan -RemoteAddress LocalSubnet -Profile Private | Out-Null
  Write-Host "Firewall rule '$RuleWifi' (TCP $Port, node.exe, Private networks only) for: $lan"
  if ("$cat" -ne 'Private') {
    Write-Host "WARNING: Windows treats '$lan' as a $cat network, so this rule does not apply there."
    Write-Host '  Only on your own home network: Settings > Network & internet > (your network) > Network profile type > Private.'
  }
  $lip = (Get-NetIPAddress -InterfaceAlias $lan -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1).IPAddress
  if ($lip) { Write-Host "On the device (Wi-Fi): http://$lip`:$Port  (tip: reserve this address for the PC in your router, so it never changes)" }
}
