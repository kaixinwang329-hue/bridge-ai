# One-click installer: register this folder as Codex MCP server "illustrator".
# Usage (in this folder):  pwsh -ExecutionPolicy Bypass -File install.ps1
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'scripts\install-codex.ps1')
exit $LASTEXITCODE
