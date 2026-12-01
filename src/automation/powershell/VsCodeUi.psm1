# VsCodeUi.psm1 - UI Automation over every VS Code window, for the session panel (Windows PowerShell 5.1+, STA).
#
# Used by worker.ps1 (the panel's long-lived automation process) and scripts\vscode-ui.ps1 (manual diagnostics).
#
# Rules this module keeps:
#   * Every VS Code window belongs to ONE Code.exe process, so windows are enumerated with EnumWindows; the old
#     Get-Process MainWindowHandle view returns only one of them.
#   * A session is located by its editor tab in ANY window and selected through UI Automation. Only when no tab
#     matches is the owner window (from the caller, see src/automation/windows.mjs) brought to the front and the
#     extension's open link sent ONCE. No link is ever sent without a known owner window that is verified to be in
#     front: VS Code hands links to the last active window, and a window that does not hold the session answers with
#     a new, empty chat.
#   * An approval clicks only a dialog that shows BOTH a Yes and a No button (never "Yes, and don't ask again" or
#     "allow all"), and is verified by that dialog's buttons disappearing (element identity, so a NEW prompt that
#     appears right after is never approved by the same request).
#   * Functions never write to the success stream except their return value (the worker owns stdout). Lists are
#     returned plainly and every caller wraps them in @(): returning ,$list and wrapping it again nests the array.

Set-StrictMode -Off
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

if (-not ('PanelWin32' -as [type])) {
    Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class PanelWin32 {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  public static bool DpiAware() { try { return SetProcessDPIAware(); } catch { return false; } }
  public static string Title(IntPtr h) { var sb = new StringBuilder(1024); GetWindowText(h, sb, 1024); return sb.ToString(); }
  public static IntPtr[] Windows(uint[] pids) {
    var set = new HashSet<uint>(pids); var list = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (set.Contains(p) && IsWindowVisible(h) && Title(h).Length > 0) list.Add(h); return true; }, IntPtr.Zero);
    return list.ToArray();
  }
  public static void Restore(IntPtr h) { if (IsIconic(h)) ShowWindow(h, 9); }
  // Brings a window to the front from a background process (Windows foreground lock): attach to the input thread of
  // the current foreground window, then raise. Returns whether it really is the foreground window afterwards.
  public static bool Focus(IntPtr h) {
    Restore(h);
    IntPtr fg = GetForegroundWindow(); uint tmp;
    uint fgThread = GetWindowThreadProcessId(fg, out tmp); uint cur = GetCurrentThreadId(); bool att = false;
    if (fgThread != 0 && fgThread != cur) att = AttachThreadInput(cur, fgThread, true);
    BringWindowToTop(h); ShowWindow(h, 5); SetForegroundWindow(h);
    if (att) AttachThreadInput(cur, fgThread, false);
    return GetForegroundWindow() == h;
  }
  public static void Key(byte vk, bool up) { keybd_event(vk, 0, up ? 2u : 0u, UIntPtr.Zero); }
  public static void ClickAt(int x, int y) { SetCursorPos(x, y); mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero); }
}
"@
}
# UI Automation reports physical pixels; without this a scaled display (125 %, 150 %) puts real clicks off target.
[void][PanelWin32]::DpiAware()

$script:AE = [System.Windows.Automation.AutomationElement]
$script:CT = [System.Windows.Automation.ControlType]
$script:TS = [System.Windows.Automation.TreeScope]
$script:WALK = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$script:BTN_COND = New-Object System.Windows.Automation.PropertyCondition($script:AE::ControlTypeProperty, $script:CT::Button)
$script:TAB_COND = New-Object System.Windows.Automation.PropertyCondition($script:AE::ControlTypeProperty, $script:CT::TabItem)
# AskUserQuestion options are not always Buttons (radio, list item, check box...).
$script:OPT_COND = [System.Windows.Automation.OrCondition]::new([System.Windows.Automation.Condition[]]@(
    @($script:CT::Button, $script:CT::RadioButton, $script:CT::ListItem, $script:CT::CheckBox, $script:CT::MenuItem,
      $script:CT::Hyperlink, $script:CT::TreeItem, $script:CT::Text) |
        ForEach-Object { New-Object System.Windows.Automation.PropertyCondition($script:AE::ControlTypeProperty, $_) }))
$script:Ellipsis = [char]0x2026
# The plain "Yes" of a permission dialog; never the variants that stop future questions or allow everything.
$script:YesRe = '^(\d+\s*[:\.\)]?\s*)?(Yes|S[i\u00ed]|Allow|Approve|Accept)\b'
$script:YesExclude = '(again|all edits|allow all|this session|siempre|no volver|don''t ask|dont ask)'
$script:NoRe = '^(\d+\s*[:\.\)]?\s*)?(No|Deny|Reject|Cancel)\b'
$script:SubmitRe = '(^|\s)Submit answers\s*$|Enviar respuestas'
$script:SessionRe = '^[0-9a-fA-F-]{36}$'

# A pure constructor of the result dictionary: it changes no state, so ShouldProcess does not apply.
function New-Result {
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Justification = 'Pure constructor: builds and returns a dictionary.')]
    param([bool]$Ok, [string]$Reason, [hashtable]$Extra = @{})
    $o = [ordered]@{ ok = $Ok; reason = $Reason }
    foreach ($k in $Extra.Keys) { $o[$k] = $Extra[$k] }
    return $o
}

function ConvertTo-TitleList($Value) {
    return @(@($Value) | Where-Object { $_ } | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_.Length -ge 4 })
}

# ---------- windows and titles ----------

function Get-VsCodeWindow {
    $ids = @(Get-Process -Name Code -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
    if ($ids.Count -eq 0) { return @() }
    $out = @()
    foreach ($h in [PanelWin32]::Windows([uint32[]]$ids)) {
        $t = [PanelWin32]::Title($h)
        if ($t -match 'Visual Studio Code') { $out += [pscustomobject]@{ Hwnd = $h; Title = $t; Iconic = [PanelWin32]::IsIconic($h) } }
    }
    return $out
}

function Get-TitleCore([string]$Title) {
    return (($Title -replace '\s+\[[^\]]*\]\s*$', '') -replace ' - Visual Studio Code( - Insiders)?\s*$', '')
}

# Label of the active editor: the first " - " segment of the window title.
function Get-ActiveEditorLabel([string]$Title) { return ((Get-TitleCore $Title) -split ' - ')[0].Trim() }

function Test-WindowLabel([string]$Title, [string]$Label) {
    if (-not $Label) { return $false }
    $s = Get-TitleCore $Title
    return ($s -eq $Label) -or $s.EndsWith(" - $Label") -or $s.Contains(" - $Label - ")
}

# A tab or editor label matches a session title exactly, or as the prefix of a label VS Code truncated with an ellipsis.
function Test-NameMatch([string]$Name, [string[]]$Titles) {
    if (-not $Name) { return $false }
    $n = $Name.Trim()
    $trunc = $n.EndsWith([string]$script:Ellipsis)
    $n = $n.TrimEnd($script:Ellipsis).TrimEnd('.').Trim()
    if ($n.Length -lt 4) { return $false }
    foreach ($t in $Titles) {
        if ($t.Equals($n, [StringComparison]::OrdinalIgnoreCase)) { return $true }
        if ($trunc -and $t.StartsWith($n, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

function Get-UiRoot([IntPtr]$Hwnd) { try { return $script:AE::FromHandle($Hwnd) } catch { return $null } }

# ---------- elements ----------

function Get-NamedElement($Elements) {
    $out = @()
    foreach ($e in @($Elements)) {
        try { $n = $e.Current.Name } catch { continue }
        if ($n) { $out += [pscustomobject]@{ El = $e; Name = $n } }
    }
    return $out
}

function Test-Visible($El) {
    try {
        if ($El.Current.IsOffscreen) { return $false }
        $r = $El.Current.BoundingRectangle
        return (-not $r.IsEmpty) -and $r.Width -gt 0 -and $r.Height -gt 0
    } catch { return $false }
}

function Get-ElementId($El) { try { return (($El.GetRuntimeId()) -join '.') } catch { return '' } }

function Test-Actionable($El) {
    try {
        if ($El.Current.ControlType -eq $script:CT::Button) { return $true }
        $p = $null
        foreach ($pat in [System.Windows.Automation.InvokePattern]::Pattern, [System.Windows.Automation.SelectionItemPattern]::Pattern,
                         [System.Windows.Automation.TogglePattern]::Pattern) {
            if ($El.TryGetCurrentPattern($pat, [ref]$p)) { return $true }
        }
    } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    return $false
}

# Presses an element: InvokePattern, then SelectionItem (on it or up to 3 parents); a real mouse click on its centre
# when no pattern works or with -ForceClick (the window is brought to the front first). Returns how, or $null.
function Invoke-UiElement($El, [IntPtr]$Hwnd, [switch]$ForceClick) {
    $cur = $El
    for ($i = 0; $i -lt 4 -and $null -ne $cur -and -not $ForceClick; $i++) {
        $p = $null
        try {
            if ($cur.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) {
                try { ([System.Windows.Automation.InvokePattern]$p).Invoke(); return 'invoke' } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
            }
            if ($cur.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) {
                try { ([System.Windows.Automation.SelectionItemPattern]$p).Select(); return 'select' } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
            }
        } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
        try { $cur = $script:WALK.GetParent($cur) } catch { $cur = $null }
    }
    if (-not (Test-Visible $El)) { return $null }   # never click something off screen
    if ($Hwnd -ne [IntPtr]::Zero) { [void][PanelWin32]::Focus($Hwnd); Start-Sleep -Milliseconds 150 }
    $r = $El.Current.BoundingRectangle
    [PanelWin32]::ClickAt([int][Math]::Round($r.Left + $r.Width / 2.0), [int][Math]::Round($r.Top + $r.Height / 2.0))
    return 'click'
}

# ---------- editor tabs ----------

function Test-TabSelected($Tab) {
    $p = $null
    try { if ($Tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { return [bool]$p.Current.IsSelected } } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    return $false
}

function Get-TabCloseButton($Tab) {
    try { foreach ($b in $Tab.FindAll($script:TS::Descendants, $script:BTN_COND)) { if ($b.Current.Name -match '^(Close|Cerrar)\b') { return $b } } } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    return $null
}

# Editor tabs (they have a Close button) whose label matches the session, in every non-minimized VS Code window.
function Find-SessionTab([string[]]$Titles, $Windows) {
    $out = @()
    foreach ($w in @($Windows)) {
        if ($w.Iconic) { continue }
        $root = Get-UiRoot $w.Hwnd
        if ($null -eq $root) { continue }
        try { $tabs = $root.FindAll($script:TS::Descendants, $script:TAB_COND) } catch { continue }
        foreach ($t in $tabs) {
            try { $name = $t.Current.Name } catch { continue }
            if (-not (Test-NameMatch $name $Titles)) { continue }
            $close = Get-TabCloseButton $t
            if ($null -eq $close) { continue }
            $out += [pscustomobject]@{ Window = $w; Root = $root; Tab = $t; Name = $name; Selected = (Test-TabSelected $t); Close = $close }
        }
    }
    return $out
}

# The selected tab among the siblings of a tab (same editor group), or $null.
function Get-SelectedSiblingTab($Tab) {
    try {
        $parent = $script:WALK.GetParent($Tab)
        if ($null -eq $parent) { return $null }
        foreach ($s in $parent.FindAll($script:TS::Children, $script:TAB_COND)) { if (Test-TabSelected $s) { return $s } }
    } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    return $null
}

# Selects a tab: SelectionItem, then Invoke, then a real click (window in front). Verified through IsSelected.
function Select-UiTab($Tab, [IntPtr]$Hwnd, [switch]$NoClick) {
    if (Test-TabSelected $Tab) { return $true }
    $p = $null
    try { if ($Tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select() } } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    for ($i = 0; $i -lt 6; $i++) { if (Test-TabSelected $Tab) { return $true }; Start-Sleep -Milliseconds 100 }
    try { if ($Tab.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke() } } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    for ($i = 0; $i -lt 6; $i++) { if (Test-TabSelected $Tab) { return $true }; Start-Sleep -Milliseconds 100 }
    if ($NoClick) { return $false }
    [void](Invoke-UiElement $Tab $Hwnd -ForceClick)
    for ($i = 0; $i -lt 10; $i++) { if (Test-TabSelected $Tab) { return $true }; Start-Sleep -Milliseconds 100 }
    return $false
}

# ---------- locating a session ----------

<#
  Makes the session's chat visible in its window and returns where it is:
    ok, via (active | tab | link | located), window (title), plus _Window/_Root/_Tab/_PrevTab objects for the caller (PowerShell dictionary keys are
  case-insensitive, so internal objects carry a leading underscore and never collide with the public window/tab keys).
  Order: the session tab in any window (selected through UI Automation) > the window whose title shows it active >
  the owner window (label) brought to the front, then the open link once > failure (window_unknown, ambiguous,
  focus_refused, not_revealed, no_vscode). -NoChange only reports what it would do (nothing is selected or sent).
#>
function Resolve-SessionView {
    param([string[]]$Titles, [string]$OwnerLabel, [string]$Session, [switch]$NoChange, [int]$RevealMs = 6000, [string]$Prompt = "")
    $wins = @(Get-VsCodeWindow)
    if ($wins.Count -eq 0) { return (New-Result $false 'no_vscode') }
    $owner = @()
    if ($OwnerLabel) { $owner = @($wins | Where-Object { Test-WindowLabel $_.Title $OwnerLabel }) }
    $ownerHwnds = @($owner | ForEach-Object { $_.Hwnd })

    if ($Titles.Count -gt 0) {
        $tabs = @(Find-SessionTab $Titles $wins)
        if ($tabs.Count -gt 1 -and $ownerHwnds.Count) {
            $inOwner = @($tabs | Where-Object { $ownerHwnds -contains $_.Window.Hwnd })
            if ($inOwner.Count) { $tabs = $inOwner }
        }
        if ($tabs.Count -gt 1) { $sel = @($tabs | Where-Object { $_.Selected }); if ($sel.Count -eq 1) { $tabs = $sel } }
        if ($tabs.Count -gt 1) {
            return (New-Result $false 'ambiguous' @{ tabs = @($tabs | ForEach-Object { "$($_.Name) @ $($_.Window.Title)" }) })
        }
        if ($tabs.Count -eq 1) {
            $t = $tabs[0]
            $res = New-Result $true $(if ($t.Selected) { 'active' } else { 'tab' }) @{ window = $t.Window.Title; tab = $t.Name }
            $res.via = $res.reason
            $res._Window = $t.Window; $res._Root = $t.Root; $res._Tab = $t.Tab; $res._PrevTab = $null
            if ($NoChange -or $t.Selected) { return $res }
            $res._PrevTab = Get-SelectedSiblingTab $t.Tab
            if (-not (Select-UiTab $t.Tab $t.Window.Hwnd)) { return (New-Result $false 'tab_not_selected' @{ window = $t.Window.Title; tab = $t.Name }) }
            Start-Sleep -Milliseconds 250   # the webview of a tab that was hidden needs a moment to lay out
            return $res
        }
        # No editor tab (for example a chat in the side bar): a window whose title shows the session as active.
        $active = @($wins | Where-Object { Test-NameMatch (Get-ActiveEditorLabel $_.Title) $Titles })
        if ($active.Count -gt 1 -and $ownerHwnds.Count) { $active = @($active | Where-Object { $ownerHwnds -contains $_.Hwnd }) }
        if ($active.Count -eq 1) {
            $res = New-Result $true 'active' @{ via = 'active'; window = $active[0].Title }
            $res._Window = $active[0]; $res._Root = Get-UiRoot $active[0].Hwnd; $res._Tab = $null; $res._PrevTab = $null
            return $res
        }
    }

    if ($owner.Count -gt 1) { return (New-Result $false 'owner_ambiguous' @{ windows = @($owner | ForEach-Object { $_.Title }) }) }
    if ($owner.Count -eq 0 -or $Session -notmatch $script:SessionRe) {
        return (New-Result $false 'window_unknown' @{ owner_label = $OwnerLabel; windows = @($wins | ForEach-Object { $_.Title }) })
    }
    $w = $owner[0]
    if ($NoChange) { $r = New-Result $true 'link' @{ via = 'link'; window = $w.Title; would = 'focus owner window, then send the open link once' }; return $r }
    if (-not [PanelWin32]::Focus($w.Hwnd)) { Start-Sleep -Milliseconds 300; [void][PanelWin32]::Focus($w.Hwnd) }
    if ([PanelWin32]::GetForegroundWindow() -ne $w.Hwnd) { return (New-Result $false 'focus_refused' @{ window = $w.Title }) }
    $link = "vscode://anthropic.claude-code/open?session=$Session"
    if ($Prompt) { $link += "&prompt=" + [Uri]::EscapeDataString($Prompt) }
    Start-Process $link | Out-Null
    $until = (Get-Date).AddMilliseconds($RevealMs)
    while ((Get-Date) -lt $until) {
        Start-Sleep -Milliseconds 400
        $title = [PanelWin32]::Title($w.Hwnd)
        if ($Titles.Count -eq 0 -or (Test-NameMatch (Get-ActiveEditorLabel $title) $Titles)) {
            $res = New-Result $true 'link' @{ via = 'link'; window = $title }
            $w.Title = $title
            $res._Window = $w; $res._Root = Get-UiRoot $w.Hwnd; $res._Tab = $null; $res._PrevTab = $null
            $found = @(Find-SessionTab $Titles @($w))
            if ($found.Count -eq 1) { $res._Tab = $found[0].Tab }
            Start-Sleep -Milliseconds 300
            return $res
        }
    }
    return (New-Result $false 'not_revealed' @{ window = $w.Title })
}

function Restore-PreviousTab($View) {
    if ($null -eq $View -or $null -eq $View._PrevTab) { return $false }
    return (Select-UiTab $View._PrevTab $View._Window.Hwnd -NoClick)
}

# Horizontal span of the editor group that holds a tab (its tab strip); $null without a tab.
function Get-GroupSpan($Tab) {
    if ($null -eq $Tab) { return $null }
    try { $strip = $script:WALK.GetParent($Tab); $r = $strip.Current.BoundingRectangle; if (-not $r.IsEmpty -and $r.Width -gt 0) { return @($r.Left, $r.Right) } } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    return $null
}

function Test-InSpan($El, $Span) {
    if ($null -eq $Span) { return $true }
    try { $r = $El.Current.BoundingRectangle; return ($r.Right -gt $Span[0]) -and ($r.Left -lt $Span[1]) } catch { return $false }
}

# Visible Yes and No buttons of a permission dialog (both must exist), restricted to the session's editor group.
function Find-YesNoDialog($Root, $Tab) {
    if ($null -eq $Root) { return $null }
    $span = Get-GroupSpan $Tab
    try { $all = $Root.FindAll($script:TS::Descendants, $script:BTN_COND) } catch { return $null }
    $btns = @(Get-NamedElement $all | Where-Object { (Test-Visible $_.El) -and (Test-InSpan $_.El $span) })
    $yes = @($btns | Where-Object { ($_.Name -match $script:YesRe) -and ($_.Name -notmatch $script:YesExclude) } | Sort-Object { $_.Name.Length })
    $no = @($btns | Where-Object { $_.Name -match $script:NoRe } | Sort-Object { $_.Name.Length })
    if ($yes.Count -eq 0 -or $no.Count -eq 0) { return $null }
    return [pscustomobject]@{ Yes = $yes; No = $no; Ids = @(@($yes) + @($no) | ForEach-Object { Get-ElementId $_.El }) }
}

function Test-DialogGone($View, $Ids, [int]$Ms) {
    $until = (Get-Date).AddMilliseconds($Ms)
    do {
        Start-Sleep -Milliseconds 250
        $d = Find-YesNoDialog $View._Root $View._Tab
        if ($null -eq $d) { return $true }
        $same = @($d.Ids | Where-Object { $Ids -contains $_ })
        if ($same.Count -eq 0) { return $true }   # a different (new) dialog: ours is gone
    } while ((Get-Date) -lt $until)
    return $false
}

# ---------- operations (each returns one ordered result) ----------

function Approve-SessionPermission($A) {
    $titles = ConvertTo-TitleList $A.titles
    $decision = if ([string]$A.decision -eq 'no') { 'no' } else { 'yes' }
    $waitMs = if ($A.wait_ms) { [int]$A.wait_ms } else { 8000 }
    $v = Resolve-SessionView -Titles $titles -OwnerLabel ([string]$A.owner_label) -Session ([string]$A.session)
    if (-not $v.ok) { return $v }
    $dlg = $null
    $until = (Get-Date).AddMilliseconds($waitMs)
    while ((Get-Date) -lt $until) { $dlg = Find-YesNoDialog $v._Root $v._Tab; if ($dlg) { break }; Start-Sleep -Milliseconds 300 }
    if ($null -eq $dlg) {
        if ($A.restore) { [void](Restore-PreviousTab $v) }
        return (New-Result $false 'no_dialog' @{ via = $v.via; window = $v.window })
    }
    if ($A.dry_run) {
        $pick = if ($decision -eq 'yes') { $dlg.Yes[0].Name } else { $dlg.No[0].Name }
        if ($A.restore) { [void](Restore-PreviousTab $v) }
        return (New-Result $true 'dry_run' @{ via = $v.via; window = $v.window; button = $pick })
    }
    $cands = if ($decision -eq 'yes') { $dlg.Yes } else { $dlg.No }
    $how = $null; $button = $null
    foreach ($c in $cands) { $how = Invoke-UiElement $c.El $v._Window.Hwnd; if ($how) { $button = $c.Name; break } }
    if (-not $how) { if ($A.restore) { [void](Restore-PreviousTab $v) }; return (New-Result $false 'no_button' @{ via = $v.via; window = $v.window }) }
    $gone = Test-DialogGone $v $dlg.Ids 2500
    if (-not $gone) {
        # UI Automation sometimes reports success and does nothing: one real click on the SAME button, then re-check.
        $again = @(Get-NamedElement @($cands | ForEach-Object { $_.El }) | Where-Object { Test-Visible $_.El })
        if ($again.Count) { [void](Invoke-UiElement $again[0].El $v._Window.Hwnd -ForceClick); $how = "$how+click"; $gone = Test-DialogGone $v $dlg.Ids 2500 }
    }
    $restored = $false
    if ($A.restore) { $restored = Restore-PreviousTab $v }
    return (New-Result $true 'clicked' @{ decision = $decision; button = $button; how = $how; verified = $gone; via = $v.via; window = $v.window; restored = $restored })
}

function Submit-SessionAnswer($A) {
    $titles = ConvertTo-TitleList $A.titles
    $options = @(@($A.options) | Where-Object { $_ -and ([string]$_).Trim() } | ForEach-Object { ([string]$_).Trim() })
    if ($options.Count -eq 0) { return (New-Result $false 'no_options') }
    $v = Resolve-SessionView -Titles $titles -OwnerLabel ([string]$A.owner_label) -Session ([string]$A.session)
    if (-not $v.ok) { return $v }
    $win = $v._Root; $hwnd = $v._Window.Hwnd
    $findSubmit = {
        @(Get-NamedElement (@($win.FindAll($script:TS::Descendants, $script:OPT_COND))) |
            Where-Object { ($_.Name -match $script:SubmitRe) -and (Test-Actionable $_.El) -and (Test-Visible $_.El) })
    }
    $submit = @()
    $until = (Get-Date).AddMilliseconds(6000)
    while ((Get-Date) -lt $until) { $submit = @(& $findSubmit); if ($submit.Count) { break }; Start-Sleep -Milliseconds 300 }
    if ($submit.Count -eq 0) { return (New-Result $false 'no_dialog' @{ via = $v.via; window = $v.window }) }
    # Only the OPEN question: its options live in the same container as "Submit answers" (permissionRequestContainer_*);
    # answered questions further up the history are radio buttons with the same names but off screen.
    $containerOf = {
        param($el)
        $box = $script:WALK.GetParent($el)
        for ($i = 0; $i -lt 4 -and $null -ne $box -and $box.Current.ClassName -notlike 'permissionRequestContainer*'; $i++) { $box = $script:WALK.GetParent($box) }
        if ($null -eq $box) { $box = $script:WALK.GetParent($el) }
        return $box
    }
    $findOpt = {
        param($all, $opt)
        @($all | Where-Object {
            $nm = $_.Name.Trim()
            ($nm -notmatch 'Submit answers') -and (Test-Actionable $_.El) -and (
                $nm -ieq $opt -or $nm.StartsWith($opt, [StringComparison]::OrdinalIgnoreCase) -or
                $opt.StartsWith($nm, [StringComparison]::OrdinalIgnoreCase) -or $nm -match ('(^|\s)' + [regex]::Escape($opt) + '($|\s)'))
        } | Sort-Object { $_.Name.Length })
    }
    $box = & $containerOf $submit[0].El
    $els = @(Get-NamedElement (@($box.FindAll($script:TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition))) | Where-Object { Test-Visible $_.El })
    $clicked = @()
    foreach ($opt in $options) {
        $cand = @(& $findOpt $els $opt)
        if ($cand.Count -and (Invoke-UiElement $cand[0].El $hwnd)) { $clicked += $cand[0].Name; Start-Sleep -Milliseconds 220 }
    }
    if ($clicked.Count -eq 0) {
        $seen = @($els | Where-Object { (Test-Actionable $_.El) -and ($_.Name -notmatch 'Submit answers') } | ForEach-Object { $_.Name.Trim() } | Select-Object -Unique -First 40)
        return (New-Result $false 'no_button' @{ want = ($options -join '|'); seen = $seen; window = $v.window })
    }
    if ($A.dry_run) { return (New-Result $true 'dry_run' @{ clicked = $clicked; window = $v.window }) }
    Start-Sleep -Milliseconds 200
    $s2 = @(& $findSubmit); if ($s2.Count) { [void](Invoke-UiElement $s2[0].El $hwnd) }
    Start-Sleep -Milliseconds 900
    $how = 'uia'
    if (@(& $findSubmit).Count) {
        $how = 'mouse'
        $box2 = & $containerOf (@(& $findSubmit)[0].El)
        $els2 = @(Get-NamedElement (@($box2.FindAll($script:TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition))) | Where-Object { Test-Visible $_.El })
        foreach ($opt in $options) { $cand = @(& $findOpt $els2 $opt); if ($cand.Count) { [void](Invoke-UiElement $cand[0].El $hwnd -ForceClick); Start-Sleep -Milliseconds 300 } }
        $s3 = @(& $findSubmit); if ($s3.Count) { [void](Invoke-UiElement $s3[0].El $hwnd -ForceClick) }
        Start-Sleep -Milliseconds 1200
    }
    if (@(& $findSubmit).Count) { return (New-Result $false 'not_applied' @{ clicked = $clicked; how = $how; window = $v.window }) }
    return (New-Result $true 'chosen' @{ clicked = $clicked; how = $how; via = $v.via; window = $v.window })
}

# Ctrl+Alt+Shift+F9 = claude-vscode.focus (the keybinding panel.ps1 adds): focus on the chat input of the active tab.
function Send-ChatFocusKey {
    foreach ($vk in 0x10, 0x11, 0x12) { [PanelWin32]::Key([byte]$vk, $true) }    # release stuck modifiers
    foreach ($vk in 0x11, 0x12, 0x10) { [PanelWin32]::Key([byte]$vk, $false) }
    [PanelWin32]::Key(0x78, $false); [PanelWin32]::Key(0x78, $true)
    foreach ($vk in 0x10, 0x12, 0x11) { [PanelWin32]::Key([byte]$vk, $true) }
}
function Send-PasteKey { [PanelWin32]::Key(0x11, $false); [PanelWin32]::Key(0x56, $false); [PanelWin32]::Key(0x56, $true); [PanelWin32]::Key(0x11, $true) }
function Send-EnterKey { [PanelWin32]::Key(0x0D, $false); [PanelWin32]::Key(0x0D, $true) }

function Send-SessionText($A) {
    $text = [string]$A.text
    if (-not $text.Trim()) { return (New-Result $false 'no_text') }
    $titles = ConvertTo-TitleList $A.titles
    $v = Resolve-SessionView -Titles $titles -OwnerLabel ([string]$A.owner_label) -Session ([string]$A.session)
    if (-not $v.ok) { return $v }
    $h = $v._Window.Hwnd
    $isOurs = { ([PanelWin32]::GetForegroundWindow() -eq $h) -and (Test-NameMatch (Get-ActiveEditorLabel ([PanelWin32]::Title($h))) $titles) }
    if (-not [PanelWin32]::Focus($h)) { Start-Sleep -Milliseconds 300; [void][PanelWin32]::Focus($h) }
    $until = (Get-Date).AddMilliseconds(3000)
    while ((Get-Date) -lt $until -and -not (& $isOurs)) { Start-Sleep -Milliseconds 150 }
    if (-not (& $isOurs)) { return (New-Result $false 'title_mismatch' @{ window = [PanelWin32]::Title([PanelWin32]::GetForegroundWindow()) }) }
    if ($A.dry_run) { return (New-Result $true 'dry_run' @{ via = $v.via; window = $v.window }) }

    # Delivery is confirmed in the transcript: the text (idle session) or an "enqueue" record (busy session).
    $tp = [string]$A.transcript
    $offset = -1
    if ($tp -and (Test-Path -LiteralPath $tp)) { $offset = (Get-Item -LiteralPath $tp).Length }
    $snip = ([regex]::Matches($text, '[\p{L}\p{N} ,.?!-]{8,}') | Sort-Object Length -Descending | Select-Object -First 1).Value
    if ($snip) { $snip = $snip.Trim(); if ($snip.Length -gt 40) { $snip = $snip.Substring(0, 40) } }
    $sent = {
        if ($offset -lt 0) { return $false }
        try {
            $fs = [IO.File]::Open($tp, 'Open', 'Read', 'ReadWrite')
            try {
                if ($fs.Length -le $offset) { return $false }
                $len = [int][Math]::Min($fs.Length - $offset, 4MB); $buf = New-Object byte[] $len
                [void]$fs.Seek($offset, 'Begin'); [void]$fs.Read($buf, 0, $len)
                $new = [Text.Encoding]::UTF8.GetString($buf)
            } finally { $fs.Close() }
        } catch { return $false }
        return ($new.Contains('"operation":"enqueue"') -or ($snip -and $new.Contains($snip)))
    }
    $waitSent = { param([int]$ms) $u = (Get-Date).AddMilliseconds($ms); while ((Get-Date) -lt $u) { if (& $sent) { return $true }; Start-Sleep -Milliseconds 200 }; return $false }

    $saved = $null
    try { $saved = Get-Clipboard -Raw -ErrorAction SilentlyContinue } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    try {
        Set-Clipboard -Value $text
        Start-Sleep -Milliseconds $(if ($v.via -eq 'active') { 150 } else { 700 })
        Send-ChatFocusKey; Start-Sleep -Milliseconds 350
        if (-not (& $isOurs)) { return (New-Result $false 'focus_lost' @{ window = [PanelWin32]::Title([PanelWin32]::GetForegroundWindow()) }) }
        Send-PasteKey; Start-Sleep -Milliseconds 300; Send-EnterKey
        if ($offset -lt 0) { return (New-Result $true 'sent' @{ confirmed = $false; via = $v.via; window = $v.window }) }
        if (& $waitSent 3500) { return (New-Result $true 'sent' @{ confirmed = $true; via = $v.via; window = $v.window }) }
        if (-not (& $isOurs)) { return (New-Result $false 'focus_lost' @{ window = [PanelWin32]::Title([PanelWin32]::GetForegroundWindow()) }) }
        Send-ChatFocusKey; Start-Sleep -Milliseconds 300; Send-EnterKey                     # the Enter was lost
        if (& $waitSent 2500) { return (New-Result $true 'sent' @{ confirmed = $true; via = $v.via; window = $v.window; retry = 'enter' }) }
        if (-not (& $isOurs)) { return (New-Result $false 'focus_lost' @{ window = [PanelWin32]::Title([PanelWin32]::GetForegroundWindow()) }) }
        Send-ChatFocusKey; Start-Sleep -Milliseconds 400; Send-PasteKey; Start-Sleep -Milliseconds 300; Send-EnterKey   # the paste was lost
        if (& $waitSent 3500) { return (New-Result $true 'sent' @{ confirmed = $true; via = $v.via; window = $v.window; retry = 'paste' }) }
        return (New-Result $false 'not_confirmed' @{ via = $v.via; window = $v.window })
    } finally {
        # Give the user their clipboard back (text only; anything else was not readable as text anyway).
        Start-Sleep -Milliseconds 200
        try { if ($null -ne $saved) { Set-Clipboard -Value $saved } } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
    }
}

function Close-SessionTab($A) {
    $titles = ConvertTo-TitleList $A.titles
    if ($titles.Count -eq 0) { return (New-Result $false 'no_title') }
    $wins = @(Get-VsCodeWindow)
    if ($wins.Count -eq 0) { return (New-Result $false 'no_vscode') }
    $tabs = @(Find-SessionTab $titles $wins)
    if ($tabs.Count -gt 1 -and $A.owner_label) {
        $o = @($tabs | Where-Object { Test-WindowLabel $_.Window.Title ([string]$A.owner_label) }); if ($o.Count) { $tabs = $o }
    }
    if ($tabs.Count -gt 1) { $sel = @($tabs | Where-Object { $_.Selected }); if ($sel.Count -eq 1) { $tabs = $sel } }
    if ($tabs.Count -eq 0) { return (New-Result $false 'no_tab') }
    if ($tabs.Count -gt 1) { return (New-Result $false 'ambiguous' @{ tabs = @($tabs | ForEach-Object { "$($_.Name) @ $($_.Window.Title)" }) }) }
    $t = $tabs[0]
    if ($A.dry_run) { return (New-Result $true 'dry_run' @{ tab = $t.Name; window = $t.Window.Title }) }
    $p = $null
    if (-not $t.Close.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { return (New-Result $false 'no_close_button' @{ tab = $t.Name }) }
    $p.Invoke()
    $id = Get-ElementId $t.Tab
    for ($i = 0; $i -lt 12; $i++) {
        Start-Sleep -Milliseconds 250
        $still = @(Find-SessionTab $titles @($t.Window) | Where-Object { (Get-ElementId $_.Tab) -eq $id })
        if ($still.Count -eq 0) { return (New-Result $true 'closed' @{ tab = $t.Name; window = $t.Window.Title }) }
    }
    return (New-Result $false 'still_open' @{ tab = $t.Name })
}

<#
  Presses Enter in a NEW chat that the panel opened with ...open?prompt=... (the extension loads the prompt but does
  not send it). Only a window whose title matches TitlePattern (a new chat is titled "Claude Code") is touched;
  delivery is confirmed by a Claude Code session of this VS Code turning busy or getting a transcript.
#>
function Submit-NewChatPrompt($A) {
    $pattern = if ($A.title_pattern) { [string]$A.title_pattern } else { '^Claude Code( - .+)? - Visual Studio Code( - Insiders)?$' }
    $claudeHome = if ($A.claude_home) { [string]$A.claude_home } else { Join-Path $env:USERPROFILE '.claude' }
    $h = [IntPtr]::Zero
    $until = (Get-Date).AddMilliseconds(20000)
    while ((Get-Date) -lt $until) {
        $fg = [PanelWin32]::GetForegroundWindow()
        if ($fg -ne [IntPtr]::Zero -and ([PanelWin32]::Title($fg) -cmatch $pattern)) { $h = $fg; break }
        $m = @(Get-VsCodeWindow | Where-Object { $_.Title -cmatch $pattern })
        if ($m.Count -eq 1) { $h = $m[0].Hwnd; [void][PanelWin32]::Focus($h); if ([PanelWin32]::GetForegroundWindow() -eq $h) { break } }
        Start-Sleep -Milliseconds 250
    }
    if ($h -eq [IntPtr]::Zero) { return (New-Result $false 'no_window') }
    $ready = { ([PanelWin32]::GetForegroundWindow() -eq $h) -and [PanelWin32]::IsWindowVisible($h) -and -not [PanelWin32]::IsIconic($h) -and ([PanelWin32]::Title($h) -cmatch $pattern) }
    if (-not (& $ready)) { [void][PanelWin32]::Focus($h); Start-Sleep -Milliseconds 500 }
    if (-not (& $ready)) { return (New-Result $false 'hidden') }
    $t0 = (Get-Date).AddSeconds(-1)
    $sentCheck = {
        foreach ($f in @(Get-ChildItem -Path (Join-Path $claudeHome 'sessions') -Filter *.json -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -gt $t0 })) {
            try { $j = Get-Content -LiteralPath $f.FullName -Raw | ConvertFrom-Json } catch { continue }
            if ($j.entrypoint -ne 'claude-vscode') { continue }
            if ($j.status -and $j.status -ne 'idle') { return $true }
            $key = ([string]$j.cwd) -replace '[^A-Za-z0-9]', '-'
            if (Test-Path -LiteralPath (Join-Path $claudeHome "projects\$key\$($j.sessionId).jsonl")) { return $true }
        }
        return $false
    }
    Start-Sleep -Milliseconds 1200
    $presses = 0
    $sendUntil = (Get-Date).AddMilliseconds(15000)
    while ((Get-Date) -lt $sendUntil) {
        if (& $sentCheck) { return (New-Result $true 'sent' @{ presses = $presses; window = [PanelWin32]::Title($h) }) }
        if (-not (& $ready)) {
            if ($presses -gt 0) { Start-Sleep -Milliseconds 800; if (& $sentCheck) { return (New-Result $true 'sent' @{ presses = $presses }) } }
            return (New-Result $false 'focus_lost' @{ window = [PanelWin32]::Title([PanelWin32]::GetForegroundWindow()) })
        }
        Send-ChatFocusKey; Start-Sleep -Milliseconds 300
        if (-not (& $ready)) { continue }
        Send-EnterKey; $presses++
        for ($i = 0; $i -lt 6; $i++) { Start-Sleep -Milliseconds 250; if (& $sentCheck) { return (New-Result $true 'sent' @{ presses = $presses; window = [PanelWin32]::Title($h) }) } }
    }
    return (New-Result $false 'not_confirmed' @{ presses = $presses })
}

# Brings the session's chat to the front: its tab selected (or its owner window focused and the link sent once),
# then its window raised. A closed session reopens only in its owner window; with optional prompt text pre-typed.
function Show-Session($A) {
    $v = Resolve-SessionView -Titles (ConvertTo-TitleList $A.titles) -OwnerLabel ([string]$A.owner_label) -Session ([string]$A.session) -Prompt ([string]$A.prompt)
    if (-not $v.ok) { return $v }
    $focused = [PanelWin32]::Focus($v._Window.Hwnd)
    if (-not $focused) { Start-Sleep -Milliseconds 250; $focused = [PanelWin32]::Focus($v._Window.Hwnd) }
    $v.focused = $focused
    return $v
}

# Read-only: every VS Code window, its editor tabs and whether a Yes/No dialog is visible in it.
function Get-VsCodeSnapshot($A) {
    $wins = @(Get-VsCodeWindow)
    $out = @()
    foreach ($w in $wins) {
        $root = if ($w.Iconic) { $null } else { Get-UiRoot $w.Hwnd }
        $tabs = @()
        if ($root) {
            try { foreach ($t in $root.FindAll($script:TS::Descendants, $script:TAB_COND)) { if (Get-TabCloseButton $t) { $tabs += [ordered]@{ name = $t.Current.Name; selected = (Test-TabSelected $t) } } } } catch { Write-Verbose "VsCodeUi: $($_.Exception.Message)" }
        }
        $dlg = if ($root) { Find-YesNoDialog $root $null } else { $null }
        $out += [ordered]@{ title = $w.Title; minimized = [bool]$w.Iconic; foreground = ([PanelWin32]::GetForegroundWindow() -eq $w.Hwnd);
            tabs = @($tabs | Select-Object -First 80); dialog = [bool]$dlg }
    }
    return (New-Result $true 'snapshot' @{ windows = $out })
}

# Read-only: where a session is and what Resolve-SessionView would do (nothing is selected or sent).
function Find-SessionLocation($A) {
    $r = Resolve-SessionView -Titles (ConvertTo-TitleList $A.titles) -OwnerLabel ([string]$A.owner_label) -Session ([string]$A.session) -NoChange
    $clean = [ordered]@{}
    foreach ($k in $r.Keys) { if ($k -notlike '_*') { $clean[$k] = $r[$k] } }
    return $clean
}

function Invoke-PanelOp([string]$Op, $Arguments) {
    if ($null -eq $Arguments) { $Arguments = [pscustomobject]@{} }
    $r = switch ($Op) {
        'sleep'           { Start-Sleep -Milliseconds ([Math]::Min(30000, [Math]::Max(0, [int]$Arguments.ms))); New-Result $true 'slept' }   # protocol test (timeouts)
        'echo'            { New-Result $true 'echo' @{ args = $Arguments } }   # protocol test (encoding round trip)
        'ping'            { New-Result $true 'pong' @{ pid = $PID; ps = "$($PSVersionTable.PSVersion)"; apartment = "$([Threading.Thread]::CurrentThread.ApartmentState)" } }
        'approve'         { Approve-SessionPermission $Arguments }
        'reveal'          { Show-Session $Arguments }
        'answer'          { Submit-SessionAnswer $Arguments }
        'send'            { Send-SessionText $Arguments }
        'close'           { Close-SessionTab $Arguments }
        'submit_new_chat' { Submit-NewChatPrompt $Arguments }
        'snapshot'        { Get-VsCodeSnapshot $Arguments }
        'locate'          { Find-SessionLocation $Arguments }
        default           { New-Result $false 'unknown_op' @{ op = $Op } }
    }
    # Internal objects never leave the module.
    $clean = [ordered]@{}
    foreach ($k in $r.Keys) { if ($k -notlike '_*') { $clean[$k] = $r[$k] } }
    return $clean
}

Export-ModuleMember -Function Invoke-PanelOp, Get-VsCodeWindow, Resolve-SessionView, Get-VsCodeSnapshot, Find-SessionLocation,
    Test-NameMatch, Test-WindowLabel, Get-TitleCore, Get-ActiveEditorLabel
