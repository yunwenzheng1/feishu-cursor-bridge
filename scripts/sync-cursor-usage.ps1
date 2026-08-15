# Moved: Cursor IDE usage sync lives in ../../token_budget
# This wrapper keeps old scheduled-task paths working.
$ErrorActionPreference = "Stop"
$Target = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) "token_budget\scripts\sync-cursor-usage.ps1"
if (-not (Test-Path $Target)) {
  throw "token_budget sync script missing: $Target"
}
Write-Warning "Deprecated path. Use token_budget\scripts\sync-cursor-usage.ps1"
& $Target
exit $LASTEXITCODE
