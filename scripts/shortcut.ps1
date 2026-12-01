# shortcut.ps1 - Create or remove "Claude Session Panel" shortcuts to ClaudeSessionPanel.cmd (Windows PowerShell 5.1+).
#
#   powershell -ExecutionPolicy Bypass -File scripts\shortcut.ps1 [-Action Create|Remove] [-Desktop] [-StartMenu]
#
# Without -Desktop or -StartMenu both places are handled. The shortcut runs the launcher minimized (it only starts the
# panel when needed and opens the browser). Nothing is added to Startup: the panel starts when you open it; for a start
# at every logon use scripts\panel.ps1 -Action Install.
param(
    [ValidateSet("Create", "Remove")][string]$Action = "Create",
    [switch]$Desktop,
    [switch]$StartMenu
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $root "ClaudeSessionPanel.cmd"
if (-not (Test-Path -LiteralPath $launcher)) { throw "Missing $launcher" }
if (-not $Desktop -and -not $StartMenu) { $Desktop = $true; $StartMenu = $true }
$places = @()
if ($Desktop) { $places += [Environment]::GetFolderPath("Desktop") }
if ($StartMenu) { $places += [Environment]::GetFolderPath("Programs") }

$icon = "$env:SystemRoot\System32\shell32.dll,14"
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) { $icon = "$($node.Source),0" }

$shell = New-Object -ComObject WScript.Shell
foreach ($dir in $places) {
    $lnk = Join-Path $dir "Claude Session Panel.lnk"
    if ($Action -eq "Remove") {
        if (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk; Write-Host "  removed $lnk" -ForegroundColor Green }
        else { Write-Host "  not present: $lnk" -ForegroundColor DarkGray }
        continue
    }
    $s = $shell.CreateShortcut($lnk)
    $s.TargetPath = $launcher
    $s.WorkingDirectory = $root
    $s.WindowStyle = 7          # minimized
    $s.IconLocation = $icon
    $s.Description = "Open the Claude session panel (starts it when it is not running)"
    $s.Save()
    Write-Host "  created $lnk" -ForegroundColor Green
}
