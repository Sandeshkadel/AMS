# Dedicated Web/Windows browser click acceptance only. NEVER uses existing AMS DB or physical K40.
param(
  [int]$Port = 15991,
  [string]$NodeDirectory = 'E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64'
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$node = Join-Path $NodeDirectory 'node.exe'
if (-not (Test-Path $node)) { throw "Node 22 missing: $node" }
if (-not (Test-Path (Join-Path $repo 'frontend\dist\index.html'))) {
  throw 'Frontend dist is missing. Run npm --prefix frontend run build first.'
}
if ($Port -lt 1025 -or $Port -gt 65535) { throw 'Invalid port.' }

# Make and exclusively own a NEW folder under Windows temp.
$tempRoot = [IO.Path]::GetTempPath().TrimEnd('\')
$root = Join-Path $tempRoot ('ams-acceptance-isolated-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($root) | Out-Null
$vars = @(
  'AMS_ACCEPTANCE_ISOLATED', 'AMS_ACCEPTANCE_ROOT', 'AMS_DB_PATH',
  'NODE_ENV', 'DEVICE_TRANSPORT', 'SERVE_FRONTEND', 'FRONTEND_DIST_PATH',
  'TRUST_PROXY', 'FRONTEND_URL', 'PORT', 'AUTH_ADMIN_USERNAME', 'AUTH_ADMIN_PASSWORD'
)
$previous = @{}
foreach ($name in $vars) {
  $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
  $randomBytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($randomBytes)
  $password = [Convert]::ToBase64String($randomBytes)

  $set = @{
    AMS_ACCEPTANCE_ISOLATED = 'true'
    AMS_ACCEPTANCE_ROOT = $root
    AMS_DB_PATH = (Join-Path $root 'ams.db')
    NODE_ENV = 'test'
    DEVICE_TRANSPORT = 'mock'
    SERVE_FRONTEND = 'true'
    FRONTEND_DIST_PATH = (Join-Path $repo 'frontend\dist')
    TRUST_PROXY = ''
    FRONTEND_URL = "http://127.0.0.1:$Port"
    PORT = "$Port"
    AUTH_ADMIN_USERNAME = 'acceptance-admin'
    AUTH_ADMIN_PASSWORD = $password
  }
  foreach ($name in $vars) {
    [Environment]::SetEnvironmentVariable($name, $set[$name], 'Process')
  }

  Write-Host 'ISOLATED AMS RUNTIME — SIMULATED K40 ONLY' -ForegroundColor Yellow
  Write-Host "Open: http://127.0.0.1:$Port"
  Write-Host 'Login: acceptance-admin'
  Write-Host "Temporary password: $password"
  Write-Host "Temporary SQLite: $root"
  Write-Host 'WARNING: This is NOT your real AMS data; physical K40 cannot be contacted by this server.'
  Write-Host 'Press Ctrl+C to stop. This temporary database is removed on normal script exit.'
  & $node (Join-Path $repo 'backend\src\server.js')
  if ($LASTEXITCODE -ne 0) { throw "Isolated AMS backend failed (exit code $LASTEXITCODE)." }
} finally {
  foreach ($name in $vars) {
    [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
  }
  # Only remove the new uniquely named folder owned by this script.
  if ((Split-Path $root -Parent) -eq $tempRoot -and (Split-Path $root -Leaf) -like 'ams-acceptance-isolated-*') {
    if (Test-Path $root) { Remove-Item -LiteralPath $root -Force -Recurse }
  }
}
