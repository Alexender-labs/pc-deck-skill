# PC Deck: starts the dashboard automatically at Windows sign-in. RUN AS ADMINISTRATOR, only with consent.
#
# 1) Task "PC Deck": runs <AppDir>\run-deck.cmd with NORMAL rights (RunLevel Limited), without a
#    window (conhost --headless). run-deck.cmd restarts the server 5 s after it stops; logs go to
#    <AppDir>\data\server.log. This task is not elevated, so running it from a user folder is fine.
# 2) Optional, with -LhmSource <folder with LibreHardwareMonitor.exe>: task
#    "LibreHardwareMonitor (PC Deck)" that runs LibreHardwareMonitor ELEVATED (it needs admin rights
#    to read the CPU temperature). An elevated task must never run a program from a folder the user
#    can write to, so LibreHardwareMonitor is first copied to "C:\Program Files\LibreHardwareMonitor"
#    (only administrators can change it) and the task runs that copy. This copy is not updated by
#    winget: re-run this script after updating LibreHardwareMonitor.
#    In LibreHardwareMonitor: Options > Remote Web Server > Run (port 8085), once.
# -Remove deletes both tasks (the Program Files copy is left; delete it by hand if you want).
#
#   powershell -ExecutionPolicy Bypass -File install-autostart.ps1 -AppDir <folder> [-User DOMAIN\name] [-LhmSource <folder>]
#   powershell -ExecutionPolicy Bypass -File install-autostart.ps1 -Remove
# ASCII only (Windows PowerShell 5.1).
param([string]$AppDir, [string]$User, [string]$LhmSource, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$TaskDeck = 'PC Deck'
$TaskLhm = 'LibreHardwareMonitor (PC Deck)'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Write-Host 'Run this script as administrator.'; exit 1 }

if ($Remove) {
  foreach ($t in $TaskDeck, $TaskLhm) {
    if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) {
      Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
      Unregister-ScheduledTask -TaskName $t -Confirm:$false
      Write-Host "Removed task '$t'."
    }
  }
  exit 0
}

if (-not $AppDir) {
  $guess = Split-Path $PSScriptRoot -Parent
  if (Test-Path (Join-Path $guess 'server.js')) { $AppDir = $guess }
}
if (-not $AppDir -or -not (Test-Path (Join-Path $AppDir 'run-deck.cmd'))) { Write-Host 'Pass -AppDir <folder where PC Deck is installed> (it must contain run-deck.cmd).'; exit 1 }
$AppDir = (Resolve-Path $AppDir).Path
if (-not $User) { $User = "$env:USERDOMAIN\$env:USERNAME" }

# --- 1) dashboard ---
# Exactly ONE pair of quotes around the path: conhost --headless breaks the usual cmd "" quoting.
$cmdFile = Join-Path $AppDir 'run-deck.cmd'
$args1 = "--headless cmd.exe /d /c `"$cmdFile`""
$a = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument $args1 -WorkingDirectory $AppDir
$t = New-ScheduledTaskTrigger -AtLogOn -User $User
$p = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskDeck -Description 'PC Deck dashboard for the phone/tablet, without admin rights.' `
  -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null
Write-Host "Task '$TaskDeck' created for $User (normal rights): $cmdFile"

# --- 2) LibreHardwareMonitor (optional) ---
if ($LhmSource) {
  $src = (Resolve-Path $LhmSource).Path
  if (-not (Test-Path (Join-Path $src 'LibreHardwareMonitor.exe'))) { Write-Host "LibreHardwareMonitor.exe not found in $src"; exit 1 }
  $dst = Join-Path $env:ProgramFiles 'LibreHardwareMonitor'
  if ($src -ne $dst) {
    Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Milliseconds 800
    robocopy $src $dst /E /XF *.db /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copying LibreHardwareMonitor failed ($LASTEXITCODE)" }
  }
  $a2 = New-ScheduledTaskAction -Execute (Join-Path $dst 'LibreHardwareMonitor.exe') -WorkingDirectory $dst
  $t2 = New-ScheduledTaskTrigger -AtLogOn -User $User
  $p2 = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Highest
  $s2 = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskLhm -Description 'Sensors (CPU temperature) for PC Deck. Runs the admin-only copy in Program Files.' `
    -Action $a2 -Trigger $t2 -Principal $p2 -Settings $s2 -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskLhm
  Write-Host "LibreHardwareMonitor copied to $dst and task '$TaskLhm' created (elevated)."
  Write-Host 'If not done yet, in LibreHardwareMonitor: Options > Remote Web Server > Run (port 8085).'
}

Write-Host "Start now without signing out:  Start-ScheduledTask '$TaskDeck'"
