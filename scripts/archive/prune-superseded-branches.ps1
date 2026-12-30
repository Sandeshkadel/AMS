param(
  [switch]$Apply
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

Set-Location (Split-Path -Parent $PSScriptRoot)

$origin = (git remote get-url origin).Trim()
if ($LASTEXITCODE -ne 0 -or $origin -notmatch '^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)(M-I-H-Group/Attendence-Management-System)(\.git)?$') {
  throw 'STOP: origin does not match the MIH Group AMS repository.'
}

$target = 'feature/ams-unified-platform'
$current = (git branch --show-current).Trim()
if ($LASTEXITCODE -ne 0 -or $current -ne $target) {
  throw "STOP: switch to a clean $target checkout before branch pruning."
}
$dirty = @(git status --porcelain)
if ($LASTEXITCODE -ne 0 -or $dirty.Count -gt 0) {
  throw 'STOP: local uncommitted changes detected. Nothing will be cleaned or reset.'
}

git fetch --no-tags origin
if ($LASTEXITCODE -ne 0) { throw 'STOP: git fetch failed.' }
$targetRef = "refs/remotes/origin/$target"
git show-ref --verify --quiet $targetRef
if ($LASTEXITCODE -ne 0) { throw "STOP: target remote branch $target missing." }

$candidates = @(
  'feature/desktop-portless-foundation',
  'ux/report-formatted-attendance',
  'feature/records-phase11-trust-ux',
  'feature/records-phase12-immutable-history',
  'feature/records-phase13-portable-foundation',
  'feature/records-phase14-transfer-ui',
  'feature/records-phase15-hardening',
  'feature/records-phase16-acceptance-gates',
  'feature/ams-ubuntu-desktop'
)

$verified = @()
foreach ($branch in $candidates) {
  $ref = "refs/remotes/origin/$branch"
  git show-ref --verify --quiet $ref
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Already absent: $branch" -ForegroundColor DarkGray
    continue
  }
  git merge-base --is-ancestor $ref $targetRef
  if ($LASTEXITCODE -ne 0) {
    throw "STOP: $branch is not fully contained in $target. No branches deleted."
  }
  $verified += $branch
}

Write-Host "Verified $($verified.Count) superseded branches:" -ForegroundColor Cyan
foreach ($branch in $verified) { Write-Host "  $branch" }
Write-Host 'Preserved: master, feature/ams-unified-platform, feature/desktop-v1-foundation.' -ForegroundColor Green
if (-not $Apply) {
  Write-Host 'DRY RUN — nothing deleted. Add -Apply only after inspecting the results.' -ForegroundColor Yellow
  exit 0
}
if ($verified.Count -eq 0) {
  Write-Host 'No branches to delete.'
  exit 0
}

$confirm = Read-Host 'Type DELETE SUPERSEDED AMS BRANCHES to confirm'
if ($confirm -cne 'DELETE SUPERSEDED AMS BRANCHES') {
  throw 'Confirmation did not match. No branches deleted.'
}

foreach ($branch in $verified) {
  git push origin --delete $branch
  if ($LASTEXITCODE -ne 0) {
    throw "Deletion failed at $branch; inspect the remote before retrying."
  }
  Write-Host "Deleted remote branch: $branch" -ForegroundColor Green
}
Write-Host 'Remote cleanup completed; local code and databases were not modified.' -ForegroundColor Green
