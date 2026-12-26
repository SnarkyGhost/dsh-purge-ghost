# Relaunch executor: the only kill+start implementation.
# Steps: close old shell -> release asar -> start fresh shell -> raise its window.
# Signals over sleeps: process waits are Wait-Process, window detection polls the
# handle only as a condition check, and kicks repeat until the window exists.
param(
  [Parameter(Mandatory = $true)][string]$ExePath,
  [int]$WaitPid = 0,
  [int]$MainPid = 0,
  [string]$AsarPath = '',
  [string]$ReceiptPath = '',
  [string]$LogPath = '',
  [int]$WindowTimeoutMs = 60000,
  [int]$KickCount = 4,
  [int]$GraceMs = 2000,
  [int]$KickIntervalMs = 500,
  [string]$CleanupList = '',
  [switch]$NoRelaunch,
  [switch]$VerboseLog
)

$ErrorActionPreference = 'Continue'
if (-not $LogPath) { $LogPath = Join-Path $env:TEMP 'dsh-purge-ghost-relaunch.log' }

function Log([string]$m) {
  # Restart runs leave no log files; diagnostics are opt-in via -LogPath only.
  if (-not $VerboseLog) { return }
  try {
    Add-Content -LiteralPath $LogPath -Value (((Get-Date).ToUniversalTime().ToString('o')) + ' [relaunch] ' + $m) -Encoding utf8
  } catch {}
}

function Write-Receipt([bool]$ok, [hashtable]$extra) {
  if (-not $ReceiptPath) { return }
  $body = @{ ok = $ok; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); exe = $ExePath }
  foreach ($k in $extra.Keys) { $body[$k] = $extra[$k] }
  try {
    $json = $body | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($ReceiptPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}

if (-not (Test-Path -LiteralPath $ExePath)) {
  Log ('missing exe: ' + $ExePath)
  Write-Receipt $false @{ stage = 'config' }
  exit 1
}

Log ('start pid=' + $PID + ' exe=' + $ExePath + ' waitPid=' + $WaitPid + ' mainPid=' + $MainPid)
$exeNorm = $ExePath.ToLower().Replace('/', '\')

# 1) Close the shell tree first: the crashed-dialog is rendered by the shell, and
#    it only gets that chance after the host has already died. Killing the shell
#    first removes the window entirely.
if ($MainPid -gt 0 -and (Get-Process -Id $MainPid -ErrorAction SilentlyContinue)) {
  Log ('terminating shell tree pid=' + $MainPid)
  & taskkill.exe /PID $MainPid /T /F 2>$null | Out-Null
  Wait-Process -Id $MainPid -Timeout 5 -ErrorAction SilentlyContinue
}

# 2) Host: stop it outright. Measured runs show the host never honours WM_CLOSE;
#    the polite attempt only cost a second on the critical path.
if ($WaitPid -gt 0) {
  if (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) {
    Log ('force stopping host pid=' + $WaitPid)
    Stop-Process -Id $WaitPid -Force -ErrorAction SilentlyContinue
    Wait-Process -Id $WaitPid -Timeout 3 -ErrorAction SilentlyContinue
  }
}

# 3) Uninstall cleanup, then optionally stop here.
$Cleanup = @($CleanupList -split '\|' | Where-Object { $_ })
foreach ($dir in $Cleanup) {
  if (Test-Path -LiteralPath $dir) {
    try {
      Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction Stop
      Log ('removed ' + $dir)
    } catch {
      Log ('cleanup failed: ' + $dir + ' ' + $_)
    }
  }
}
if ($NoRelaunch) {
  Log 'no relaunch requested (cleanup only)'
  Write-Receipt $true @{ stage = 'cleanup'; cleanup = $Cleanup.Count }
  exit 0
}

# 4) Same-image leftovers (exclude self and this executor).
$residual = @()
Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
  if ($_.Id -eq $PID) { return }
  $ep = ''
  try { $ep = [string]$_.MainModule.FileName } catch { return }
  if (-not $ep) { return }
  if ($ep.ToLower().Replace('/', '\') -ne $exeNorm) { return }
  $residual += [int]$_.Id
}
foreach ($procId in $residual) {
  try { Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue } catch {}
}
if ($residual.Count -gt 0) {
  Wait-Process -Id $residual -Timeout 10 -ErrorAction SilentlyContinue
  Log ('cleared residual: ' + ($residual -join ','))
}

# 5) Release sealed asar before starting (packaged installs only).
if ($AsarPath -and (Test-Path -LiteralPath $AsarPath)) {
  $bak = $AsarPath + '.bak'
  for ($i = 0; $i -lt 40; $i++) {
    try {
      if (Test-Path -LiteralPath $bak) { Remove-Item -LiteralPath $bak -Force -ErrorAction SilentlyContinue }
      Move-Item -LiteralPath $AsarPath -Destination $bak -Force
      Log 'asar moved aside'
      break
    } catch {
      if ($i -eq 39) { Log ('asar move failed: ' + $_) }
      Start-Sleep -Milliseconds 200
    }
  }
}

# 6) Start the fresh shell.
foreach ($n in @('ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH')) {
  Remove-Item "Env:$n" -ErrorAction SilentlyContinue
}
if (-not $env:DSH_PROFILE) { $env:DSH_PROFILE = 'desktop' }
if (-not $env:DSH_SURFACE) { $env:DSH_SURFACE = 'desktop' }
if (-not $env:DSH_HOME) { $env:DSH_HOME = Join-Path $env:USERPROFILE '.dsh' }
$env:ELECTRON_NO_ATTACH_CONSOLE = '1'

$started = $null
$workDir = Split-Path -Parent $ExePath
try {
  # Start-Process (ShellExecuteEx) is what the fast run used: the shell hands the
  # GUI a normal show-state and a clean desktop association. Direct CreateProcess
  # via ProcessStartInfo started the tray quickly but delayed the main window.
  $startArgs = @{ FilePath = $ExePath; WorkingDirectory = $workDir; PassThru = $true; WindowStyle = 'Normal' }
  $started = Start-Process @startArgs
} catch {
  Log ('Start-Process failed: ' + $_)
  try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $ExePath
    $psi.WorkingDirectory = $workDir
    $psi.UseShellExecute = $false
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Normal
    $started = [System.Diagnostics.Process]::Start($psi)
  } catch { Log ('ProcessStartInfo fallback failed: ' + $_) }
}
if (-not $started) {
  Write-Receipt $false @{ stage = 'launch' }
  exit 3
}
Log ('launched pid=' + $started.Id)

# 7) Wait for the window. The handle check is the condition; kicks repeat until
#    the window exists, because a fresh shell does not show itself.
$start = (Get-Date).ToUniversalTime()
$deadline = $start.AddMilliseconds([Math]::Max(5000, $WindowTimeoutMs))
$nextKickAt = [Math]::Max(200, $GraceMs)
$lastKickAt = 0
$hwnd = 0
$ownerPid = 0
$kicked = 0

while ((Get-Date).ToUniversalTime() -lt $deadline) {
  $candidates = @()
  $p = Get-Process -Id $started.Id -ErrorAction SilentlyContinue
  if ($p) { $candidates += $p }
  if ($candidates.Count -eq 0) {
    $candidates = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
      try { $_.Path -and $_.Path.ToLower().Replace('/', '\') -eq $exeNorm } catch { $false }
    })
  }
  foreach ($proc in $candidates) {
    try { $proc.Refresh() } catch {}
    if ($proc.MainWindowHandle -ne 0) {
      $hwnd = [int64]$proc.MainWindowHandle
      $ownerPid = [int]$proc.Id
      break
    }
  }
  if ($hwnd -ne 0) { break }

  $elapsedMs = ((Get-Date).ToUniversalTime() - $start).TotalMilliseconds
  if ($elapsedMs -ge $nextKickAt -and $kicked -lt $KickCount) {
    $kicked++
    Log ('no main window after ' + [int]$elapsedMs + 'ms, kick #' + $kicked + ' via second instance')
    try {
      $kickArgs = @{ FilePath = $ExePath; WorkingDirectory = $workDir; WindowStyle = 'Normal' }
      Start-Process @kickArgs | Out-Null
    } catch { Log ('kick failed: ' + $_) }
    $nextKickAt = $elapsedMs + [Math]::Max(200, $KickIntervalMs)
    $lastKickAt = $elapsedMs
  }
  Start-Sleep -Milliseconds 250
}

$nowMs = ((Get-Date).ToUniversalTime() - $start).TotalMilliseconds
if ($hwnd -ne 0) {
  $sinceKick = if ($lastKickAt -gt 0) { [int]($nowMs - $lastKickAt) } else { -1 }
  Log ('main window pid=' + $ownerPid + ' hwnd=' + $hwnd + ' kicks=' + $kicked + ' afterLastKickMs=' + $sinceKick)
  Write-Receipt $true @{ stage = 'window'; windowPid = $ownerPid; hwnd = $hwnd; kicks = $kicked; afterLastKickMs = $sinceKick }
  exit 0
}

Log 'no main window within budget'
Write-Receipt $false @{ stage = 'window'; launchedPid = $started.Id; kicks = $kicked }
exit 4
