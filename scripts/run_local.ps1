# run_local.ps1 - Run the panel in THIS terminal for local work (Windows PowerShell 5.1+ or PowerShell 7+).
# Unlike panel.ps1 -Action Start (a hidden background process) or -Action Install (a logon task), nothing outlives
# this terminal: Ctrl+C stops the server, and the environment changes below last only for this run.
#
#   powershell -ExecutionPolicy Bypass -File scripts\run_local.ps1 [serve|smoke] [options]
#
#   serve           (default) start src/server/main.mjs in the foreground
#   smoke           run the end-to-end smoke gate instead (scripts/smoke.mjs; it never reads your data)
#
#   -Port <n>       port for this run (overrides PANEL_PORT and config.json "port")
#   -Config <path>  config.json for this run (sets PANEL_CONFIG; default %APPDATA%\claude-session-panel\config.json)
#   -NoScribe       PANEL_SCRIBE=0: no automatic `claude -p` summaries during this run
#   -NoKeyboard     PANEL_KEYBOARD=0: read-only panel (no send, approve, close or auto-accept through UI Automation)
#   -TempDir <path> TEMP/TMP for the server and its PowerShell helpers (UI Automation payloads, monitor-aprobar.log)
#   -Open           open the panel in the browser once /health answers
param(
    [Parameter(Position = 0)][ValidateSet("serve", "smoke")][string]$Mode = "serve",
    [int]$Port = 0,
    [string]$Config = "",
    [switch]$NoScribe,
    [switch]$NoKeyboard,
    [string]$TempDir = "",
    [switch]$Open
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host "node.exe not found: run scripts\bootstrap.ps1 first." -ForegroundColor Red; exit 1 }
$v = (& $node.Source --version).TrimStart("v").Split(".")
if ([int]$v[0] -lt 22 -or ([int]$v[0] -eq 22 -and [int]$v[1] -lt 13)) {
    Write-Host ("Node {0} is too old: the panel needs 22.13 or later (node:sqlite)." -f ($v -join ".")) -ForegroundColor Red; exit 1
}

# Environment for this run only; restored in finally.
$saved = @{}
foreach ($name in "PANEL_CONFIG", "PANEL_SCRIBE", "PANEL_KEYBOARD", "TEMP", "TMP") { $saved[$name] = [Environment]::GetEnvironmentVariable($name, "Process") }
$job = $null
try {
    if ($TempDir) {
        $TempDir = [IO.Path]::GetFullPath($TempDir)
        New-Item -ItemType Directory -Force -Path $TempDir | Out-Null
        $env:TEMP = $TempDir; $env:TMP = $TempDir
    }

    if ($Mode -eq "smoke") {
        & $node.Source (Join-Path $root "scripts\smoke.mjs")
        exit $LASTEXITCODE
    }

    if ($Config) {
        if (-not (Test-Path -LiteralPath $Config)) { Write-Host "Config not found: $Config" -ForegroundColor Red; exit 1 }
        $env:PANEL_CONFIG = (Resolve-Path -LiteralPath $Config).Path
    }
    if ($NoScribe) { $env:PANEL_SCRIBE = "0" }
    if ($NoKeyboard) { $env:PANEL_KEYBOARD = "0" }

    # Effective port, same precedence as src/config.mjs: -Port > PANEL_PORT > config.json > 7820.
    $effectivePort = 7820
    if ($Port -gt 0) { $effectivePort = $Port }
    elseif ($env:PANEL_PORT) { $effectivePort = [int]$env:PANEL_PORT }
    else {
        $cfgFile = if ($env:PANEL_CONFIG) { $env:PANEL_CONFIG } else { Join-Path $env:APPDATA "claude-session-panel\config.json" }
        if (Test-Path -LiteralPath $cfgFile) {
            try { $cfg = Get-Content -LiteralPath $cfgFile -Raw -Encoding UTF8 | ConvertFrom-Json; if ($cfg.port) { $effectivePort = [int]$cfg.port } }
            catch { Write-Host ("config.json is not valid JSON ({0}): {1}" -f $cfgFile, $_.Exception.Message) -ForegroundColor Red; exit 1 }
        }
    }
    $url = "http://127.0.0.1:$effectivePort/"

    $running = $false
    try { $running = ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$($url)health").Content -eq "ok") } catch { Write-Verbose "run_local: $($_.Exception.Message)" }
    if ($running) {
        Write-Host "The panel is already running at $url (stop it with scripts\panel.ps1 -Action Stop to run it here)." -ForegroundColor Yellow
        if ($Open) { Start-Process $url }
        exit 0
    }

    $serverArgs = @((Join-Path $root "src\server\main.mjs"))
    if ($Port -gt 0) { $serverArgs += @("--port", "$Port") }

    if ($Open) {
        # Bounded wait (15 s) in a job that dies with this terminal; opens the browser once /health answers.
        $job = Start-Job -ScriptBlock {
            $u = $using:url
            for ($i = 0; $i -lt 60; $i++) {
                Start-Sleep -Milliseconds 250
                try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$($u)health").Content -eq "ok") { Start-Process $u; return } } catch { Write-Verbose "run_local: $($_.Exception.Message)" }
            }
        }
    }

    Write-Host ("== Claude session panel - foreground on {0} (Ctrl+C stops it) ==" -f $url) -ForegroundColor Cyan
    Write-Host ("   scribe {0} | keyboard {1}{2}" -f $(if ($NoScribe) { "off" } else { "per config" }), $(if ($NoKeyboard) { "off" } else { "per config" }), $(if ($TempDir) { " | temp $TempDir" } else { "" })) -ForegroundColor DarkGray
    Push-Location $root
    try { & $node.Source @serverArgs; $code = $LASTEXITCODE } finally { Pop-Location }
    exit $code
} finally {
    if ($job) { Stop-Job $job -ErrorAction SilentlyContinue; Remove-Job $job -Force -ErrorAction SilentlyContinue }
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], "Process") }
}
