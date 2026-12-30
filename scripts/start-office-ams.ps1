# MIH Group AMS office PC launcher (Windows PowerShell 5.1+)
# Runs persistent SQLite-backed AMS locally and exposes HTTPS through a temporary
# Cloudflare Quick Tunnel. Keep this terminal open while AMS is in use.

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot 'backend'
$EnvFile = Join-Path $BackendDir '.env'
$EnvTemplate = Join-Path $BackendDir '.env.office.example'

function Get-DotEnvValue([string]$Name) {
  if (-not (Test-Path $EnvFile)) { return '' }
  foreach ($line in Get-Content $EnvFile) {
    if ($line -match '^\s*#') { continue }
    if ($line -match ('^\s*' + [regex]::Escape($Name) + '\s*=\s*(.*)$')) {
      return $Matches[1].Trim().Trim('"').Trim("'")
    }
  }
  return ''
}

if (-not (Test-Path $EnvFile)) {
  Copy-Item $EnvTemplate $EnvFile
  Write-Host ''
  Write-Host 'Created backend\.env from backend\.env.office.example.' -ForegroundColor Yellow
  Write-Host 'Set FRONTEND_URL and AUTH_ADMIN_PASSWORD, then run this script again.'
  exit 1
}

$frontendUrl = Get-DotEnvValue 'FRONTEND_URL'
if ($frontendUrl -ne 'https://mih-ams-attendance.pages.dev') {
  throw 'Set FRONTEND_URL in backend\.env to https://mih-ams-attendance.pages.dev.'
}
if (-not [string]::IsNullOrWhiteSpace((Get-DotEnvValue 'AMS_AUTH_VERIFY_URL'))) {
  throw 'Remove AMS_AUTH_VERIFY_URL from backend\.env. The Cloudflare Pages setup uses the office SQLite login session.'
}

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $nodeCommand -or -not $npmCommand) {
  throw 'Node.js 22.12.x is required. Install Node.js 22 LTS, reopen PowerShell, and retry.'
}
$nodeVersionText = (& node -p 'process.versions.node').Trim()
$nodeVersion = [version]$nodeVersionText
if ($nodeVersion.Major -ne 22 -or $nodeVersion -lt [version]'22.12.0') {
  throw "AMS requires Node.js >=22.12.0 and <23. Detected $nodeVersionText."
}

$cloudflaredCommand = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cloudflaredCommand) {
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) { throw 'cloudflared is missing. Install it with winget or the official Cloudflare installer, then retry.' }
  & winget install --id Cloudflare.cloudflared --exact --silent --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) { throw 'cloudflared installation failed.' }
  $cloudflaredCommand = Get-Command cloudflared -ErrorAction SilentlyContinue
  if (-not $cloudflaredCommand) { throw 'cloudflared was installed. Close and reopen PowerShell, then run this script again.' }
}

if (-not (Test-Path (Join-Path $BackendDir 'node_modules\sql.js'))) {
  Write-Host 'Installing backend dependencies from the lockfile...'
  Push-Location $BackendDir
  try {
    & $npmCommand.Source ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
  } finally {
    Pop-Location
  }
}

$localDataRoot = Join-Path $env:LOCALAPPDATA 'MIH Group\AMS'
New-Item -ItemType Directory -Force -Path $localDataRoot | Out-Null
$configuredDbPath = Get-DotEnvValue 'AMS_DB_PATH'
if ([string]::IsNullOrWhiteSpace($configuredDbPath)) {
  # Preserve a database already used by the checked-out AMS backend.
  $existingDefaultDb = Join-Path $BackendDir 'data\ams.db'
  if (Test-Path $existingDefaultDb -PathType Leaf) {
    $configuredDbPath = $existingDefaultDb
    Write-Host ('Using existing AMS database: ' + $configuredDbPath) -ForegroundColor Green
  } else {
    $configuredDbPath = Join-Path $localDataRoot 'ams.db'
    Write-Host 'No backend/data/ams.db was found. A new persistent database will be created at:' -ForegroundColor Yellow
    Write-Host $configuredDbPath -ForegroundColor Yellow
    $backupPath = Join-Path $BackendDir 'data\ams.db.bak'
    if (Test-Path $backupPath -PathType Leaf) {
      Write-Warning 'A backup file exists. Stop here and set AMS_DB_PATH in backend\.env to the verified backup database before starting.'
      throw 'A possible existing AMS backup was found; refusing to start with a new empty database.'
    }
  }
} elseif (-not [System.IO.Path]::IsPathRooted($configuredDbPath)) {
  $configuredDbPath = [System.IO.Path]::GetFullPath((Join-Path $BackendDir $configuredDbPath))
}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $configuredDbPath) | Out-Null

$adminPassword = Get-DotEnvValue 'AUTH_ADMIN_PASSWORD'
if ($adminPassword.Length -lt 8) {
  throw 'Set AUTH_ADMIN_PASSWORD (at least 8 characters) in backend\.env. Use the existing local admin password if the selected SQLite DB already has an admin account; otherwise this creates the first admin account.'
}

$env:AMS_DB_PATH = $configuredDbPath
$env:PORT = '5001'
$env:AMS_BIND_HOST = '127.0.0.1'
$env:AMS_AUTH_VERIFY_URL = ''
$env:DEVICE_TRANSPORT = 'direct'
$env:AMS_DEFAULT_DEVICE_IP = '192.168.1.201'
$env:AMS_DEFAULT_DEVICE_PORT = '4370'

$logDir = Join-Path $localDataRoot 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$backendOut = Join-Path $logDir 'backend.stdout.log'
$backendErr = Join-Path $logDir 'backend.stderr.log'
$tunnelOut = Join-Path $logDir 'cloudflared.stdout.log'
$tunnelErr = Join-Path $logDir 'cloudflared.stderr.log'
Remove-Item $backendOut, $backendErr, $tunnelOut, $tunnelErr -Force -ErrorAction SilentlyContinue

$backendProcess = $null
$tunnelProcess = $null
try {
  Write-Host 'Starting AMS office API and SQLite database...'
  $backendProcess = Start-Process -FilePath $npmCommand.Source -ArgumentList @('start') -WorkingDirectory $BackendDir -PassThru -NoNewWindow -RedirectStandardOutput $backendOut -RedirectStandardError $backendErr

  $backendReady = $false
  for ($i = 0; $i -lt 45; $i++) {
    if ($backendProcess.HasExited) { break }
    try {
      $health = Invoke-RestMethod -Uri 'http://127.0.0.1:5001/api/health' -TimeoutSec 2
      if ($health.status -eq 'ok') { $backendReady = $true; break }
    } catch {}
    Start-Sleep -Seconds 2
  }
  if (-not $backendReady) {
    $details = ''
    if (Test-Path $backendErr) { $details = (Get-Content $backendErr -Tail 30) -join [Environment]::NewLine }
    throw "AMS backend did not become healthy. Backend log: $backendErr`n$details"
  }

  Write-Host 'Starting the free Cloudflare Quick Tunnel...'
  $tunnelProcess = Start-Process -FilePath $cloudflaredCommand.Source -ArgumentList @('tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:5001') -WorkingDirectory $localDataRoot -PassThru -NoNewWindow -RedirectStandardOutput $tunnelOut -RedirectStandardError $tunnelErr

  $publicUrl = ''
  for ($i = 0; $i -lt 45; $i++) {
    if ($tunnelProcess.HasExited) { break }
    $logs = ''
    foreach ($log in @($tunnelOut, $tunnelErr)) {
      if (Test-Path $log) { $logs += (Get-Content $log -Raw -ErrorAction SilentlyContinue) }
    }
    $match = [regex]::Match($logs, 'https://[a-z0-9-]+\.trycloudflare\.com')
    if ($match.Success) { $publicUrl = $match.Value; break }
    Start-Sleep -Seconds 1
  }
  if (-not $publicUrl) {
    $details = ''
    if (Test-Path $tunnelErr) { $details = (Get-Content $tunnelErr -Tail 30) -join [Environment]::NewLine }
    throw "Cloudflare did not return a Quick Tunnel URL. Check $tunnelErr`n$details"
  }

  $remoteHealth = $null
  for ($i = 0; $i -lt 20; $i++) {
    try {
      $remoteHealth = Invoke-RestMethod -Uri ($publicUrl + '/api/health') -TimeoutSec 5
      if ($remoteHealth.status -eq 'ok') { break }
    } catch {}
    Start-Sleep -Seconds 2
  }
  if ($remoteHealth.status -ne 'ok') { throw 'Cloudflare URL was created, but tunnel health validation failed.' }

  Write-Host ''
  Write-Host 'OFFICE API IS REACHABLE' -ForegroundColor Green
  Write-Host ('Backend URL: ' + $publicUrl) -ForegroundColor Cyan
  Write-Host ''
  Write-Host 'Add this Cloudflare Pages Production environment variable:'
  Write-Host ('AMS_BACKEND_URL=' + $publicUrl) -ForegroundColor Yellow
  Write-Host 'Then redeploy mih-ams-attendance on Cloudflare Pages. Keep this PowerShell window open.'
  Write-Host 'Quick Tunnel URLs change after restart and are intended for testing. Use a Named Tunnel and a company domain on Cloudflare for a stable production hostname.'
  Write-Host ''

  while (-not $backendProcess.HasExited -and -not $tunnelProcess.HasExited) { Start-Sleep -Seconds 2 }
  if ($backendProcess.HasExited) { throw 'AMS backend stopped. Inspect backend.stderr.log.' }
  if ($tunnelProcess.HasExited) { throw 'Cloudflare Tunnel stopped. Inspect cloudflared.stderr.log.' }
} finally {
  if ($tunnelProcess -and -not $tunnelProcess.HasExited) { Stop-Process -Id $tunnelProcess.Id -Force -ErrorAction SilentlyContinue }
  if ($backendProcess -and -not $backendProcess.HasExited) { Stop-Process -Id $backendProcess.Id -Force -ErrorAction SilentlyContinue }
}
