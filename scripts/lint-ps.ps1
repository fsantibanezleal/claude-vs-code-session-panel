# lint-ps.ps1 - PSScriptAnalyzer over every .ps1 and .psm1 of the repository (Windows PowerShell 5.1+).
#
#   powershell -ExecutionPolicy Bypass -File scripts\lint-ps.ps1        (npm run lint:ps)
#
# Rules and exclusions: PSScriptAnalyzerSettings.psd1 at the repo root. Exit code: 0 clean, 1 findings, 2 the module is
# missing. Install it once per user (no elevation): Install-Module PSScriptAnalyzer -Scope CurrentUser
# (CI installs it on the runner).
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not (Get-Module -ListAvailable -Name PSScriptAnalyzer)) {
    Write-Host "PSScriptAnalyzer is not installed. Install it once: Install-Module PSScriptAnalyzer -Scope CurrentUser" -ForegroundColor Yellow
    exit 2
}
Import-Module PSScriptAnalyzer
$settings = Join-Path $root "PSScriptAnalyzerSettings.psd1"
$files = @(Get-ChildItem -LiteralPath $root -Recurse -File | Where-Object { $_.Extension -in ".ps1", ".psm1" -and $_.FullName -notmatch '[\\/]node_modules[\\/]' })
$findings = @($files | ForEach-Object { Invoke-ScriptAnalyzer -Path $_.FullName -Settings $settings })
foreach ($f in $findings) {
    $rel = $f.ScriptPath.Substring($root.Length + 1)
    Write-Host ("{0}:{1}:{2} {3} [{4}] {5}" -f $rel, $f.Line, $f.Column, $f.Severity, $f.RuleName, $f.Message) -ForegroundColor $(if ($f.Severity -eq 'Error') { 'Red' } else { 'Yellow' })
}
Write-Host ("lint-ps: {0} file(s), {1} finding(s)" -f $files.Count, $findings.Count) -ForegroundColor $(if ($findings.Count) { 'Red' } else { 'Green' })
if ($findings.Count) { exit 1 }
