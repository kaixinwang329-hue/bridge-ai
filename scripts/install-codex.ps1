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
Write-Host ''
Write-Host 'Restart the Codex desktop app (or start a new Codex CLI session) to load the tools.' -ForegroundColor Yellow
Write-Host 'Quick CLI check:  ai.cmd status'
