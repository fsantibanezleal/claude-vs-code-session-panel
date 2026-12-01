# vscode-ui.ps1 - Read-only diagnostics of the panel's VS Code UI Automation (Windows PowerShell 5.1+).
#
#   powershell -STA -ExecutionPolicy Bypass -File scripts\vscode-ui.ps1 snapshot
#       every VS Code window (all of them, not only the first one), its editor tabs (* = selected) and whether a
#       permission dialog (Yes + No) is visible in it
#   powershell -STA -ExecutionPolicy Bypass -File scripts\vscode-ui.ps1 locate -Title "<session title>" [-Session <id>] [-Owner "<name> (Workspace)"]
#       where that chat is and what an action would do (tab, active, link to the owner window, or why not)
#
# Nothing is clicked, selected, typed or opened: it uses the same module as the panel (src\automation\powershell\
# VsCodeUi.psm1) with read-only operations only. The panel itself runs these through GET /api/automation/snapshot and
# GET /api/sesiones/<id>/ubicacion.
param(
    [Parameter(Position = 0)][ValidateSet("snapshot", "locate")][string]$Op = "snapshot",
    [string[]]$Title = @(),
    [string]$Session = "",
    [string]$Owner = ""
)
$ErrorActionPreference = "Stop"
if ([Threading.Thread]::CurrentThread.ApartmentState -ne "STA") {
    Write-Host "Run it with powershell -STA (UI Automation needs a single-threaded apartment)." -ForegroundColor Yellow
    exit 1
}
Import-Module (Join-Path (Split-Path -Parent $PSScriptRoot) "src\automation\powershell\VsCodeUi.psm1") -Force -DisableNameChecking
$result = if ($Op -eq "snapshot") { Invoke-PanelOp -Op "snapshot" -Arguments @{} }
          else { Invoke-PanelOp -Op "locate" -Arguments @{ titles = $Title; session = $Session; owner_label = $Owner } }
if ($Op -eq "snapshot" -and $result.ok) {
    foreach ($w in $result.windows) {
        Write-Host ("{0}{1}{2}" -f $w.title, $(if ($w.foreground) { "  [front]" } else { "" }), $(if ($w.minimized) { "  [minimized]" } elseif ($w.dialog) { "  [permission dialog]" } else { "" })) -ForegroundColor Cyan
        foreach ($t in $w.tabs) { Write-Host ("   {0} {1}" -f $(if ($t.selected) { "*" } else { " " }), $t.name) }
    }
} else {
    $result | ConvertTo-Json -Depth 6
}
