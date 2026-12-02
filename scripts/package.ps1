# Build a portable zip for bridge-ai.
# Usage: pwsh -NoProfile -File scripts\package.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = [string]$pkg.version
$name = "bridge-ai-v$version"
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist "stage-$version"
$appDir = Join-Path $stage 'bridge-ai'
$zip = Join-Path $dist "$name.zip"

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path $appDir -Force | Out-Null

$files = @(
  'AGENTS.md', 'README.md', 'CHANGELOG.md', 'LICENSE', '.gitignore',
  'ai.cmd', 'install.ps1', 'package.json'
)
foreach ($f in $files) {
  $src = Join-Path $root $f
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $appDir }
}
foreach ($d in @('src', 'scripts', 'examples')) {
  $src = Join-Path $root $d
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $appDir -Recurse }
}

# Ship the Codex skill next to the app so install-codex.ps1 can register it.
$skillSrc = Join-Path $root 'codex-skill\bridge-ai'
$skillDst = Join-Path $appDir 'codex-skill\bridge-ai'
if (Test-Path -LiteralPath (Join-Path $skillSrc 'SKILL.md')) {
  New-Item -ItemType Directory -Path $skillDst -Force | Out-Null
  Get-ChildItem -LiteralPath $skillSrc -Force | Copy-Item -Destination $skillDst -Recurse -Force
} else {
  Write-Warning "Missing skill source: $skillSrc\SKILL.md (skipped)"
}

# Keep an empty output directory in the package, but never ship test artifacts.
$outDir = Join-Path $appDir 'output'
New-Item -ItemType Directory -Path $outDir -Force | Out-Null
Set-Content -LiteralPath (Join-Path $outDir '.gitkeep') -Value '' -Encoding utf8

# Remove development leftovers if any got copied.
Get-ChildItem -LiteralPath $appDir -Recurse -File -Include '*.bak', '*.tmp' -ErrorAction SilentlyContinue |
  Remove-Item -Force

New-Item -ItemType Directory -Path $dist -Force | Out-Null
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -LiteralPath $appDir -DestinationPath $zip -Force

$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
$sumFile = "$zip.sha256.txt"
Set-Content -LiteralPath $sumFile -Value "$hash  $name.zip" -Encoding utf8
Remove-Item -LiteralPath $stage -Recurse -Force

Write-Host "created $zip ($((Get-Item -LiteralPath $zip).Length) bytes)"
Write-Host "sha256 $hash"
