#!/usr/bin/env pwsh
# build/publish.ps1 — one-shot release publisher for KuGit.
#
# Usage:
#   pwsh build/publish.ps1 -Version 0.1.0 [-Notes "fix: ..."] [-Mandatory] [-SkipDirtyCheck]
#
# What it does (in order):
#   1. Pre-flight checks (clean tree unless -SkipDirtyCheck, toolchain, semver).
#   2. wails3 task windows:package — go build with -ldflags version injection,
#      then makensis packaging of the NSIS installer.
#   3. Compute sha256 of the produced installer.
#   4. Copy the file into $DataDir/uploads/ using the canonical name
#      KuGit-setup-{ver}-windows-amd64.exe.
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
    [switch]$SkipDirtyCheck,

    [Parameter(Mandatory = $false)]
    [string]$DataDir = "./cmd/server/data",

    [Parameter(Mandatory = $false)]
    [string]$ReleasesPath = "./cmd/server/releases.json",

    [Parameter(Mandatory = $false)]
    [string]$UploadsDir = "",  # if empty, defaults to "$DataDir/uploads"

    [Parameter(Mandatory = $false)]
    [string]$SigningKey = "build/.release-signing-key"  # base64 Ed25519 private key; must match updater.ReleasePublicKeyB64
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
if ($gitStatus -and -not $SkipDirtyCheck) {
    Write-Warning "Working tree is dirty; uncommitted changes will be included in the build:"
    $gitStatus | ForEach-Object { Write-Warning "  $_" }
    $resp = Read-Host "Continue anyway? (y/N)"
    if ($resp -ne "y") { throw "aborted by user" }
}

foreach ($tool in @("wails3", "go", "makensis")) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "'$tool' not found in PATH but is required by 'wails3 task windows:package'"
    }
}

# -----------------------------------------------------------------------------
# 1. Build
# -----------------------------------------------------------------------------

Write-Host "==> Building KuGit's Windows installer (version $Version)..." -ForegroundColor Cyan

# wails3 (v3 task runner) builds the binary with the version injected via
# -X main.version (see build/windows/Taskfile.yml) and packages the NSIS
# installer. The updater applies updates by running that installer with /S,
# so the installer — not the raw exe — is the artifact we publish.
# INSTALL_SCOPE=user keeps the installer asInvoker (no UAC prompt): the
# in-app updater launches it from a hidden helper that cannot answer UAC.
wails3 task windows:package VERSION=$Version ARCH=amd64 INSTALL_SCOPE=user
if ($LASTEXITCODE -ne 0) { throw "wails3 task windows:package failed" }

$builtExe = "bin/KuGit-amd64-installer.exe"
if (-not (Test-Path $builtExe)) {
    throw "NSIS installer not found at $builtExe (expected output of windows:package)"
}

# -----------------------------------------------------------------------------
# 2. Hash
# -----------------------------------------------------------------------------

$sha256 = (Get-FileHash -Path $builtExe -Algorithm SHA256).Hash.ToLower()
Write-Host "==> sha256 = $sha256" -ForegroundColor Green

# -----------------------------------------------------------------------------
# 2b. Ed25519 signature — the real integrity anchor for auto-update. The
#     client refuses to apply an installer whose signature doesn't verify
#     against its embedded public key, so an unsigned release is useless.
# -----------------------------------------------------------------------------

if (-not (Test-Path $SigningKey)) {
    throw @"
Signing key not found at '$SigningKey'.
Generate one and record the PUBLIC half in internal/updater (ReleasePublicKeyB64):

    go run ./build/sign            # (add a -genkey path to sign/main.go) — or:
    # quick one-off:
    #   [Ed25519] keypair → store the base64 private key in $SigningKey,
    #   put the base64 public key in internal/updater/updater.go
Then keep $SigningKey OUT of git (it is already .gitignored).
"@
}

$keyB64 = (Get-Content $SigningKey -Raw).Trim()
try { $keyBytes = [Convert]::FromBase64String($keyB64) } catch { throw "signing key '$SigningKey' is not valid base64: $_" }
if ($keyBytes.Length -ne 64) {
    throw "signing key '$SigningKey' must decode to a 64-byte Ed25519 private key (seed||pub), got $($keyBytes.Length) bytes"
}
$derivedPub = [Convert]::ToBase64String([byte[]]$keyBytes[32..63])
$updaterGo = Join-Path $PSScriptRoot "..\internal\updater\updater.go"
if (-not (Test-Path $updaterGo)) { throw "internal/updater/updater.go not found (expected at $updaterGo)" }
if (-not ((Get-Content $updaterGo -Raw).Contains($derivedPub))) {
    throw @"
signing key mismatch: '$SigningKey' derives public key $derivedPub, but
internal/updater/updater.go does not embed it in ReleasePublicKeyB64. Clients
built with a different key reject every update with 'installer signature
verification failed'. Fix the constant or use the matching key.
"@
}
Write-Host "==> signing key matches embedded ReleasePublicKeyB64 ($derivedPub)" -ForegroundColor Green

$sig = & go run ./build/sign -key $SigningKey -in $builtExe
if ($LASTEXITCODE -ne 0 -or -not $sig) { throw "signing failed" }
$sig = $sig.Trim()
Write-Host "==> ed25519 sig = $sig" -ForegroundColor Green

# -----------------------------------------------------------------------------
# 3. Stage upload
# -----------------------------------------------------------------------------

New-Item -ItemType Directory -Force -Path $UploadsDir | Out-Null
$artifactName = "KuGit-setup-$Version-windows-amd64.exe"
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
if (-not ($releases.PSObject.Properties.Name -contains "stable")) { $releases | Add-Member -NotePropertyName stable -NotePropertyValue @() }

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
            sig    = $sig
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
Write-Host "  curl 'https://kugit.sealy.club/updates/latest?os=windows&arch=amd64'" -ForegroundColor Gray
Write-Host "  curl -o /dev/null -w '%{http_code}\n' 'https://kugit.sealy.club/updates/download/$Version?os=windows&arch=amd64'" -ForegroundColor Gray
