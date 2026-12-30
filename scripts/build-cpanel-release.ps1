param(
  [switch]$SkipVerify,
  [switch]$BuildBridgeInstaller
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

function Invoke-Step {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][scriptblock]$Action
  )

  Write-Host ""
  Write-Host "==> $Label" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) {
    throw "$Label failed with exit code $LASTEXITCODE."
  }
}

$nodeVersion = (node --version).Trim()
Write-Host "Node runtime: $nodeVersion"

if ($nodeVersion -notmatch '^v22\.') {
  Write-Warning "Release builder is running on $nodeVersion. Production cPanel must use Node >=22.12.0 and <23."
}

$branch = ((git branch --show-current) | Out-String).Trim()
if (-not $branch) { $branch = '(detached HEAD)' }
$commit = (git rev-parse --short HEAD).Trim()
Write-Host "Git branch: $branch"
Write-Host "Git commit: $commit"

function Ensure-ProjectDependencies {
  param(
    [Parameter(Mandatory = $true)][string]$ProjectName,
    [Parameter(Mandatory = $true)][string]$ProjectPath
  )

  $nodeModules = Join-Path $ProjectPath 'node_modules'
  if (Test-Path $nodeModules) {
    return
  }

  $lockFile = Join-Path $ProjectPath 'package-lock.json'
  if (Test-Path $lockFile) {
    Invoke-Step "Installing $ProjectName dependencies" {
      npm --prefix $ProjectPath ci
    }
  } else {
    Invoke-Step "Installing $ProjectName dependencies" {
      npm --prefix $ProjectPath install
    }
  }
}

Ensure-ProjectDependencies -ProjectName 'backend' -ProjectPath (Join-Path $repoRoot 'backend')
Ensure-ProjectDependencies -ProjectName 'frontend' -ProjectPath (Join-Path $repoRoot 'frontend')

if ($BuildBridgeInstaller) {
  Ensure-ProjectDependencies -ProjectName 'AMS Bridge' -ProjectPath (Join-Path $repoRoot 'bridge-desktop')
}

if (-not $SkipVerify) {
  Invoke-Step "Running AMS verification" {
    npm run verify
  }
} else {
  Invoke-Step "Building production frontend" {
    npm --prefix frontend run build
  }
}

if ($BuildBridgeInstaller) {
  Invoke-Step "Checking AMS Bridge desktop app" {
    npm --prefix bridge-desktop run check
  }

  Invoke-Step "Building AMS Bridge Windows installer" {
    npm --prefix bridge-desktop run dist:win
  }
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$releaseBase = Join-Path $env:USERPROFILE 'Documents\AMS-Releases'
$releaseDir = Join-Path $releaseBase "AMS-cpanel-$stamp"
$zipPath = "$releaseDir.zip"

New-Item -ItemType Directory -Path $releaseBase -Force | Out-Null
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null

$backendOut = Join-Path $releaseDir 'backend'
$frontendOut = Join-Path $releaseDir 'frontend'
New-Item -ItemType Directory -Path $backendOut -Force | Out-Null
New-Item -ItemType Directory -Path $frontendOut -Force | Out-Null

Write-Host ""
Write-Host "==> Copying backend production files" -ForegroundColor Cyan

Copy-Item (Join-Path $repoRoot 'backend\src') $backendOut -Recurse -Force
Copy-Item (Join-Path $repoRoot 'backend\app.js') $backendOut -Force
Copy-Item (Join-Path $repoRoot 'backend\package.json') $backendOut -Force
Copy-Item (Join-Path $repoRoot 'backend\package-lock.json') $backendOut -Force
Copy-Item (Join-Path $repoRoot 'backend\.env.production.example') $backendOut -Force

Write-Host "==> Copying built frontend" -ForegroundColor Cyan
Copy-Item (Join-Path $repoRoot 'frontend\dist') (Join-Path $frontendOut 'dist') -Recurse -Force

$bridgeInstaller = Get-ChildItem (Join-Path $repoRoot 'bridge-desktop\release') -Filter 'AMS-Bridge-Setup-*.exe' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1

if ($bridgeInstaller) {
  $downloadsDir = Join-Path $frontendOut 'dist\downloads'
  New-Item -ItemType Directory -Path $downloadsDir -Force | Out-Null
  Copy-Item $bridgeInstaller.FullName (Join-Path $downloadsDir 'AMS-Bridge-Setup.exe') -Force
  Copy-Item $bridgeInstaller.FullName (Join-Path $downloadsDir $bridgeInstaller.Name) -Force
  Write-Host "Included Bridge installer: $($bridgeInstaller.Name)" -ForegroundColor Green
} else {
  Write-Host "No Bridge installer found. Website deployment will work; Bridge download can be added after the installer is built." -ForegroundColor Yellow
}

$deployReadme = @"
AMS CPANEL RELEASE
==================

Built from:
  Branch: $branch
  Commit: $commit
  Created: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')

UPLOAD
------
1. Upload this ZIP to cPanel.
2. Extract it to a folder such as:
     /home/CPANEL_USER/ams

NODE APPLICATION
----------------
Application root:
  /home/CPANEL_USER/ams/backend

Startup file:
  app.js

Required production Node:
  >=22.12.0 <23

Install dependencies:
  cd /home/CPANEL_USER/ams/backend
  npm ci --omit=dev

PERSISTENT DATABASE
-------------------
Create a database directory OUTSIDE the application folder:

  mkdir -p /home/CPANEL_USER/ams-data

Configure:

  AMS_DB_PATH=/home/CPANEL_USER/ams-data/ams.db

Do not store the live production database inside the uploaded application directory.

ENVIRONMENT
-----------
Configure these in the cPanel Node application environment:

  NODE_ENV=production
  FRONTEND_URL=https://YOUR-AMS-DOMAIN
  SERVE_FRONTEND=true
  AMS_DB_PATH=/home/CPANEL_USER/ams-data/ams.db
  AUTH_SESSION_HOURS=12
  TRUST_PROXY=1

For hosted biometric-device access:

  DEVICE_TRANSPORT=bridge
  BRIDGE_PATH=/device-bridge
  BRIDGE_TOKEN=YOUR_LONG_RANDOM_SECRET

If the database does not yet contain an auth user, temporarily add:

  AUTH_ADMIN_USERNAME=admin
  AUTH_ADMIN_PASSWORD=YOUR_PASSWORD

The normal user password minimum is 8 characters.
After the first successful bootstrap, remove AUTH_ADMIN_PASSWORD.

BRIDGE APP
----------
If this release contains:

  frontend/dist/downloads/AMS-Bridge-Setup.exe

it can be served by the AMS site at:

  https://YOUR-AMS-DOMAIN/downloads/AMS-Bridge-Setup.exe

The installer never contains the Bridge token.

IMPORTANT
---------
- Use HTTPS in production.
- Do not expose ZKTeco port 4370 publicly.
- Run only one backend writer against the sql.js AMS database.
- Keep a database backup before replacing production data.
- WebSocket support is required for Socket.IO and AMS Bridge.
"@

Set-Content -Path (Join-Path $releaseDir 'DEPLOY-README.txt') -Value $deployReadme -Encoding UTF8

$bridgeInstallerName = $null
if ($bridgeInstaller) {
  $bridgeInstallerName = $bridgeInstaller.Name
}

$manifest = [ordered]@{
  product = 'MIH Group Attendance Management System'
  branch = $branch
  commit = $commit
  created_at = (Get-Date).ToString('o')
  node_used_to_build = $nodeVersion
  bridge_installer_included = [bool]$bridgeInstaller
  bridge_installer_name = $bridgeInstallerName
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $releaseDir 'release-manifest.json') -Encoding UTF8

$forbidden = Get-ChildItem $releaseDir -Recurse -Force | Where-Object {
  $_.Name -eq '.env' -or
  $_.Extension -eq '.db' -or
  $_.Name -eq 'node_modules' -or
  $_.Name -eq '.git'
}

if ($forbidden) {
  $forbidden | Select-Object FullName
  throw 'Release aborted: runtime/secrets were found in the release folder.'
}

Write-Host ""
Write-Host "==> Creating release ZIP" -ForegroundColor Cyan
if (Test-Path $zipPath) {
  Remove-Item $zipPath -Force
}

Compress-Archive -Path (Join-Path $releaseDir '*') -DestinationPath $zipPath -CompressionLevel Optimal

$hash = Get-FileHash $zipPath -Algorithm SHA256
$file = Get-Item $zipPath

Write-Host ""
Write-Host "==========================================" -ForegroundColor Green
Write-Host "AMS CPANEL RELEASE READY" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
Write-Host "ZIP:    $($file.FullName)"
Write-Host "Size:   $($file.Length) bytes"
Write-Host "SHA256: $($hash.Hash)"
Write-Host ""
Write-Host "Your local AMS database was not copied or modified." -ForegroundColor Green
