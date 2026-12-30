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
  if ($LASTEXITCODE -ne 0) {
    throw "$Label failed with exit code $LASTEXITCODE."
  }
}

function Get-Sha256Hex {
  param(
    [Parameter(Mandatory = $true)][string]$Path
  )

  $stream = [System.IO.File]::OpenRead($Path)
  try {
    $algorithm = [System.Security.Cryptography.SHA256]::Create()
    try {
      return [System.BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '')
    } finally {
      $algorithm.Dispose()
    }
  } finally {
    $stream.Dispose()
  }
}

function Ensure-ProjectDependencies {
  param(
    [Parameter(Mandatory = $true)][string]$ProjectName,
    [Parameter(Mandatory = $true)][string]$ProjectPath,
    [switch]$ForceRefresh
  )

  $nodeModules = Join-Path $ProjectPath 'node_modules'
  if ((Test-Path $nodeModules) -and -not $ForceRefresh) {
    return
  }

  $lockFile = Join-Path $ProjectPath 'package-lock.json'
  Push-Location $ProjectPath
  try {
    if (Test-Path $lockFile) {
      $verb = if ($ForceRefresh) { 'Refreshing' } else { 'Installing' }
      Invoke-Step "$verb $ProjectName dependencies from lockfile" {
        npm.cmd ci
      }
    } else {
      Invoke-Step "Installing $ProjectName dependencies" {
        npm.cmd install
      }
    }
  } finally {
    Pop-Location
  }
}

function Assert-NoLocalDesktopDependencies {
  param(
    [Parameter(Mandatory = $true)][string]$ProjectPath
  )

  $package = Get-Content (Join-Path $ProjectPath 'package.json') -Raw | ConvertFrom-Json
  foreach ($dependency in $package.dependencies.PSObject.Properties) {
    if ([string]$dependency.Value -match '^(file:|link:)') {
      throw "Desktop packaging refuses local dependency '$($dependency.Name)' ($($dependency.Value)); it can embed files outside the application boundary."
    }
  }
}

$nodeVersion = (node --version).Trim()
Write-Host "Node runtime: $nodeVersion"
$nodeVersionMatch = [regex]::Match($nodeVersion, '^v22\.(\d+)\.')
if (-not $nodeVersionMatch.Success -or [int]$nodeVersionMatch.Groups[1].Value -lt 12) {
  throw "Desktop release requires Node >=22.12.0 and <23; found $nodeVersion. Switch to a supported Node 22 runtime before packaging."
}

$branch = (git branch --show-current).Trim()
$commit = (git rev-parse --short HEAD).Trim()
$desktopPackage = Get-Content (Join-Path $repoRoot 'desktop\package.json') -Raw | ConvertFrom-Json
$desktopVersion = [string]$desktopPackage.version
Write-Host "Git branch: $branch"
Write-Host "Git commit: $commit"
Write-Host "Desktop version: $desktopVersion"

Ensure-ProjectDependencies -ProjectName 'backend' -ProjectPath (Join-Path $repoRoot 'backend')
Ensure-ProjectDependencies -ProjectName 'frontend' -ProjectPath (Join-Path $repoRoot 'frontend')
Ensure-ProjectDependencies -ProjectName 'AMS Desktop' -ProjectPath (Join-Path $repoRoot 'desktop') -ForceRefresh
Assert-NoLocalDesktopDependencies -ProjectPath (Join-Path $repoRoot 'desktop')

if (-not $SkipVerify) {
  Invoke-Step "Running shared + Desktop verification" {
    npm run verify:desktop
  }
} else {
  Invoke-Step "Building production frontend" {
    npm run build
  }
  Invoke-Step "Checking Desktop runtime" {
    npm run desktop:check
  }
}

Invoke-Step "Building AMS Desktop Windows installer" {
  npm --prefix desktop run dist:win
}

$installer = Get-ChildItem (Join-Path $repoRoot 'desktop\release') -Filter 'AMS-Desktop-Setup-*.exe' -File -ErrorAction Stop | Sort-Object LastWriteTime -Descending | Select-Object -First 1

if (-not $installer) {
  throw 'Desktop release completed without producing an AMS-Desktop-Setup-*.exe installer.'
}

$releaseBase = Join-Path $env:USERPROFILE 'Documents\AMS-Releases'
New-Item -ItemType Directory -Path $releaseBase -Force | Out-Null

$destination = Join-Path $releaseBase $installer.Name
Copy-Item $installer.FullName $destination -Force

$hash = Get-Sha256Hex -Path $destination
$file = Get-Item $destination
$manifestPath = "$destination.manifest.json"
$manifest = [ordered]@{
  product = 'MIH Group Attendance Management System Desktop'
  version = $desktopVersion
  branch = $branch
  commit = $commit
  created_at = (Get-Date).ToString('o')
  node_used_to_build = $nodeVersion
  installer = $file.Name
  size_bytes = $file.Length
  sha256 = $hash
  database_embedded = $false
  database_location = '%APPDATA%\MIH Group\AMS\data\ams.db'
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content $manifestPath -Encoding UTF8

Write-Host ""
Write-Host "==========================================" -ForegroundColor Green
Write-Host "AMS DESKTOP RELEASE READY" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
Write-Host "Installer: $($file.FullName)"
Write-Host "Size:      $($file.Length) bytes"
Write-Host "SHA256:    $hash"
Write-Host "Manifest:  $manifestPath"
Write-Host ""
Write-Host "No AMS database or .env file was embedded in the installer." -ForegroundColor Green
Write-Host "Installed data lives under %APPDATA%\MIH Group\AMS and is preserved across upgrades." -ForegroundColor Green
