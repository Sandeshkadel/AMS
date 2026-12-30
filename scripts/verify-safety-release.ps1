# Read-only AMS release gate. NEVER starts the backend or communicates with K40.
param(
  [string]$NodeDirectory = 'E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64',
  [switch]$SkipDesktop
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$oldDb = [Environment]::GetEnvironmentVariable('AMS_DB_PATH', 'Process')
$oldNodeEnv = [Environment]::GetEnvironmentVariable('NODE_ENV', 'Process')
$oldPath = $env:Path
$tempDb = Join-Path ([IO.Path]::GetTempPath()) ("ams-safe-verification-{0}-{1}.db" -f $PID, [Guid]::NewGuid().ToString('N'))

function Assert-Exit([string]$Name) {
  if ($LASTEXITCODE -ne 0) { throw "$Name failed with exit code $LASTEXITCODE. The AMS release is NOT approved." }
}

$didPush = $false
try {
  if (Test-Path (Join-Path $NodeDirectory 'node.exe')) {
    $env:Path = "$NodeDirectory;$env:Path"
  }
  $version = (& node --version).TrimStart('v')
  Assert-Exit 'Node version check'
  if (-not $version.StartsWith('22.') -or [Version]$version -lt [Version]'22.12.0') {
    throw "Use Node 22 (found v$version). No tests have been run."
  }
  # The caller's shell may report Node 24 while this gate correctly selects
  # the explicitly configured portable Node 22 runtime. Make that visible.
  Write-Host ("Safety gate Node runtime: v{0} ({1})" -f $version, (Get-Command node).Source) -ForegroundColor Cyan

  # These checks only inspect executable production source. No K40 connection.
  $danger = '\.zk\.(deleteUser|clearAttendanceLog|setUser|restart)\s*\('
  $files = @(
    'backend/src/services/device/bridgeRuntime.js',
    'backend/src/services/device/connectors/zktecoAdapter.js',
    'backend/src/services/device/connectors/bridgeZktecoAdapter.js',
    'backend/src/services/device/deviceUserService.js',
    'backend/src/services/device/deviceMapping.js'
  )
  foreach ($file in $files) {
    $src = Get-Content (Join-Path $repo $file) -Raw
    if ($src -match $danger) {
      throw "BLOCKED: a destructive or write-capable K40 SDK call remains in $file."
    }
  }
  # Roster Add/Edit is allowed ONLY in a dedicated helper requiring per-request confirmation.
  # Destructive operations must be absent everywhere, including that helper.
  foreach ($sourceFile in (Get-ChildItem (Join-Path $repo 'backend/src') -Recurse -File -Filter '*.js')) {
    $code = Get-Content $sourceFile.FullName -Raw
    if ($code -match '\.(deleteUser|clearAttendanceLog|restart)\s*\(') {
      throw "BLOCKED: destructive K40 command found in $($sourceFile.FullName)."
    }
    if ($code -match '\.setUser\s*\(' -and $sourceFile.FullName -ne (Join-Path $repo 'backend/src/services/device/deviceRosterWrite.js')) {
      throw "BLOCKED: K40 setUser outside reviewed deviceRosterWrite helper: $($sourceFile.FullName)."
    }
  }
  $rosterHelper = Get-Content (Join-Path $repo 'backend/src/services/device/deviceRosterWrite.js') -Raw
  if ($rosterHelper -notmatch 'confirm_device_write' -or $rosterHelper -match 'AMS_ENABLE_K40_USER_WRITES') {
    throw 'BLOCKED: K40 writes must require per-request confirmation, without hidden environment gating.'
  }


  # Block direct deletion of AMS employee rows anywhere in executable backend
  # source. SQL rollback is allowed; compensating hard-deletes are not.
  $backendSources = Get-ChildItem (Join-Path $repo 'backend/src') -Recurse -File -Filter '*.js'
  foreach ($sourceFile in $backendSources) {
    $code = Get-Content $sourceFile.FullName -Raw
    if ($code -match '(?i)\bDELETE\s+FROM\s+employees\b') {
      throw "BLOCKED: employee hard-delete SQL found in $($sourceFile.FullName)."
    }
  }

  # Never let a test runner use Desktop/Cloudflare SQLite data.
  $env:NODE_ENV = 'test'
  $env:AMS_DB_PATH = $tempDb
  Push-Location $repo
  $didPush = $true

  Write-Host '[1/5] Backend tests (isolated temp SQLite)' -ForegroundColor Cyan
  & npm --prefix backend test
  Assert-Exit 'Backend tests'
  Write-Host '[2/5] Frontend regression tests' -ForegroundColor Cyan
  & npm --prefix frontend run test:records
  Assert-Exit 'Frontend tests'
  Write-Host '[3/5] Frontend lint' -ForegroundColor Cyan
  & npm --prefix frontend run lint
  Assert-Exit 'Frontend lint'
  Write-Host '[4/5] Frontend production build' -ForegroundColor Cyan
  & npm --prefix frontend run build
  Assert-Exit 'Frontend build'
  if (-not $SkipDesktop) {
    Write-Host '[5/5] Desktop static checks' -ForegroundColor Cyan
    & npm --prefix desktop run check
    Assert-Exit 'Desktop checks'
  }
  Write-Host 'SAFETY RELEASE SOURCE TEST GATE PASSED. No K40 command was sent.' -ForegroundColor Green
  Write-Host 'Physical user roster, Excel desktop, Cloudflare, and application acceptance remain separate checks.'
}
finally {
  if ($didPush) { Pop-Location }
  $env:Path = $oldPath
  [Environment]::SetEnvironmentVariable('AMS_DB_PATH', $oldDb, 'Process')
  [Environment]::SetEnvironmentVariable('NODE_ENV', $oldNodeEnv, 'Process')
  if (Test-Path $tempDb) { Remove-Item $tempDb -Force }
}
