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

$relayRoot = Join-Path $repoRoot 'relay'
if (-not (Test-Path (Join-Path $relayRoot 'node_modules'))) {
  Invoke-Step "Installing relay dependencies" { npm --prefix relay install }
}

if (-not $SkipVerify) {
  Invoke-Step "Checking signed device relay" { npm run relay:check }
}

$nodeVersion = (node --version).Trim()
$branch = (git branch --show-current).Trim()
$commit = (git rev-parse --short HEAD).Trim()
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$releaseBase = Join-Path $env:USERPROFILE 'Documents\AMS-Releases'
$releaseDir = Join-Path $releaseBase "AMS-relay-$stamp"
$zipPath = "$releaseDir.zip"

New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $releaseDir 'relay') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $releaseDir 'shared') -Force | Out-Null

Copy-Item (Join-Path $repoRoot 'relay\src') (Join-Path $releaseDir 'relay') -Recurse -Force
Copy-Item (Join-Path $repoRoot 'relay\package.json') (Join-Path $releaseDir 'relay') -Force
if (Test-Path (Join-Path $repoRoot 'relay\package-lock.json')) {
  Copy-Item (Join-Path $repoRoot 'relay\package-lock.json') (Join-Path $releaseDir 'relay') -Force
}
Copy-Item (Join-Path $repoRoot 'relay\README.md') (Join-Path $releaseDir 'relay') -Force
Copy-Item (Join-Path $repoRoot 'shared\gatewayProtocol.js') (Join-Path $releaseDir 'shared') -Force

$deployReadme = @"
AMS DEVICE RELAY RELEASE
========================

Built from:
  Branch: $branch
  Commit: $commit
  Created: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')

Runtime:
  Node >=22.12.0 and <23

Install:
  cd relay
  npm install --omit=dev

Run behind TLS/WSS:
  HOST=127.0.0.1
  PORT=8787
  AMS_RELAY_STORE=/PERSISTENT/PATH/relay-store.json
  node src/server.js

Expose the service through a TLS reverse proxy as wss://...
Configure hosting health checks against HTTPS GET /health.

Persistent relay data contains only public installation identities and pairing authorizations.
It does not contain AMS attendance databases, employee data, user passwords or private keys.

If an existing relay store is unreadable or invalid, startup fails closed. Preserve
the file for diagnosis and restore a known-good backup instead of deleting it.

Never expose K40 port 4370 publicly.
"@
Set-Content -Path (Join-Path $releaseDir 'DEPLOY-README.txt') -Value $deployReadme -Encoding UTF8

$manifest = [ordered]@{
  product = 'MIH Group AMS Device Relay'
  branch = $branch
  commit = $commit
  created_at = (Get-Date).ToString('o')
  node_used_to_build = $nodeVersion
  attendance_database_embedded = $false
  private_key_embedded = $false
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $releaseDir 'release-manifest.json') -Encoding UTF8

$forbidden = Get-ChildItem $releaseDir -Recurse -Force | Where-Object {
  $_.Name -eq '.env' -or
  $_.Extension -eq '.db' -or
  $_.Name -eq 'node_modules' -or
  $_.Name -eq '.git' -or
  $_.Name -eq 'relay-store.json'
}
if ($forbidden) {
  $forbidden | Select-Object FullName
  throw 'Relay release aborted: runtime data or secrets were found in the release folder.'
}

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path (Join-Path $releaseDir '*') -DestinationPath $zipPath -CompressionLevel Optimal

$hash = Get-FileHash $zipPath -Algorithm SHA256
$file = Get-Item $zipPath
Write-Host ""
Write-Host "==========================================" -ForegroundColor Green
Write-Host "AMS RELAY RELEASE READY" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
Write-Host "ZIP:    $($file.FullName)"
Write-Host "Size:   $($file.Length) bytes"
Write-Host "SHA256: $($hash.Hash)"
