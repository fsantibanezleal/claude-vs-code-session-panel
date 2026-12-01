# worker.ps1 - The panel's long-lived UI Automation process (Windows PowerShell 5.1+, started with -STA).
#
# Protocol (one JSON object per line):
#   stdin   {"id": <n>, "op": "<op>", "args": {...}}           ops: see Invoke-PanelOp in VsCodeUi.psm1
#   stdout  @panel {"id": <n>, "ok": true|false, "reason": "...", ...}
# Only lines that start with "@panel " are replies; anything else on stdout is ignored by the server. The first reply
# (id 0) announces readiness. The worker exits when stdin closes (the server stopped or restarted it).
# Started and stopped by src/automation/ui-worker.mjs; for manual diagnostics use scripts\vscode-ui.ps1 instead.

$ErrorActionPreference = 'Stop'
$utf8 = New-Object Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $utf8; [Console]::InputEncoding = $utf8 } catch { Write-Verbose "worker: $($_.Exception.Message)" }

function Write-Reply($Object) {
    [Console]::Out.WriteLine('@panel ' + ($Object | ConvertTo-Json -Compress -Depth 8))
    [Console]::Out.Flush()
}

try {
    Import-Module (Join-Path $PSScriptRoot 'VsCodeUi.psm1') -Force -DisableNameChecking
} catch {
    Write-Reply ([ordered]@{ id = 0; ok = $false; reason = 'module_load_failed'; detail = "$($_.Exception.Message)" })
    exit 1
}
Write-Reply ([ordered]@{ id = 0; ok = $true; reason = 'ready'; pid = $PID })

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if (-not $line.Trim()) { continue }
    $req = $null
    try { $req = $line | ConvertFrom-Json } catch { Write-Reply ([ordered]@{ id = -1; ok = $false; reason = 'bad_request' }); continue }
    $started = [Diagnostics.Stopwatch]::StartNew()
    try {
        $res = Invoke-PanelOp -Op ([string]$req.op) -Arguments $req.args
    } catch {
        $res = [ordered]@{ ok = $false; reason = 'script_error'; detail = "$($_.Exception.Message)"; at = "$($_.InvocationInfo.ScriptLineNumber)" }
    }
    $res['id'] = $req.id
    $res['ms'] = [int]$started.ElapsedMilliseconds
    Write-Reply $res
}
