# Scripts: set up, run, validate

Every script lives in `scripts/` and runs from the repository root. The PowerShell scripts work in Windows
PowerShell 5.1 and PowerShell 7; call them with `powershell -ExecutionPolicy Bypass -File scripts\<name>.ps1`.

| Script | What it does | Changes outside the checkout |
|---|---|---|
| `bootstrap.ps1` | Checks the prerequisites (never installs system software), writes `config.json` when there is none, validates the checkout (`npm test`, `npm run check`, `npm run smoke`). | Creates `config.json` only if missing; with `-FocusKeybinding`, adds one VS Code shortcut (backup first). |
| `run_local.ps1` | Runs the server in the current terminal; Ctrl+C stops it. `smoke` mode runs the smoke gate. | The panel's own data folder (as configured). |
| `smoke.mjs` (`npm run smoke`) | End-to-end gate against a generated, isolated Claude home and data folder (details below). | None: one temporary folder, deleted at the end. |
| `panel.ps1` | Background lifecycle: `Init`, `Start`, `Open`, `Stop`, `Restart`, `Status`, `Install`, `Uninstall`, `Keybinding`. | `Install` registers a logon scheduled task; `Init`, `Install` and `Keybinding` add the VS Code shortcut. |
| `check.mjs` (`npm run check`) | Syntax of every module, and no e-mails, personal paths, tokens or locally forbidden words in tracked files. | None. |
| `reiniciar-vscode.ps1` | Rescues a VS Code with live processes and no window (see `problemas-conocidos.md`). | Stops and restarts VS Code. |
| `dev/test-vm.ps1` | Builds a clean Windows 11 VirtualBox VM for from-scratch tests (see `prueba-desde-cero.md`). | A VirtualBox VM. |

## First time

```powershell
git clone https://github.com/JosephFloresA/claude-vs-code-session-panel.git
cd claude-vs-code-session-panel
powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1 -FocusKeybinding
powershell -ExecutionPolicy Bypass -File scripts\run_local.ps1 -Open
```

`bootstrap.ps1` reports each check as OK, WARN (works, with a limitation), MISS (blocks) or INFO (optional integration
absent). It exits 1 when a required tool is missing or a validation step fails. `npm test` takes several minutes
because the projects-history tests run git for every write; `-SkipTests` skips the validation.

Options that shape a NEW `config.json` (an existing one is never modified):

| Option | config.json key | Use |
|---|---|---|
| `-Config <path>` | (file location) | Another profile; default `%APPDATA%\claude-session-panel\config.json`, or `$env:PANEL_CONFIG`. |
| `-DataDir <path>` | `dataDir` | Where the database, attachments and projects live. |
| `-WorkspaceRoots <a>,<b>` | `workspaceRoots` | Folders whose direct children are repos. Leave it out to let the panel learn them. |
| `-DeprioritizedRepos <a>,<b>` | `deprioritizedRepos` | Control repos that most sessions touch. |
| `-Port <n>` | `port` | Another local port. |
| `-NoScribe` | `scribe.enabled = false` | No automatic `claude -p` thread summaries. |

## Day to day

```powershell
powershell -ExecutionPolicy Bypass -File scripts\run_local.ps1 [-Port N] [-Config <path>] [-NoScribe] [-NoKeyboard] [-TempDir <path>] [-Open]
```

| Option | Effect for this run only |
|---|---|
| `-Port N` | Overrides `PANEL_PORT` and the config port. |
| `-Config <path>` | Sets `PANEL_CONFIG`. |
| `-NoScribe` | `PANEL_SCRIBE=0`: the scribe does not call `claude -p`. |
| `-NoKeyboard` | `PANEL_KEYBOARD=0`: read-only panel; no send, approve, close or auto-accept through UI Automation. |
| `-TempDir <path>` | `TEMP`/`TMP` for the server and its PowerShell helpers (UI Automation payload files and `monitor-aprobar.log`). |
| `-Open` | Opens the browser once `/health` answers (bounded 15 s wait). |

If the panel already answers on that port, `run_local.ps1` says so and exits. To keep it running without a terminal,
use `panel.ps1 -Action Open` (hidden background process) or `panel.ps1 -Action Install` (also at every logon).

## Before a push

```powershell
npm test
npm run check
npm run smoke
```

CI runs the same three steps on Windows with Node 22 and 24, plus a parse of every `.ps1`.

## What the smoke gate covers

`scripts/smoke.mjs` starts `src/dashboard.mjs` on a free port with:

- `CLAUDE_CONFIG_DIR` pointing at a generated Claude home holding one live VS Code session (pid = the smoke process)
  and a two-turn transcript;
- `PANEL_CONFIG` pointing at a file that does not exist, `PANEL_DATA_DIR` and `TEMP`/`TMP` inside the same temporary
  folder, and every inherited `PANEL_*` variable dropped;
- the scribe, the keyboard, GitHub and Azure DevOps lookups and the projects git history switched off.

It then checks:

1. `/health`, the page with its per-boot token, and every file in `src/static/` with the right content type, plus
   every relative front-end import resolving to a file;
2. the read API on the fixture: config, diagnostics (pointing at the isolated folders), sessions, session detail,
   row, pending request, projects, activity, search, git, permissions, clashes and the day summary;
3. one real write (`POST /api/sesiones/<id>/meta`) into the isolated database;
4. adversarial input: a foreign `Host` header (421), POST without or with a wrong token (403), malformed JSON (400), an
   oversized body (413 or a closed connection), static and `/ver` path traversal (404), a traversal project slug (400
   on read, refused on create, nothing written outside the data folder), a non-UUID session id (404), a wrong method
   (405), an unknown path (404), a 5000-character search, a non-`vscode://` URL to `/api/abrir` (refused), send with
   the keyboard off (refused), reveal of a missing file (refused);
5. no 500 and no request over the 10 s timeout across all probes;
6. `node src/cli.mjs --json` lists the fixture session.

`node scripts/smoke.mjs --keep` keeps the temporary folder for inspection.
