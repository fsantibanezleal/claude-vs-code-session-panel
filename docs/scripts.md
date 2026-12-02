# Scripts: set up, run, validate

The PowerShell scripts work in Windows PowerShell 5.1 and PowerShell 7; run them from the repository root with
`powershell -ExecutionPolicy Bypass -File scripts\<name>.ps1`.

| Script                                | What it does                                                                                                                                                                                                                                                                                                                  | Changes outside the checkout                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `ClaudeSessionPanel.cmd` (repo root)  | Double-click launcher: `open` (default: start if needed, then open the browser), `status`, `stop`, `restart`, `foreground`, `shortcut`, `unshortcut`.                                                                                                                                                                         | Starts the panel in its own process.                                                                     |
| `scripts/shortcut.ps1`                | Creates or removes "Claude Session Panel" shortcuts (Desktop and Start menu) to the launcher, minimized.                                                                                                                                                                                                                      | Two `.lnk` files. Nothing in Startup.                                                                    |
| `scripts/bootstrap.ps1`               | Checks the prerequisites (never installs system software), writes `config.json` when there is none, validates the checkout (`npm test`, `npm run check`, `npm run smoke`).                                                                                                                                                    | Creates `config.json` only if missing; with `-FocusKeybinding`, one VS Code shortcut (backup first).     |
| `scripts/panel.ps1`                   | Background lifecycle: `Init`, `Start`, `Open`, `Stop`, `Restart`, `Status`, `Install`, `Uninstall`, `Keybinding`.                                                                                                                                                                                                             | `Install` registers a logon scheduled task; `Init`, `Install` and `Keybinding` add the VS Code shortcut. |
| `scripts/run_local.ps1`               | Runs the server in the current terminal; Ctrl+C stops it. `smoke` mode runs the smoke gate.                                                                                                                                                                                                                                   | The panel's data folder (as configured).                                                                 |
| `scripts/smoke.mjs` (`npm run smoke`) | End-to-end gate on a generated, isolated Claude home and data folder (below).                                                                                                                                                                                                                                                 | None: one temporary folder, deleted at the end.                                                          |
| `scripts/check.mjs` (`npm run check`) | Syntax of every module; no e-mails, personal paths, tokens or locally forbidden words in tracked files.                                                                                                                                                                                                                       | None.                                                                                                    |
| `scripts/vscode-ui.ps1`               | Read-only diagnostics of the UI automation: `snapshot` (every VS Code window, its tabs, visible permission dialogs) and `locate` (where a session is and what an action would do). Run with `powershell -STA`.                                                                                                                | None (nothing is clicked or opened).                                                                     |
| `scripts/restart-vscode.ps1`          | Rescues a hidden or "ghost" VS Code (live processes, no window; see `known-issues.md`): restarts it, only when no healthy window exists unless `-Force`; `-Mostrar` only brings the windows into view. Same logic as the panel's VS Code button and `claude-sessions vscode` (`src/automation/powershell/vscode-rescue.ps1`). | Stops and restarts VS Code (nothing with `-Mostrar`).                                                    |
| `scripts/dev/test-vm.ps1`             | Builds a clean Windows 11 VirtualBox VM for from-scratch tests (see `clean-install-test.md`).                                                                                                                                                                                                                                 | A VirtualBox VM.                                                                                         |

## First time

```powershell
git clone https://github.com/JosephFloresA/claude-vs-code-session-panel.git
cd claude-vs-code-session-panel
powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1 -FocusKeybinding
ClaudeSessionPanel.cmd shortcut
```

Then open the panel from the "Claude Session Panel" shortcut (Desktop or Start menu), or double-click
`ClaudeSessionPanel.cmd`. The panel runs in its own process: closing the browser, a terminal, VS Code or a Claude
session does not stop it. `ClaudeSessionPanel.cmd stop` stops it; `scripts\panel.ps1 -Action Install` also starts it at
every logon.

`bootstrap.ps1` reports each check as OK, WARN (works, with a limitation), MISS (blocks) or INFO (optional integration
absent), and exits 1 when a required tool is missing or a validation step fails. `npm test` takes a few minutes
because the projects-history tests run git for every write; `-SkipTests` skips the validation.

Options that shape a NEW `config.json` (an existing one is never modified):

| Option                        | config.json key          | Use                                                                                            |
| ----------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------- |
| `-Config <path>`              | (file location)          | Another profile; default `%APPDATA%\claude-session-panel\config.json`, or `$env:PANEL_CONFIG`. |
| `-DataDir <path>`             | `dataDir`                | Where the database, attachments and projects live.                                             |
| `-WorkspaceRoots <a>,<b>`     | `workspaceRoots`         | Folders whose direct children are repos. Leave it out to let the panel learn them.             |
| `-DeprioritizedRepos <a>,<b>` | `deprioritizedRepos`     | Control repos that most sessions touch.                                                        |
| `-Port <n>`                   | `port`                   | Another local port.                                                                            |
| `-NoScribe`                   | `scribe.enabled = false` | No automatic `claude -p` thread summaries.                                                     |

## Working on the code

```powershell
powershell -ExecutionPolicy Bypass -File scripts\run_local.ps1 [-Port N] [-Config <path>] [-NoScribe] [-NoKeyboard] [-TempDir <path>] [-Open]
```

| Option            | Effect for this run only                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `-Port N`         | Overrides `PANEL_PORT` and the config port.                                                              |
| `-Config <path>`  | Sets `PANEL_CONFIG`.                                                                                     |
| `-NoScribe`       | `PANEL_SCRIBE=0`: the scribe does not call `claude -p`.                                                  |
| `-NoKeyboard`     | `PANEL_KEYBOARD=0`: read-only panel; no send, approve, close, open or auto-accept through UI Automation. |
| `-TempDir <path>` | `TEMP`/`TMP` for the server and its UI worker (automation log).                                          |
| `-Open`           | Opens the browser once `/health` answers (bounded 15 s wait).                                            |

If the panel already answers on that port, `run_local.ps1` says so and exits.

## Quality gates

The dev tools are dev-only dependencies with exact versions in `package-lock.json` (`npm ci` installs them; nothing is
added at runtime): Biome 2.6.9 (lint and format for JavaScript, JSON, CSS and Markdown), TypeScript 7.0.2 (type check
of the plain JavaScript through JSDoc, `checkJs`, nothing emitted) with `@types/node` 22.20.7, and PSScriptAnalyzer 1.25.0
for PowerShell (installed per user: `Install-Module PSScriptAnalyzer -Scope CurrentUser`). The reasons and the
measurements behind the choice are in the project's research note of 2026-12-01.

| Command                | What it checks                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`         | `biome check .`: lint rules (recommended preset) and formatting, no writes. Exceptions with their reasons are in `biome.jsonc`.  |
| `npm run format`       | `biome check --write .`: formats and applies the safe fixes.                                                                     |
| `npm run typecheck`    | `tsc -p tsconfig.json` (server, scripts, tests: Node types) and `tsc -p src/web/tsconfig.json` (front end: DOM types).           |
| `npm run lint:ps`      | `scripts/lint-ps.ps1`: PSScriptAnalyzer on every `.ps1` and `.psm1` with `PSScriptAnalyzerSettings.psd1`.                        |
| `npm test`             | Unit tests (`node --test`), per area under `test/`.                                                                              |
| `npm run check`        | Syntax of every module; no e-mails, personal paths, tokens or locally forbidden words in tracked files.                          |
| `npm run check:supply` | `scripts/check-supply-chain.mjs --check all --local`: the supply-chain policy (below) without the checks that need the registry. |
| `npm run smoke`        | End-to-end gate (below), including the page in a headless browser.                                                               |
| `npm run verify`       | All of the above, in that order.                                                                                                 |

Both projects run TypeScript in full `strict` mode (noImplicitAny, strictNullChecks and the rest of the family) plus
noImplicitReturns and noFallthroughCasesInSwitch. Types are JSDoc: record shapes are `@typedef`s exported by the module
that builds them; the JSON the server sends has a mirror for the page in `src/web/js/api-types.js` (sessions, detail,
pending requests, auto-accept, Day view, search, git) and `src/web/js/project-types.js` (Projects), each typedef naming
the server function it mirrors, so a change to a payload changes both. `any`, `@ts-ignore`, `@ts-nocheck` and
`@ts-expect-error` are not used. Caught values go through `src/errors.mjs` (`errorMessage`, `errorField`): a `catch`
can receive anything that was thrown.

## Supply-chain check

`scripts/check-supply-chain.mjs --check <rule|all> [--json] [--local] [--root <dir>]` is the one script behind the 16
rules R1 to R16 of [dependencies.md](dependencies.md). It prints one line per finding (`R9 FAIL .github/workflows/ci.yml:18
...`) and exits 0 (every rule passed, was waived or was skipped), 1 (a rule failed) or 2 (a prerequisite is missing: no
network for `npm audit`, an unknown rule), never a pass without the evidence.

| Option                   | Meaning                                                                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--check R3,R9` or `all` | The rules to run (default `all`).                                                                                                                                                                            |
| `--local`                | Skip what needs the registry or runs npm: lockfile drift (R4), release age (R6), `npm audit` (R7), `npm audit signatures` (R8), the SBOM count (R12). `npm run check:supply` uses it; CI runs `--check all`. |
| `--json`                 | Print `{ exit, results: [{ rule, status, file, line, message }] }`.                                                                                                                                          |
| `--root <dir>`           | Another repository folder (the tests use fixtures).                                                                                                                                                          |
| `--now <iso date>`       | The date waivers and the Node end-of-life window are judged at.                                                                                                                                              |

Waivers and the install-script allowlist are in `deps-policy.json` (schema in [dependencies.md](dependencies.md#deps-policyjson)).
Checks that need the GitHub API (branch protection, R16) run only when `GITHUB_TOKEN` is set and otherwise report
"skipped (needs GITHUB_TOKEN)". The tests are `test/scripts/check-supply-chain.test.mjs`: for every rule a fixture
repository that passes and a mutation that fails (a tag-pinned `uses`, a git source in the lockfile, an install script
not allowlisted, a `^` range, an expired waiver, a missing `.npmrc` setting, a `createReadStream` with no `error`
handler, a bare executable name in `spawn`...).

## Before a push

```powershell
npm run verify
```

CI runs the same gates on Windows with Node 22 and 24 (Node 26 reports without blocking until it has a green run; it
installs PSScriptAnalyzer by exact version and verifies its signature), plus a parse of every `.ps1` and `.psm1`, and on
Linux the portable gates with `npm audit`, `npm audit signatures` and `node scripts/check-supply-chain.mjs --check all`.
On a tag it also uploads a CycloneDX SBOM, and `osv.yml` runs OSV-Scanner on the lockfile.

## What the smoke gate covers

`scripts/smoke.mjs` starts `src/server/main.mjs` on a free port with:

- `CLAUDE_CONFIG_DIR` pointing at a generated Claude home holding one live VS Code session (pid = the smoke process)
  and a two-turn transcript;
- `PANEL_CONFIG` pointing at a file that does not exist, `PANEL_DATA_DIR` and `TEMP`/`TMP` inside the same temporary
  folder, and every inherited `PANEL_*` variable dropped;
- the scribe, the keyboard, GitHub and Azure DevOps lookups and the projects git history switched off, and the CLI the
  panel runs for panel-owned sessions pointed at `node` (the real `claude` is never started, not even for its version).

It then checks:

1. `/health`, the page with its per-boot token, and every file in `src/web/js` and `src/web/css` with the right content
   type, plus every relative front-end import and every asset of `index.html` resolving to a served file;
2. the read API on the fixture: config, diagnostics (pointing at the isolated folders), sessions, session detail,
   row, pending request, projects, activity, search, git, permissions, clashes (with the other sessions that edited a
   path), the VS Code state, the month cost analysis (`/api/costos`), the engine and cache fields of the session rows,
   the panel-session settings in config and diagnostics, and the day summary;
3. one real write (`POST /api/sesiones/<id>/meta`) into the isolated database;
4. automation with the keyboard off: `GET /api/autoaccept` reports it unavailable, the global switch is stored, and
   open, locate, snapshot, an approval with a reviewed request id and the VS Code rescue (show, restart) are refused
   with `keyboard_disabled`, and a restart without the explicit confirmation is a 400;
5. adversarial input: a foreign `Host` header (421), POST without or with a wrong token (403, also on the auto-accept
   switch), malformed JSON (400), an oversized body (413 or a closed connection), static and `/ver` path traversal
   (404), a traversal project slug (400 on read, refused on create, nothing written outside the data folder), a
   non-UUID session id (404), a wrong method (405), an unknown path (404), a 5000-character search, a non-`vscode://`
   URL to `/api/abrir` (refused), send with the keyboard off (refused), reveal of a missing file (refused);
   Panel-owned sessions are probed without starting anything: a new session in a missing folder is a 400, a permission
   answer on a VS Code session is a 409, and the live stream is only for panel sessions (404);
6. no 500 and no request over the 10 s timeout across all probes; the page sends a content security policy that
   forbids remote images (`img-src 'self' data: blob:`);
7. `node src/cli/sessions.mjs --json` lists the fixture session and `--help` prints the usage;
8. the front end as a browser runs it (`scripts/lib/browser-check.mjs`): Chrome or Edge (or `PANEL_BROWSER`) headless
   with a throwaway profile, driven through the DevTools protocol with Node's built-in WebSocket. Any uncaught
   exception (a module that fails to load included), console error, failed request or HTTP error fails the gate, and
   the fixture session, the top bar and the VS Code rescue button with its dialog must render. The browser is closed and every process carrying its unique
   profile path is stopped; a profile a closing browser still holds (a managed Edge can keep it locked for a while)
   is swept by a later run.

`node scripts/smoke.mjs --keep` keeps the temporary folder for inspection. The UI worker protocol (start, ping,
non-ASCII round trip, ordering, timeout and restart) is covered by `test/automation/ui-worker.test.mjs`.
