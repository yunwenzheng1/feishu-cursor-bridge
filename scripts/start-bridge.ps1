# Start feishu-cursor-bridge if not already listening on health port.
$ErrorActionPreference = "Stop"
# scripts/ -> feishu-cursor-bridge/
$Root = Split-Path $PSScriptRoot -Parent
$Config = Join-Path $Root "config.yaml"
$DataDir = Join-Path $Root "data"
$OutLog = Join-Path $DataDir "bridge-autostart.stdout.log"
$ErrLog = Join-Path $DataDir "bridge-autostart.stderr.log"
$HealthUrl = "http://127.0.0.1:8765/health"
$Node = "C:\Program Files\nodejs\node.exe"

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

function Test-BridgeHealthy {
  try {
    $r = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 2
    return [bool]$r.ok
  } catch {
    return $false
  }
}

if (Test-BridgeHealthy) {
  "$(Get-Date -Format o) already running" | Add-Content -Path $OutLog -Encoding utf8
  exit 0
}

if (-not (Test-Path $Node)) {
  throw "node.exe not found: $Node"
}
if (-not (Test-Path $Config)) {
  throw "config not found: $Config"
}

$stamp = Get-Date -Format o
"$stamp starting bridge" | Add-Content -Path $OutLog -Encoding utf8

Start-Process -FilePath $Node `
  -ArgumentList @("--import", "tsx", "src/index.ts", "--config", "./config.yaml") `
  -WorkingDirectory $Root `
  -RedirectStandardOutput $OutLog `
  -RedirectStandardError $ErrLog `
  -WindowStyle Hidden | Out-Null

for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-BridgeHealthy) {
    exit 0
  }
}

throw "bridge started but health check failed: $HealthUrl"
