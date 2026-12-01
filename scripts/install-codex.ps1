# Register this bridge as a Codex MCP server (global config).
# Run from anywhere:  pwsh -File scripts\install-codex.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$server = Join-Path $root 'src\mcp-server.mjs'
if (-not (Test-Path $server)) { throw "Missing $server" }

$node = $null
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
  $node = $nodeCmd.Source
} elseif (Test-Path (Join-Path $root 'node.exe')) {
  $node = Join-Path $root 'node.exe'
}
if (-not $node) { throw 'Node.js 18+ was not found. Install Node.js or put node.exe next to ai.cmd.' }

try { & codex mcp remove illustrator 2>$null | Out-Null } catch {}

& codex mcp add illustrator -- $node $server
if ($LASTEXITCODE -ne 0) { throw "codex mcp add failed with exit code $LASTEXITCODE" }

Write-Host ''
Write-Host 'Registered Codex MCP server "illustrator":' -ForegroundColor Green
& codex mcp get illustrator

# Install the bundled Codex skill so Codex knows how to drive the bridge.
$skillSrc = Join-Path $root 'codex-skill\bridge-ai'
if (Test-Path -LiteralPath (Join-Path $skillSrc 'SKILL.md')) {
  $skillsRoot = Join-Path $env:USERPROFILE '.agents\skills'
  $skillDst = Join-Path $skillsRoot 'bridge-ai'
  New-Item -ItemType Directory -Path $skillsRoot -Force | Out-Null
  if (Test-Path -LiteralPath $skillDst) { Remove-Item -LiteralPath $skillDst -Recurse -Force }
  New-Item -ItemType Directory -Path $skillDst -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $skillSrc '*') -Destination $skillDst -Recurse -Force
  Write-Host ''
  Write-Host "Installed Codex skill: $skillDst" -ForegroundColor Green
} else {
  Write-Host ''
  Write-Host "Skill folder not found (skipped): $skillSrc" -ForegroundColor Yellow
}

Write-Host ''
Write-Host 'Restart the Codex desktop app (or start a new Codex CLI session) to load the tools.' -ForegroundColor Yellow
Write-Host 'Quick CLI check:  ai.cmd status'
