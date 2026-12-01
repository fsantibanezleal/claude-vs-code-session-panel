@echo off
rem ClaudeSessionPanel.cmd - double-click launcher for the Claude session panel (Windows).
rem
rem   ClaudeSessionPanel.cmd              open the panel: starts it in its own background process when it is not
rem                                       running, then opens http://127.0.0.1:<port>/ in the browser
rem   ClaudeSessionPanel.cmd status       is it running?
rem   ClaudeSessionPanel.cmd stop         stop it
rem   ClaudeSessionPanel.cmd restart      stop and start it (after a git pull, for example)
rem   ClaudeSessionPanel.cmd foreground   run it in this window instead (Ctrl+C stops it)
rem   ClaudeSessionPanel.cmd shortcut     create "Claude Session Panel" shortcuts on the Desktop and in the Start menu
rem   ClaudeSessionPanel.cmd unshortcut   remove those shortcuts
rem
rem The panel runs in its own process (scripts\panel.ps1 -Action Start): closing this window, a terminal, VS Code or a
rem Claude session does not stop it. It stops with "stop", when you sign out, or from the Task Manager.
rem Extra arguments go to the script (for example: ClaudeSessionPanel.cmd open -Port 7821).
setlocal
set "ROOT=%~dp0"
set "PS=powershell.exe -NoProfile -ExecutionPolicy Bypass -File"
set "ACTION=%~1"
if "%ACTION%"=="" (set "ACTION=open") else (shift)
set "REST="
:collect
if "%~1"=="" goto run
set "REST=%REST% %1"
shift
goto collect

:run
if /i "%ACTION%"=="open"       %PS% "%ROOT%scripts\panel.ps1" -Action Open %REST% & goto done
if /i "%ACTION%"=="status"     %PS% "%ROOT%scripts\panel.ps1" -Action Status %REST% & goto done_wait
if /i "%ACTION%"=="stop"       %PS% "%ROOT%scripts\panel.ps1" -Action Stop %REST% & goto done_wait
if /i "%ACTION%"=="restart"    %PS% "%ROOT%scripts\panel.ps1" -Action Restart %REST% & goto done
if /i "%ACTION%"=="foreground" %PS% "%ROOT%scripts\run_local.ps1" -Open %REST% & goto done
if /i "%ACTION%"=="shortcut"   %PS% "%ROOT%scripts\shortcut.ps1" -Action Create %REST% & goto done_wait
if /i "%ACTION%"=="unshortcut" %PS% "%ROOT%scripts\shortcut.ps1" -Action Remove %REST% & goto done_wait
echo Unknown action "%ACTION%". Use: open, status, stop, restart, foreground, shortcut, unshortcut.
exit /b 2

:done
rem Keep the window open only when something failed, so the message can be read.
if errorlevel 1 pause
exit /b %errorlevel%

:done_wait
pause
exit /b %errorlevel%
