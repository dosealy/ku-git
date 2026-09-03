#!/usr/bin/env pwsh
# build/publish.ps1 — one-shot release publisher for fast-git.
#
# Usage:
#   pwsh build/publish.ps1 -Version 0.1.0 [-Notes "fix: ..."] [-Mandatory] [-DataDir ./data]
#
# What it does (in order):
#   1. Pre-flight checks (clean tree, wails installed, version semver).
#   2. wails build windows/amd64 with -ldflags injecting the version.
#   3. Compute sha256 of the produced installer.
#   4. Copy the file into $DataDir/uploads/ using the canonical name
#      fast-git-setup-{ver}-windows-amd64.exe.
#   5. Prepend a new entry to cmd/server/releases.json so /updates/latest
#      picks it up on the next request (no server restart needed).
#   6. (Optional) rsync $DataDir + releases.json to a remote via
#      PUBLISH_RSYNC_TARGET env var.
#
# Why a script and not a GitHub Action: the project is internal and we
# publish from a Windows box, so a local pwsh script is simpler than
# maintaining a workflow file. If we ever move to GH Actions, the same
# functions (`New-ReleaseEntry`, `Write-ReleasesJson`) can be lifted
# directly into a `release.yml` step.

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [Parameter(Mandatory = $false)]
    [string]$Notes = "Release $Version",

    [Parameter(Mandatory = $false)]
    [switch]$Mandatory,

    [Parameter(Mandatory = $false)]
    [string]$DataDir = "./cmd/server/data",

    [Parameter(Mandatory = $false)]
    [string]$ReleasesPath = "./cmd/server/releases.json",

    [Parameter(Mandatory = $false)]
    [string]$UploadsDir = "",  # if empty, defaults to "$DataDir/uploads"
)

$ErrorActionPreference = "Stop"

# -----------------------------------------------------------------------------
# Pre-flight
# -----------------------------------------------------------------------------

if ($Version -notmatch '^\d+\.\d+\.\d+(-[A-Za-z0-9.]+)?$') {
    throw "Version '$Version' is not a valid semver (expected e.g. 1.2.3 or 1.2.3-rc1)"
}

if (-not $UploadsDir) { $UploadsDir = Join-Path $DataDir "uploads" }

$gitStatus = git status --porcelain
if ($gitStatus) {
    Write-Warning "Working tree is dirty; uncommitted changes will be included in the build:"
    $gitStatus | ForEach-Object { Write-Warning "  $_" }
    $resp = Read-Host "Continue anyway? (y/N)"
    if ($resp -ne "y") { throw "aborted by user" }
}

if (-not (Get-Command wails -ErrorAction SilentlyContinue)) {
    throw "wails CLI not found in PATH. Install with: go install github.com/wailsapp/wails/v2/cmd/wails@latest"
}

# -----------------------------------------------------------------------------
# 1. Build
# -----------------------------------------------------------------------------

Write-Host "==> Building fast-git's Windows installer (version $Version)..." -ForegroundColor Cyan

$ldflags = "-s -w -X main.version=$Version"
wails build -platform windows/amd64 -ldflags $ldflags -clean
if ($LASTEXITCODE -ne 0) { throw "wails build failed" }

$builtExe = "build/bin/fast-git-setup.exe"
if (-not (Test-Path $builtExe)) {
    # Some wails versions emit fast-git.exe instead of fast-git-setup.exe.
    $alt = "build/bin/fast-git.exe"
    if (Test-Path $alt) { $builtExe = $alt }
    else { throw "build output not found at $builtExe (or $alt)" }
}

# -----------------------------------------------------------------------------
# 2. Hash
# -----------------------------------------------------------------------------

$sha256 = (Get-FileHash -Path $builtExe -Algorithm SHA256).Hash.ToLower()
Write-Host "==> sha256 = $sha256" -ForegroundColor Green

# -----------------------------------------------------------------------------
# 3. Stage upload
# -----------------------------------------------------------------------------

New-Item -ItemType Directory -Force -Path $UploadsDir | Out-Null
$artifactName = "fast-git-setup-$Version-windows-amd64.exe"
$artifactPath = Join-Path $UploadsDir $artifactName
Copy-Item -Path $builtExe -Destination $artifactPath -Force
$size = (Get-Item $artifactPath).Length
Write-Host "==> staged $artifactName ($size bytes)" -ForegroundColor Green

# -----------------------------------------------------------------------------
# 4. Prepend new entry to releases.json
# -----------------------------------------------------------------------------

if (-not (Test-Path $ReleasesPath)) {
    throw "releases.json not found at $ReleasesPath"
}

$releases = Get-Content $ReleasesPath -Raw | ConvertFrom-Json
if (-not $releases.stable) { $releases | Add-Member -NotePropertyName stable -NotePropertyValue @() }

# Refuse to overwrite an existing version.
if ($releases.stable | Where-Object { $_.version -eq $Version }) {
    throw "version $Version already exists in releases.json — bump the version or remove the old entry first"
}

$releasedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$newEntry = [ordered]@{
    version      = $Version
    releasedAt   = $releasedAt
    mandatory    = [bool]$Mandatory
    releaseNotes = $Notes
    assets       = @(
        [ordered]@{
            os     = "windows"
            arch   = "amd64"
            url    = ""
            sha256 = $sha256
            size   = $size
        }
    )
}

# Prepend by rebuilding the array: [new] + [old...]
$newStable = @($newEntry) + @($releases.stable)
$releases.stable = $newStable

$json = $releases | ConvertTo-Json -Depth 8
# Stable formatting: 4-space indent + trailing newline (matches existing file).
$json -replace '(?m)^  ', '    ' | Set-Content -Path $ReleasesPath -Encoding UTF8
Write-Host "==> prepended $Version to $ReleasesPath" -ForegroundColor Green

# -----------------------------------------------------------------------------
# 5. Optional rsync to remote
# -----------------------------------------------------------------------------

if ($env:PUBLISH_RSYNC_TARGET) {
    $target = $env:PUBLISH_RSYNC_TARGET
    Write-Host "==> rsync to $target" -ForegroundColor Cyan
    & rsync -avz --progress $artifactPath $ReleasesPath $target
    if ($LASTEXITCODE -ne 0) { throw "rsync failed" }
}

Write-Host ""
Write-Host "Release $Version published locally. Tests:" -ForegroundColor Green
Write-Host "  curl 'http://127.0.0.1:8080/updates/latest?os=windows&arch=amd64'" -ForegroundColor Gray
Write-Host "  curl -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:8080/updates/download/$Version?os=windows&arch=amd64'" -ForegroundColor Gray
