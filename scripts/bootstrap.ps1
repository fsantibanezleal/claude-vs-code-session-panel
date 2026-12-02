# bootstrap.ps1 - Prepare a local install on Windows (Windows PowerShell 5.1+ or PowerShell 7+). It NEVER installs
# system software: it checks what the panel needs and says what is missing, writes config.json from
# config.example.json when there is none yet, installs the locked dev tools (npm ci) and validates the checkout
# (npm run lint, typecheck, lint:ps, test, check, smoke).
#
#   powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1 [options]
#
#   -Config <path>               config.json to create or check (default: $env:PANEL_CONFIG, else
#                                %APPDATA%\claude-session-panel\config.json, the path the server reads)
#   -DataDir <path>              "dataDir" for a NEW config.json (database, attachments and projects live there)
#   -WorkspaceRoots <a>,<b>      "workspaceRoots" for a NEW config.json (folders whose direct children are repos;
#                                leave it out to let the panel learn them from your sessions)
#   -DeprioritizedRepos <a>,<b>  "deprioritizedRepos" for a NEW config.json (control repos most sessions touch)
#   -Port <n>                    "port" for a NEW config.json
#   -NoScribe                    "scribe.enabled": false in a NEW config.json (no automatic claude -p summaries)
#   -FocusKeybinding             add Ctrl+Alt+Shift+F9 -> claude-vscode.focus to VS Code keybindings.json (backup
#                                first); sending text to a chat needs it
#   -SkipTests                   skip the validation (lint, typecheck, lint:ps, test, check, smoke)
#
# An existing config.json is never modified: edit it by hand, or delete it and re-run with the options you want.
# Required: Node.js >= 22.13 (node:sqlite) and git. Expected: VS Code with the Claude Code extension. Optional: gh,
# az with the azure-devops extension, and the claude CLI for the scribe (the binary bundled with the extension works).
# Exit code: 0 ready, 1 a required tool is missing or a validation step failed.
param(
    [string]$Config = "",
    [string]$DataDir = "",
    [string[]]$WorkspaceRoots = @(),
    [string[]]$DeprioritizedRepos = @(),
    [int]$Port = 0,
    [switch]$NoScribe,
    [switch]$FocusKeybinding,
    [switch]$SkipTests
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$testedExtension = "2.1.332"   # the extension version README.md says the panel was tested with
$problems = 0

# "powershell -File" hands "a,b" to a [string[]] parameter as ONE string: split on commas either way.
function Split-List([string[]]$items) { return @($items | ForEach-Object { $_ -split "," } | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
$WorkspaceRoots = Split-List $WorkspaceRoots
$DeprioritizedRepos = Split-List $DeprioritizedRepos

function Write-Check([string]$status, [string]$name, [string]$detail) {
    $color = @{ OK = "Green"; WARN = "Yellow"; MISS = "Red"; INFO = "DarkGray" }[$status]
    Write-Host ("  {0,-4}  {1,-26} {2}" -f $status, $name, $detail) -ForegroundColor $color
}

# Native command without PowerShell 5.1 turning its stderr into a terminating error. Returns exit code + text.
function Invoke-Native([string]$exe, [string[]]$arguments) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $out = & $exe @arguments 2>&1 | ForEach-Object { "$_" } | Out-String
        return [pscustomobject]@{ Code = $LASTEXITCODE; Text = $out.Trim() }
    } finally { $ErrorActionPreference = $prev }
}

function Get-ConfigPath([string]$Explicit) {
    if ($Explicit) { return [IO.Path]::GetFullPath($Explicit) }
    if ($env:PANEL_CONFIG) { return [IO.Path]::GetFullPath($env:PANEL_CONFIG) }
    return (Join-Path $env:APPDATA "claude-session-panel\config.json")
}

Write-Host "== Claude session panel - bootstrap ==" -ForegroundColor Cyan
Write-Host "  checkout: $root"

# ---------- required tools ----------
Write-Host "Required" -ForegroundColor Cyan
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Check MISS "Node.js >= 22.13" "not found: install Node.js LTS from https://nodejs.org (or winget install OpenJS.NodeJS.LTS)"
    $problems++
} else {
    $v = (Invoke-Native $node.Source @("--version")).Text.TrimStart("v").Split(".")
    if ([int]$v[0] -lt 22 -or ([int]$v[0] -eq 22 -and [int]$v[1] -lt 13)) {
        Write-Check MISS "Node.js >= 22.13" ("found {0}: too old, the panel uses node:sqlite" -f ($v -join "."))
        $problems++
    } else { Write-Check OK "Node.js >= 22.13" ("{0} ({1})" -f ($v -join "."), $node.Source) }
}
$npm = Get-Command npm -ErrorAction SilentlyContinue
if ($node -and -not $npm) { Write-Check MISS "npm" "not found next to node: reinstall Node.js"; $problems++ }
elseif ($npm) { Write-Check OK "npm" (Invoke-Native $npm.Source @("--version")).Text }
$git = Get-Command git -ErrorAction SilentlyContinue
if (-not $git) { Write-Check MISS "git" "not found: install it from https://git-scm.com (projects keep their history in git)"; $problems++ }
else { Write-Check OK "git" ((Invoke-Native $git.Source @("--version")).Text -replace "^git version ", "") }
if ($problems -gt 0) {
    Write-Host "Install the missing tools yourself, then re-run this script." -ForegroundColor Yellow
    exit 1
}

# ---------- VS Code, the extension and ~/.claude ----------
Write-Host "Expected" -ForegroundColor Cyan
$codeExe = Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code\Code.exe"
if (-not (Test-Path -LiteralPath $codeExe)) {
    $alt = Join-Path $env:ProgramFiles "Microsoft VS Code\Code.exe"
    if (Test-Path -LiteralPath $alt) { $codeExe = $alt } else { $codeExe = $null }
}
if ($codeExe) { Write-Check OK "VS Code" $codeExe }
else { Write-Check WARN "VS Code" "Code.exe not in the default folders: set vscode.exe in config.json (open/send/approve need it)" }

$extDir = Join-Path $env:USERPROFILE ".vscode\extensions"
$ext = @(Get-ChildItem -LiteralPath $extDir -Directory -Filter "anthropic.claude-code-*" -ErrorAction SilentlyContinue |
    Sort-Object { [version](($_.Name -replace "^anthropic\.claude-code-", "") -replace "-.*$", "") } -Descending)
if ($ext.Count -eq 0) { Write-Check WARN "Claude Code extension" "not found in $extDir (the panel reads what the extension writes)" }
else {
    $extVersion = ($ext[0].Name -replace "^anthropic\.claude-code-", "") -replace "-.*$", ""
    if ($extVersion -eq $testedExtension) { Write-Check OK "Claude Code extension" "$extVersion (the tested version)" }
    else { Write-Check WARN "Claude Code extension" "$extVersion (tested with ${testedExtension}; approve/send rely on its UI and may break)" }
}

$claudeHome = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE ".claude" }
if (Test-Path -LiteralPath $claudeHome) {
    $live = @(Get-ChildItem -LiteralPath (Join-Path $claudeHome "sessions") -Filter "*.json" -ErrorAction SilentlyContinue).Count
    $proj = @(Get-ChildItem -LiteralPath (Join-Path $claudeHome "projects") -Directory -ErrorAction SilentlyContinue).Count
    Write-Check OK "Claude home" ("{0} ({1} session files, {2} project folders)" -f $claudeHome, $live, $proj)
} else { Write-Check WARN "Claude home" "$claudeHome does not exist yet: open a Claude Code chat in VS Code first" }

$kb = Join-Path $env:APPDATA "Code\User\keybindings.json"
$hasKb = (Test-Path -LiteralPath $kb) -and ([IO.File]::ReadAllText($kb) -match "claude-vscode\.focus")
if (-not $hasKb -and $FocusKeybinding) {
    & (Join-Path $PSScriptRoot "panel.ps1") -Action Keybinding
    $hasKb = (Test-Path -LiteralPath $kb) -and ([IO.File]::ReadAllText($kb) -match "claude-vscode\.focus")
}
if ($hasKb) { Write-Check OK "focus keybinding" "Ctrl+Alt+Shift+F9 -> claude-vscode.focus" }
else { Write-Check WARN "focus keybinding" "missing: sending text to a chat ends in not_confirmed. Re-run with -FocusKeybinding" }

# ---------- optional integrations ----------
Write-Host "Optional" -ForegroundColor Cyan
$gh = Get-Command gh -ErrorAction SilentlyContinue
if (-not $gh) { Write-Check INFO "GitHub CLI (gh)" "not found: no GitHub PR status" }
elseif ((Invoke-Native $gh.Source @("auth", "status")).Code -eq 0) { Write-Check OK "GitHub CLI (gh)" "logged in: GitHub PR status on" }
else { Write-Check WARN "GitHub CLI (gh)" "installed but not logged in: run gh auth login for PR status" }

$az = Get-Command az -ErrorAction SilentlyContinue
if (-not $az) { Write-Check INFO "Azure CLI (az)" "not found: no Azure DevOps PR / work item status" }
elseif ((Invoke-Native $az.Source @("extension", "show", "--name", "azure-devops", "--only-show-errors")).Code -eq 0) {
    Write-Check OK "Azure CLI (az)" "azure-devops extension present (set azureDevOps.org in config.json to use it)"
} else { Write-Check INFO "Azure CLI (az)" "installed without the azure-devops extension: az extension add --name azure-devops" }

# The scribe looks for claude the same way src/config.mjs does: native install, PATH, then the extension's binary.
$claudeCli = $null
$native = Join-Path $env:USERPROFILE ".local\bin\claude.exe"
if (Test-Path -LiteralPath $native) { $claudeCli = $native }
elseif (Get-Command claude.exe -ErrorAction SilentlyContinue) { $claudeCli = (Get-Command claude.exe).Source }
elseif ($ext.Count -gt 0) {
    $bundled = Join-Path $ext[0].FullName "resources\native-binary\claude.exe"
    if (Test-Path -LiteralPath $bundled) { $claudeCli = $bundled }
}
if ($claudeCli) { Write-Check OK "claude CLI (scribe)" $claudeCli }
else { Write-Check INFO "claude CLI (scribe)" "not found: the scribe cannot summarize threads" }

$pssa = Get-Module -ListAvailable -Name PSScriptAnalyzer | Sort-Object Version -Descending | Select-Object -First 1
if ($pssa) { Write-Check OK "PSScriptAnalyzer" "$($pssa.Version) (npm run lint:ps)" }
else { Write-Check INFO "PSScriptAnalyzer" "not installed: Install-Module PSScriptAnalyzer -Scope CurrentUser (for npm run lint:ps)" }

# ---------- dependencies ----------
Write-Host "Dependencies" -ForegroundColor Cyan
$pkg = Get-Content -LiteralPath (Join-Path $root "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$declared = @()
foreach ($section in "dependencies", "devDependencies", "optionalDependencies") {
    if ($pkg.$section) { $declared += @($pkg.$section.PSObject.Properties.Name) }
}
if ($declared.Count -eq 0) { Write-Check OK "npm packages" "none declared (Node built-ins only): nothing to install" }
else {
    if (-not (Test-Path -LiteralPath (Join-Path $root "package-lock.json"))) {
        Write-Check MISS "npm packages" ("{0} declared but no package-lock.json: cannot install reproducibly" -f $declared.Count)
        exit 1
    }
    Push-Location $root
    try { & $npm.Source ci; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } } finally { Pop-Location }
    Write-Check OK "npm packages" ("{0} installed from package-lock.json" -f $declared.Count)
}

# ---------- config.json ----------
Write-Host "Configuration" -ForegroundColor Cyan
$configFile = Get-ConfigPath $Config
if (Test-Path -LiteralPath $configFile) {
    try { $null = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { Write-Check MISS "config.json" ("{0} is not valid JSON: {1}" -f $configFile, $_.Exception.Message); exit 1 }
    Write-Check OK "config.json" "$configFile (kept as is)"
    if ($DataDir -or $WorkspaceRoots.Count -or $DeprioritizedRepos.Count -or $Port -or $NoScribe) {
        Write-Check INFO "config options" "ignored: they only shape a NEW config.json"
    }
} else {
    $cfg = Get-Content -LiteralPath (Join-Path $root "config.example.json") -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($DataDir) { $cfg.dataDir = $DataDir }
    if ($WorkspaceRoots.Count) { $cfg.workspaceRoots = [string[]]$WorkspaceRoots }
    if ($DeprioritizedRepos.Count) { $cfg.deprioritizedRepos = [string[]]$DeprioritizedRepos }
    if ($Port -gt 0) { $cfg.port = $Port }
    if ($NoScribe) { $cfg.scribe.enabled = $false }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $configFile) | Out-Null
    [IO.File]::WriteAllText($configFile, ($cfg | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
    # Read it back the way the server does (a bad value fails here, not at startup) and rewrite it as 2-space JSON.
    $normalize = "const fs=require('fs');const f=process.argv[1];const c=JSON.parse(fs.readFileSync(f,'utf8'));" +
        "if(!Array.isArray(c.workspaceRoots)||!Array.isArray(c.deprioritizedRepos))process.exit(3);" +
        "fs.writeFileSync(f,JSON.stringify(c,null,2)+'\n','utf8')"
    $probe = Invoke-Native $node.Source @("-e", $normalize, $configFile)
    if ($probe.Code -ne 0) { Write-Check MISS "config.json" ("{0} was written but does not parse as expected: {1}" -f $configFile, $probe.Text); exit 1 }
    Write-Check OK "config.json" "$configFile (created from config.example.json)"
}
# What the server will actually use (config.json + PANEL_* variables), read through src/config.mjs itself.
$savedConfigEnv = $env:PANEL_CONFIG
$env:PANEL_CONFIG = $configFile
try {
    $effective = Invoke-Native $node.Source @("--input-type=module", "-e",
        "const c=await import(process.argv[1]);const d=c.describeConfig();console.log(JSON.stringify({port:d.port,data_dir:d.data_dir,projects_dir:d.projects_dir,scribe:d.scribe,keyboard:d.keyboard,github:d.github,azure_devops:d.azure_devops}))",
        ([Uri](Join-Path $root "src\config.mjs")).AbsoluteUri)
} finally { $env:PANEL_CONFIG = $savedConfigEnv }
if ($effective.Code -eq 0) {
    $e = $effective.Text | ConvertFrom-Json
    Write-Check INFO "effective settings" ("port {0} | data {1} | scribe {2} | keyboard {3} | github {4} | azure devops {5}" -f $e.port, $e.data_dir, $e.scribe, $e.keyboard, $e.github, $e.azure_devops)
}

# ---------- validation ----------
if (-not $SkipTests) {
    Write-Host "Validation" -ForegroundColor Cyan
    Push-Location $root
    try {
        $steps = @("lint", "typecheck")
        if ($pssa) { $steps += "lint:ps" } else { Write-Check WARN "npm run lint:ps" "skipped: PSScriptAnalyzer is not installed" }
        $steps += @("test", "check", "smoke")
        foreach ($step in $steps) {
            Write-Host "  npm run $step" -ForegroundColor DarkGray
            & $npm.Source run --silent $step
            if ($LASTEXITCODE -ne 0) { Write-Check MISS "npm run $step" "failed (exit $LASTEXITCODE)"; exit 1 }
            Write-Check OK "npm run $step" "passed"
        }
    } finally { Pop-Location }
}

Write-Host "Ready." -ForegroundColor Green
Write-Host "  run in this terminal:   powershell -ExecutionPolicy Bypass -File scripts\run_local.ps1 -Open"
Write-Host "  run in the background:  powershell -ExecutionPolicy Bypass -File scripts\panel.ps1 -Action Open"
Write-Host "  start at every logon:   powershell -ExecutionPolicy Bypass -File scripts\panel.ps1 -Action Install"
