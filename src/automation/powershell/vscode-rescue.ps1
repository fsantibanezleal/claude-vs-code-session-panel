# vscode-rescue.ps1 - State of the VS Code windows, bring them into view, or restart VS Code (Windows PowerShell 5.1+).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File src\automation\powershell\vscode-rescue.ps1 -Action Status|Show|Restart [-Exe <Code.exe>] [-Force] [-NoStart]
#
#   Status    Code.exe processes and their windows: visible, minimized, off-screen, on another desktop (cloaked)
#   Show      makes every VS Code window visible, restores it and puts it on screen, then brings the first to the front
#   Restart   closes every Code.exe and opens VS Code again. Refuses when a healthy window exists (visible, on screen
#             and not minimized) unless -Force. Claude Code conversations resume from their history, but a turn in
#             progress is cut.
#
# Writes a single JSON line to the output (the last one); its keys (ventanas, procesos, titulo, reason values...) are
# the wire format that src/automation/vscode-rescue.mjs, the panel and the CLI read. Used by that module and by
# scripts\restart-vscode.ps1. See docs/known-issues.md ("VS Code fantasma"). From SSH or a Windows service the windows of
# another session are not visible: the state only makes sense on the person's desktop.
param(
    [ValidateSet("Status", "Show", "Restart")]
    [string]$Action = "Status",
    [string]$Exe = "",
    [switch]$Force,
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { $null = $_ }

function Out-Json($obj) { Write-Output (ConvertTo-Json -InputObject $obj -Depth 5 -Compress); exit 0 }

Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class VsWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);

  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  public static string Cls(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  public static bool Cloaked(IntPtr h) { int v; return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; }  // DWMWA_CLOAKED

  /** Top-level windows with a title of the given processes (hidden ones included). */
  public static List<IntPtr> Of(uint[] pids) {
    var set = new HashSet<uint>(pids); var list = new List<IntPtr>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (set.Contains(p) && Cls(h) == "Chrome_WidgetWin_1" && Title(h).Length > 0) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  /**
   * Asks for the front WITHOUT AttachThreadInput: on 2026-11-29 the version with AttachThreadInput + BringWindowToTop +
   * ShowWindow, applied to a VS Code that was already in front, left it invisible and ended in a ghost VS Code.
   * If Windows does not grant the front, the window flashes in the taskbar; it is already visible and on screen.
   */
  public static void Front(IntPtr h) {
    if (GetForegroundWindow() == h) return;
    SetForegroundWindow(h);
  }
}
"@

# Virtual screen (every monitor together): SM_X/Y/CX/CYVIRTUALSCREEN.
function Get-VirtualScreen {
    $x = [VsWin]::GetSystemMetrics(76); $y = [VsWin]::GetSystemMetrics(77)
    return @{ x = $x; y = $y; w = [VsWin]::GetSystemMetrics(78); h = [VsWin]::GetSystemMetrics(79) }
}

function Get-CodeProcess {
    $all = @(Get-Process -Name Code -ErrorAction SilentlyContinue)
    if ($Exe -and $all.Count) {
        $mine = @($all | Where-Object { try { $_.Path -and ($_.Path -ieq $Exe) } catch { $false } })
        if ($mine.Count) { return , $mine }
    }
    return , $all
}

function Get-VsState {
    $procs = Get-CodeProcess
    $screen = Get-VirtualScreen
    $wins = @()
    if ($procs.Count) {
        $pids = [uint32[]]@($procs | ForEach-Object { [uint32]$_.Id })
        foreach ($h in [VsWin]::Of($pids)) {
            $r = New-Object VsWin+RECT
            [void][VsWin]::GetWindowRect($h, [ref]$r)
            $p = [uint32]0; [void][VsWin]::GetWindowThreadProcessId($h, [ref]$p)
            # Off-screen: fewer than 50 px of the window fall inside the virtual screen (any monitor).
            $ix = [Math]::Min($r.R, $screen.x + $screen.w) - [Math]::Max($r.L, $screen.x)
            $iy = [Math]::Min($r.B, $screen.y + $screen.h) - [Math]::Max($r.T, $screen.y)
            $iconic = [VsWin]::IsIconic($h)
            $wins += @{
                hwnd = $h.ToInt64(); pid = [int]$p; titulo = [VsWin]::Title($h)
                visible = [VsWin]::IsWindowVisible($h); minimizada = $iconic; cloaked = [VsWin]::Cloaked($h)
                fuera_pantalla = (-not $iconic) -and ($ix -lt 50 -or $iy -lt 50)
                rect = @($r.L, $r.T, $r.R, $r.B)
            }
        }
    }
    return @{ ok = $true; procesos = $procs.Count; ventanas = @($wins); pantalla = $screen }
}

function Test-Healthy($w) { return $w.visible -and -not $w.minimizada -and -not $w.cloaked -and -not $w.fuera_pantalla }

if ($Action -eq "Status") { Out-Json (Get-VsState) }

if ($Action -eq "Show") {
    $st = Get-VsState
    if ($st.ventanas.Count -eq 0) { $st.ok = $false; $st.reason = $(if ($st.procesos) { "sin_ventanas" } else { "sin_vscode" }); Out-Json $st }
    # A healthy window is not touched (see VsWin.Front): it is only reported.
    if (@($st.ventanas | Where-Object { Test-Healthy $_ }).Count -gt 0) { $st.hechos = @(); $st.reason = "ya_visible"; Out-Json $st }
    $done = @()
    foreach ($w in $st.ventanas) {
        if ($w.cloaked) { continue }   # another virtual desktop: not moved from here
        $h = [IntPtr]$w.hwnd
        if (-not $w.visible) { [void][VsWin]::ShowWindow($h, 5); $done += "mostrada" }          # SW_SHOW
        if ($w.minimizada) { [void][VsWin]::ShowWindow($h, 9); $done += "restaurada" }         # SW_RESTORE
        if ($w.fuera_pantalla) {
            # To the corner of the primary monitor, with a size that fits. SWP_NOZORDER | SWP_NOACTIVATE.
            $cx = [Math]::Min($w.rect[2] - $w.rect[0], [VsWin]::GetSystemMetrics(0) - 80)
            $cy = [Math]::Min($w.rect[3] - $w.rect[1], [VsWin]::GetSystemMetrics(1) - 80)
            if ($cx -lt 400) { $cx = 1200 }; if ($cy -lt 300) { $cy = 800 }
            [void][VsWin]::SetWindowPos($h, [IntPtr]::Zero, 40, 40, $cx, $cy, 0x0014); $done += "movida"
        }
    }
    [VsWin]::Front([IntPtr]$st.ventanas[0].hwnd)
    Start-Sleep -Milliseconds 400
    $after = Get-VsState
    $after.hechos = @($done | Select-Object -Unique)
    $after.ok = @($after.ventanas | Where-Object { Test-Healthy $_ }).Count -gt 0
    if (-not $after.ok) { $after.reason = $(if (@($after.ventanas | Where-Object { $_.cloaked }).Count) { "otro_escritorio" } else { "sigue_oculta" }) }
    Out-Json $after
}

# Is this process elevated (administrator)? Restarting VS Code from an elevated process would open it elevated too.
function Test-Elevated {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return ([Security.Principal.WindowsPrincipal]::new($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# How VS Code is started: "explorer" opens it through explorer.exe, which hands it the normal token of the Windows
# session; "direct" is Start-Process, which inherits the token of this process. Elevated needs explorer.exe to exist.
function Get-StartMode([bool]$Elevated, [bool]$ExplorerRunning) {
    if ($Elevated -and $ExplorerRunning) { return "explorer" }
    return "direct"
}

# Restart
$st = Get-VsState
$healthy = @($st.ventanas | Where-Object { Test-Healthy $_ }).Count
if ($healthy -gt 0 -and -not $Force) { $st.ok = $false; $st.reason = "sana"; Out-Json $st }
$closed = 0
if ($st.procesos -gt 0) {
    $procs = Get-CodeProcess
    $closed = $procs.Count
    $procs | Stop-Process -Force -ErrorAction SilentlyContinue
    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-CodeProcess).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
    $left = (Get-CodeProcess).Count
    if ($left) { Out-Json @{ ok = $false; reason = "no_cerro"; quedan = $left; cerrados = $closed } }
}
if ($NoStart) { Out-Json @{ ok = $true; cerrados = $closed; abierto = $false } }

$path = $Exe
if (-not $path -or -not (Test-Path -LiteralPath $path)) {
    $path = Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code\Code.exe"
    if (-not (Test-Path -LiteralPath $path)) { $cmd = Get-Command code -ErrorAction SilentlyContinue; if ($cmd) { $path = $cmd.Source } else { $path = "" } }
}
if (-not $path) { Out-Json @{ ok = $false; reason = "sin_exe"; cerrados = $closed } }
# Without the VSCODE_*/ELECTRON_* variables a VS Code terminal inherits (otherwise Code.exe starts as an internal process).
Get-ChildItem Env: | Where-Object { $_.Name -match '^(VSCODE_|ELECTRON_)' } | ForEach-Object { Remove-Item "Env:$($_.Name)" }
# If this process is elevated (the panel started from an administrator console), Start-Process would open VS Code as
# "[Administrator]" and with it its terminals and chats. explorer.exe opens it with the normal token of the session.
$elevated = Test-Elevated
$startMode = Get-StartMode $elevated ([bool](Get-Process explorer -ErrorAction SilentlyContinue))
if ($startMode -eq "explorer") { Start-Process -FilePath (Join-Path $env:WINDIR "explorer.exe") -ArgumentList "`"$path`"" }
else { Start-Process -FilePath $path }
# Waits for the new window (VS Code restores the windows and conversations of last time).
$deadline = (Get-Date).AddSeconds(20)
do { Start-Sleep -Milliseconds 700; $now = Get-VsState } while ($now.ventanas.Count -eq 0 -and (Get-Date) -lt $deadline)
$now.cerrados = $closed
$now.abierto = $true
$now.elevado = $elevated
$now.abierto_sin_elevar = ($startMode -eq "explorer")
$now.ok = $now.ventanas.Count -gt 0
if (-not $now.ok) { $now.reason = "sin_ventana_tras_abrir" }
Out-Json $now
