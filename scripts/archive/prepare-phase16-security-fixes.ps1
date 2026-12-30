# AMS Phase 16 targeted security fixes. Intentionally DOES NOT commit, merge,
# reset, delete DBs, change installed Desktop state, or build an installer.
# Regenerate lockfiles using the npm registry on the operator's supported Node22.
# All writes remain confined to this isolated acceptance worktree.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd('\')
$original = [IO.Path]::GetFullPath('E:\AMS').TrimEnd('\')
if ([string]::Equals($repo, $original, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Refusing security updates in the ORIGINAL E:\AMS worktree.'
}

$branch = (& git -C $repo branch --show-current).Trim()
if ($LASTEXITCODE -ne 0 -or $branch -ne 'feature/records-phase16-acceptance-gates') {
    throw 'Use only isolated feature/records-phase16-acceptance-gates; original checkout is off limits.'
}
$status = @(& git -C $repo status --porcelain)
if ($LASTEXITCODE -ne 0 -or ($status | Where-Object { $_ })) {
    throw 'The isolated worktree must be clean before regenerating npm lockfiles. Do not reset/stash/clean automatically.'
}
$version = (& node -p 'process.versions.node').Trim()
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^22\.') {
    throw "Use supported Node 22 (found $version). Activate portable Node22 in this terminal."
}
if (-not (Test-Path (Join-Path $repo '.local\node-toolchain') -PathType Container)) {
    Write-Host 'Portable Node toolchain not found in .local; system Node22 is still permitted.'
}

# Fixed, project-maintainer-selected targets. No npm audit fix --force, overrides,
# auto-major upgrades, runtime secrets or data migrations.
function NpmStep([string]$label, [string[]]$arguments) {
    Write-Host "`n=== $label ===" -ForegroundColor Cyan
    & npm.cmd @arguments
    if ($LASTEXITCODE -ne 0) { throw "$label failed; inspect the isolated worktree and preserve the error output." }
}

Push-Location $repo
try {
    NpmStep 'Backend: supported patch/minor releases of Express and Socket.IO' @(
      'install', '--prefix', 'backend',
      '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund',
      '--save-exact', 'express@4.22.3', 'socket.io@4.8.4'
    )
    NpmStep 'Backend: transitive security fixes within dependency ranges' @(
      'update', '--prefix', 'backend',
      '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund',
      'proxy-addr', 'engine.io', 'brace-expansion', 'body-parser', 'qs'
    )
    NpmStep 'Frontend: patched Axios' @(
      'install', '--prefix', 'frontend',
      '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund',
      '--save-exact', 'axios@1.20.0'
    )
    NpmStep 'Frontend: patched source-map-js in development dependency chain' @(
      'update', '--prefix', 'frontend',
      '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund',
      'source-map-js'
    )
    NpmStep 'Root: compatible shell-quote dev-only security fix' @(
      'update', '--package-lock-only', '--ignore-scripts', '--no-audit',
      '--no-fund', 'shell-quote'
    )

    Write-Host "`n=== LOCKFILE DIFF ===" -ForegroundColor Cyan
    & git diff --check
    if ($LASTEXITCODE -ne 0) { throw 'Generated lockfiles contain whitespace errors.' }
    & git diff --stat
    if ($LASTEXITCODE -ne 0) { throw 'Unable to inspect generated changes.' }

    # Existing runtime dependencies now have to agree with the new lockfiles.
    NpmStep 'Install updated backend lockfile reproducibly' @('ci', '--prefix', 'backend')
    NpmStep 'Install updated frontend lockfile reproducibly' @('ci', '--prefix', 'frontend')
    NpmStep 'Install updated root lockfile reproducibly' @('ci')

    # Ensure all backend tests and desktop integration checks use a new temp
    # database rather than the real office/installed AMS databases.
    $env:AMS_DB_PATH = Join-Path $env:TEMP ('ams-security-' + [Guid]::NewGuid().ToString('N') + '.db')
    NpmStep 'Complete supported-Node22 AMS regression' @('run', 'verify:all')

    Write-Host "`n=== RE-AUDIT ALL WORKSPACES ===" -ForegroundColor Cyan
    & node scripts/audit-ams-dependencies.mjs
    if ($LASTEXITCODE -ne 0) { throw 'npm audit collector failed; do not claim vulnerability clearance.' }

    $auditDir = Join-Path $repo '.local\security-audit'
    $audit = Get-ChildItem $auditDir -Filter 'ams-audit-*.json' -File |
      Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if (-not $audit) { throw 'Missing post-remediation audit JSON.' }
    $report = Get-Content -LiteralPath $audit.FullName -Raw | ConvertFrom-Json
    $remaining = @($report.results | Where-Object {
        $_.mode -eq 'production' -and $_.counts -and
        ($_.counts.high -gt 0 -or $_.counts.critical -gt 0)
    })
    foreach ($item in @($report.results | Where-Object { $_.mode -eq 'production' })) {
        $counts = $item.counts
        Write-Host ("{0}: critical={1} high={2} moderate={3}" -f
          $item.workspace, $counts.critical, $counts.high, $counts.moderate)
    }
    Write-Host "Sanitized audit report: $($audit.FullName)" -ForegroundColor Cyan
    if ($remaining.Count) {
        throw 'CRITICAL/HIGH production advisories remain. Preserve report and generated changes; do not commit or deploy without review.'
    }
    Write-Host "`nAMS targeted critical/high lockfile verification PASSED." -ForegroundColor Green
    Write-Host 'MODERATE ExcelJS/UUID and tooling advisories still require separate explicit review.'
    Write-Host 'Changes are LOCAL and UNCOMMITTED. Share git diff --stat and the new sanitized audit report for approval.'
} finally {
    Pop-Location
}
