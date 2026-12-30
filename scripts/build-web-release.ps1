param(
  [switch]$SkipVerify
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
  if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE." }
}

function Ensure-Dependencies {
  param([string]$Name, [string]$Path)
  if (Test-Path (Join-Path $Path 'node_modules')) { return }
  if (Test-Path (Join-Path $Path 'package-lock.json')) {
    Invoke-Step "Installing $Name dependencies" { npm --prefix $Path ci }
  } else {
    Invoke-Step "Installing $Name dependencies" { npm --prefix $Path install }
  }
}

$nodeVersion = (node --version).Trim()
$branch = (git branch --show-current).Trim()
$commit = (git rev-parse --short HEAD).Trim()
Write-Host "Node runtime: $nodeVersion"
Write-Host "Git branch: $branch"
Write-Host "Git commit: $commit"
if ($nodeVersion -notmatch '^v22\.') {
  Write-Warning "Web release baseline is Node >=22.12.0 and <23."
}

Ensure-Dependencies -Name 'backend' -Path (Join-Path $repoRoot 'backend')
Ensure-Dependencies -Name 'frontend' -Path (Join-Path $repoRoot 'frontend')

if (-not $SkipVerify) {
  Invoke-Step "Running AMS verification" { npm run verify }
} else {
  Invoke-Step "Building production frontend" { npm run build }
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$releaseBase = Join-Path $env:USERPROFILE 'Documents\AMS-Releases'
$releaseDir = Join-Path $releaseBase "AMS-web-$stamp"
$zipPath = "$releaseDir.zip"

New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
$backendOut = Join-Path $releaseDir 'backend'
$frontendOut = Join-Path $releaseDir 'frontend'
New-Item -ItemType Directory -Path $backendOut -Force | Out-Null
New-Item -ItemType Directory -Path $frontendOut -Force | Out-Null

Copy-Item (Join-Path $repoRoot 'backend\src') $backendOut -Recurse -Force
Copy-Item (Join-Path $repoRoot 'backend\package.json') $backendOut -Force
if (Test-Path (Join-Path $repoRoot 'backend\package-lock.json')) {
  Copy-Item (Join-Path $repoRoot 'backend\package-lock.json') $backendOut -Force
}
if (Test-Path (Join-Path $repoRoot 'backend\app.js')) {
  Copy-Item (Join-Path $repoRoot 'backend\app.js') $backendOut -Force
}
Copy-Item (Join-Path $repoRoot 'backend\.env.production.example') $backendOut -Force
Copy-Item (Join-Path $repoRoot 'frontend\dist') (Join-Path $frontendOut 'dist') -Recurse -Force

$deployReadme = @"
AMS PROVIDER-INDEPENDENT WEB RELEASE
====================================

Built from:
  Branch: $branch
  Commit: $commit
  Created: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')

Runtime:
  Node >=22.12.0 and <23

Install backend dependencies:
  cd backend
  npm ci --omit=dev

Start:
  npm start

Required environment:
  NODE_ENV=production
  FRONTEND_URL=https://YOUR-AMS-DOMAIN
  SERVE_FRONTEND=true
  FRONTEND_DIST_PATH=../frontend/dist
  AMS_DB_PATH=/PERSISTENT/DATA/ams.db
  AUTH_SESSION_HOURS=12

Recommended behind a reverse proxy:
  TRUST_PROXY=1

Device access:
  - Use DEVICE_TRANSPORT=direct only when the web server itself can safely reach the K40 LAN.
  - Otherwise use the standalone AMS Bridge path.
  - Never expose biometric port 4370 publicly.

Database:
  - Keep AMS_DB_PATH outside the application release directory.
  - Use one AMS backend writer for the sql.js database.
  - Back up the database before migrations/replacements.

Networking:
  - HTTPS is required for production.
  - WebSocket support is required for Socket.IO and Bridge mode.

The new Desktop Remote Gateway relay is deployed separately from this web application.
"@
Set-Content -Path (Join-Path $releaseDir 'DEPLOY-README.txt') -Value $deployReadme -Encoding UTF8

$manifest = [ordered]@{
  product = 'MIH Group Attendance Management System Web'
  branch = $branch
  commit = $commit
  created_at = (Get-Date).ToString('o')
  node_used_to_build = $nodeVersion
  database_embedded = $false
  env_embedded = $false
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
  throw 'Web release aborted: runtime data or secrets were found in the release folder.'
}

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path (Join-Path $releaseDir '*') -DestinationPath $zipPath -CompressionLevel Optimal

$hash = Get-FileHash $zipPath -Algorithm SHA256
$file = Get-Item $zipPath
Write-Host ""
Write-Host "==========================================" -ForegroundColor Green
Write-Host "AMS WEB RELEASE READY" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
Write-Host "ZIP:    $($file.FullName)"
Write-Host "Size:   $($file.Length) bytes"
Write-Host "SHA256: $($hash.Hash)"
Write-Host "No AMS database or .env file was packaged." -ForegroundColor Green
