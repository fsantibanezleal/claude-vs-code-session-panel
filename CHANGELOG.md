# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). Versiones: [SemVer](https://semver.org/lang/es/).

## [Unreleased]

### Security

- A POST from another site is refused with 403 before its body is read, even with a valid token: an `Origin` that is not
  the panel's own (including `null`) or a `Sec-Fetch-Site` of `cross-site` or `same-site`. The panel's page, the CLI and
  the tests are unaffected. Tests: `test/server/http-security.test.mjs` (hostile Host 421, cross-site POST 403, missing
  token 403, the CSP and frame headers).
- The verification command of a task with escalation runs without a shell by default (an executable resolved to an
  absolute path plus arguments; `npm` and `npx` run as node plus their CLI script). Shell syntax (`&&`, `|`, `>`, `%VAR%`)
  is refused, before the session is created, with a reason that names the new setting `escalation.shellCommands`
  (default `false`), which turns the system shell back on.

### Added (contracts)

- `packages/contracts` (`@agent-sessions/contracts`): every request and response of the current HTTP API, the public
  config, the event stream, the error envelope and the provider data and interface types as Zod 4 schemas with inferred
  types, an 87-entry route table (method, path, query, body, response with its failure union, auth, feature switch, body
  limit) and `toJsonSchema(id)`. Wire compatible with the current server (names, Spanish values, optionality); the
  multi-provider fields are additive and optional. Its one runtime dependency, `zod` 4.6.7, passed the dependency gate
  (inventory entry in `docs/dependencies.md`). Nothing in `src/` imports it yet and no server or front-end behavior changed.
- Contract tests in `npm test`: the route table against the router (a route missing from the table, or listed and not
  served, fails) and against the real server on the isolated fixture (every route called, every answer validated, every
  served field declared), plus the provider schemas with valid and invalid samples and the JSON Schema export.

### Added (supply chain)

- `scripts/check-supply-chain.mjs` (`npm run check:supply`, part of `npm run verify`): the 16 rules of the dependency
  policy in one tested script with waivers in `deps-policy.json`; `docs/dependencies.md` holds the inventory and the
  rules. The repository is an npm workspace (`apps/*`, `packages/*`, `packages/providers/*`) with a hardened `.npmrc`
  (no install scripts, exact saves, strict engines, 7-day release age) and a `tsconfig.base.json` for the coming TypeScript
  packages.
- CI: every action pinned by commit SHA, read-only token, `npm audit` gates, `npm audit signatures`, PSScriptAnalyzer
  installed by exact version and verified by Authenticode signature, a Linux job, Node 26 reporting, a CycloneDX SBOM on
  tags and OSV-Scanner. Dependabot (weekly, grouped, 7-day cooldown), `SECURITY.md` and `CODEOWNERS`.
- `npm run upstream` (`scripts/upstream-status.mjs`): fetches the original repository and lists, per upstream branch, the
  commits this branch has not taken yet with their files (exit 1 when there is something to review); a hand port ends
  with `git merge -s ours`, so the list is always the work left.

### Fixed

- Supply chain R12: the SBOM component count leaves out the workspace members (`npm sbom` lists them, the registry
  entries of the lockfile do not), so the first package under `packages/` no longer fails the online check.
- Detail view: with zoom or a short window, the pending question and the reply box take at most half of the detail and
  scroll on their own, and the conversation keeps at least `min(160px, 30%)` (upstream 839c96c).
- The elevation probe started `net` by bare name, so a `net.exe` earlier on PATH or in the working folder would run at
  every panel start; it now runs `%SystemRoot%\System32\net.exe` (supply-chain rule R15, 2026-12-02). The agent skill's
  `responder` row and rule 6 name `--expect` and the `changed` answer (port review F9 follow-up).
- The projects history journal (`.historial/AAAA-MM.jsonl`) was named by the UTC month, the last UTC slice left after
  port review F5: it now uses the local month (test/projects/history-journal-local.test.mjs).
- The hands-free tooltip of the Jefe dialog is upstream's again («Escucha siempre y atiende lo que empieza con
  «Jarvis…»); the incognito module's doc says that the fixed Claude folders are resolved with realpath (a junctioned folder
  is followed, only entries named by the session's UUID are reached) (port review F11 and F6, 2026-12-02).
- "Terminar" took the incognito path (neither saved nor archived, and the deletion then refused) for a chat that only had
  the mark in its last prompt: finish now uses the same `incognito` field of the row that the deletion checks (port review
  F8, 2026-12-02).
- Deleting an incognito chat rewrote `history.jsonl` without noticing that Claude Code may have appended a line since it
  was read, and dropped that line. The rewrite checks size and time just before the rename and starts again on the new
  content (five tries, then the file is left as it is and the sweep retries) (port review F4, 2026-12-02).
- `responder` of the CLI (the one Jarvis uses) approved whatever prompt was in line, not the one it had read with
  `pendientes`. It takes `--expect <request id>`, `pendientes` prints each request id, an approval or a choice without
  `--expect` is refused (`falta_expect`), and Jarvis's rules require it; the CLI also refuses a former Jarvis session as it
  does the current one (port review F9, 2026-12-02).
- Cost months and days (the month analysis, `/api/costos`, `/api/flujos/costos`, the Day view's month tab) and the dates of
  the sueltos index were UTC ISO slices: in UTC-3 the last three hours of a month counted in the next one. They use the
  machine's local month and day (port review F5, 2026-12-02).
- The phone page approved, rejected and chose without the id of the request on screen, so a tap after the session moved on
  answered a prompt nobody had seen. Every control now carries the request id and sends it as `expect`, as the desktop page
  does; a stale tap answers "changed" and the page shows the new prompt (port review F1, 2026-12-02).
- "Conversación nueva" in Jarvis forgot the old session but left its process running, and the old id was no longer
  seen as Jarvis, so the global auto-accept approved its next tool calls. The reset now ends the old process first, keeps
  the former ids (at most 20, in `jarvis.json` as `anteriores`) among those never auto-accepted, and an unreadable
  `jarvis.json` counts every session that began with the Jarvis prompt as Jarvis (port review F2, 2026-12-02).
- Incognito deletion removed the transcript and subagents folder of every projects folder that held the session's id after
  checking the mark of one copy only: a copy without the mark in another folder was deleted too. Each copy now goes only
  when its own first prompt carries the mark (an unreadable head keeps it), and the result lists the copies it kept
  (port review F3, 2026-12-02).
- Panel-owned sessions: a message sent while a turn was ending (the CLI queues it and runs it next) left the session
  marked as waiting during that next turn, so an effort change restarted the process mid-turn and the restart never
  finished. The panel counts the queued messages, and a message the CLI folds into the running turn settles as waiting
  after 15 s with no new turn (found while porting upstream db69f00, where the same logic is).
- The CLI marks "(esta sesión)" with `CLAUDE_CODE_SESSION_ID`, the variable Claude Code really exposes
  (`CLAUDE_SESSION_ID` was never set); the old name is still read as a fallback (upstream 0c4c0b8).
- The Day view showed no sessions, tokens or cost for a day more than a week back (it only collected the last 168
  hours, without a word): it covers any day and reads only the transcripts that can hold that day.
- A generated HTML page written straight into a repository or workspace root made every `.json`, `.yml`, `.md`, `.txt`
  and `.csv` of that repository previewable through `/ver/`: a page loads resources only from a folder that holds a
  deliverable (the rule the sibling-deliverables listing already used).
- Dates the panel writes used the UTC day (card and thread dates, story links, the daily summary) or a fixed
  `America/Santiago` time (the scribe's consolidation stamp): all use the machine's local time.
- Smaller review findings (2026-11-30, closed 2026-12-01):
  - A session id was never validated where it enters (registry, transcript names) and went unescaped into a button
    title: non-UUID ids are dropped and every value the button helper places is escaped.
  - A project color pasted through settings import reached `style="..."`: only `#rrggbb` is accepted, on import and on
    read.
  - Any `vscode:` URL in chat text became a link: only `vscode://anthropic.claude-code/` and `vscode://file/`.
  - 20 000 leading `>` crashed the conversation view and long runs of `**` took seconds: quotes nest at most 6 deep and
    bold is bounded.
  - A generated `.md` could make the panel request `/api/...` or `//host/...`: only relative links resolve, under the
    document's folder.
  - "Terminar sesión" archived the session even when its tab did not close: it archives only after a confirmed close
    (or when no tab was open).
  - A registry file left by a dead session read as alive while Windows reused its PID: liveness also compares the
    process creation time Claude Code records (`procStart`), checked in the background and never on a request path.
  - A projects-history commit could take files staged by an earlier failed commit, under the wrong author, and a global
    `commit.gpgsign` made it fail: it commits only its own paths, unsigned.
  - Caches grew for the life of the server and the page: all capped. A VS Code state file vanishing between two calls
    threw. A character split across an 8 MB read became U+FFFD. An edit on a Windows path was labelled with the whole
    path.
- Found by typing every value: a JSON `null` (or number or string) request body made a handler throw a 500 (it is an
  empty body now); a `proyecto.json` holding `null` broke the whole project list; a non-string project, file,
  destination, tags or history hash in a request reached `path.join` or git and threw (it answers `ok: false`); the
  history file list read a rename source the server never sends; finishing a session showed "undefined…" for up to
  12 minutes when the server had restarted and lost the job (it keeps the last known step).
- Chat text could make the panel fetch a remote image (an `<img>` rendered on display, a way to send data to any
  host): remote images are links now and the page forbids remote images (`img-src 'self' data: blob:`).
- A link whose label is inline code rendered as "undefined" in the conversation view.
- A thread name with `../` in a project card's Hilos table made the scribe write its summary outside the project
  folder: such rows are left out and the writer refuses any path outside `hilos/`.
- Search could freeze the whole server (every transcript read synchronously; its time limit only checked after a hit):
  it now reads asynchronously, stops at its deadline before every file and says when it was cut short.
- Attachment cleanup deleted every file older than 30 days in every subfolder of the attachments folder (which can be
  a user-chosen folder): it only removes the panel's own files in session folders.
- A body over a route's size limit reset the connection instead of answering 413; it answers 413 and then closes.
- The secret-file filter (never previewed) also covers app settings with connection strings, `local.settings.json`,
  `settings.local.*`, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, SSH private keys, kube configs, password
  databases, api keys and anything inside a `secret(s)/` folder.
- With null checks on: reading a permission decision threw before `panel.db` existed, and assigning a session threw
  when its project card could not be read.
- A permission request whose summary was missing could make its database insert throw (`undefined` is not a SQLite value).
- Findings of the new checkers fixed rather than silenced: 18 buttons without `type`, callbacks returning values from
  `forEach`, `isNaN` on dates, dead code, an option passed to a function that ignores it, checks of a field that is
  never returned, a script function that shadowed the Hyper-V `Stop-VM` cmdlet, empty catch blocks.

- Approving, answering, sending, closing and opening from the panel created new, empty chats when VS Code had more than
  one window: the scripts saw only one window (`Get-Process` MainWindowHandle) and fell back to a
  `vscode://...open?session=` link, which VS Code hands to the last active window. Sessions are now found by their tab in
  every window (EnumWindows + UI Automation) and selected without a link; a link is only sent after the owner window
  (from VS Code's `storage.json` and workspace files) is verified in front, and never blind. The browser no longer
  opens session links itself.
- Auto-accept did not work: it now triggers on the live registry (`status: waiting`, `waitingFor: permission prompt`),
  retries with backoff, verifies every approval, shows outcomes, restores the tab you had selected, and never asks for
  confirmation.
- A panel approval is bound to the request you reviewed (`expect`): refused when the session moved on to another prompt.
- Clicks land on target on scaled displays (the automation is DPI aware).
- VS Code was reopened as "[Administrator]" after "Reiniciar VS Code" when the panel ran elevated (started from an
  administrator console, for example a terminal of an elevated VS Code): `Start-Process` inherited the elevation and the
  cycle repeated. `vscode-rescue.ps1` now opens VS Code through `explorer.exe` (the normal token of the session) when
  it is elevated, `panel.ps1 Start/Restart` from an elevated console starts the panel through the scheduled task
  (RunLevel Limited), and the panel warns at startup and in `/api/diagnostico` (`elevated`). One case stays open: with
  the panel elevated and VS Code closed, opening a chat from the panel can still start VS Code elevated (known issues)
  (upstream 302baab, 5bc38ec).

### Changed

- `scripts/restart-vscode.ps1` uses the same logic as the button, adds `-Mostrar`, and no longer restarts when a
  healthy window exists (it looked at `MainWindowHandle` only, which does not see hidden windows). "Traer al frente"
  never touches a healthy window and does not use `AttachThreadInput`: forcing the front on a VS Code that was
  already in front left it invisible and ended as a ghost (known issues, hypothesis 3) (upstream 0c4c0b8).
- Layered layout with English file names: `src/server`, `src/sessions` (the old 906-line core split by concern),
  `src/activity`, `src/projects`, `src/automation`, `src/integrations`, `src/cli`, `src/web` (front end), tests per
  area; exported backend identifiers in English. HTTP API, JSON payloads and on-disk formats unchanged.
- One long-lived UI Automation worker (`src/automation/powershell/worker.ps1` + `VsCodeUi.psm1`) replaces the four
  scripts that each spawned PowerShell and recompiled C# per click; one queue, per-request timeout and restart.
- "Terminar" closes the VS Code tab at once and saves in the background: the scribe summarizes the thread and then
  consolidates the project card. A project's main session (no thread) goes straight into the card, a session with no
  project only closes. A failed save leaves the session closed, shows the error and "Terminar" can be repeated (it only
  saves). The session is archived only after a confirmed close. The card change is committed as `consolidar_ficha`
  (upstream 17e6b00).

### Added

- **Jefe: one message picks the project and the thread** (`src/projects/router.mjs`, `routes/jefe.mjs`, `web/js/jefe.js`,
  `jefe-dialog.js`; off by default, `jefe.enabled`): a free message becomes a decision (follow a thread, new thread,
  resume the project, new project, loose chat) made by one isolated Haiku query like the scribe's, validated against the
  projects that exist, with a fallback by hints when the model fails; the panel launches the panel session with the
  usual first message and opens it, or shows 2 or 3 options when it doubts, and never creates a project on its own. It
  can also write to an open chat instead of launching one (it always asks when that chat is working) and split a message
  into several tasks that are confirmed together. Planning functions live in one module that imports nothing
  browser-specific, so the CLI loads it in Node. The phone home gets the same box when it is on (upstream feat/jefe
  0831575, 474a8da)
- **CLI actions on the running panel** (`src/cli/actions.mjs`): `pendientes`, `responder`, `enviar`, `archivar`, `hilo`,
  `nueva` and `derivar`, with the panel's write token and only on 127.0.0.1. Added here: `responder` refuses the
  permission of the session that asks and every permission of Jarvis (`self_approval`) (upstream feat/jefe f32245e)
- **Jarvis: a panel session that runs the panel** (`src/projects/jarvis.mjs`, `routes/jarvis.mjs`; off by default,
  `jarvis.enabled`): Sonnet, kept alive between messages, its id in `<data>/jarvis.json`, the read commands of our CLI
  allowed from the start (`reglas` of `manager.create`), everything that acts through the normal permission prompt.
  Added here: it is never auto-accepted (neither its flag nor the global switch reach it, and the page cannot turn it on,
  remember a permission or pick an approving mode for it); the links it leaves (`/?chat=<id>`) open the conversation on
  the PC and on the phone (upstream feat/jefe 168db17)
- **Voice with Jarvis on the PC** (`web/js/voice.js`, `voice-pc.js`; off by default, `voice.enabled`, which needs
  Jarvis): push to talk with the microphone button or Alt+J, hands-free with the wake word "Jarvis", spoken replies with a
  speed control. The browser's dictation sends the audio to Google (Chrome) or Microsoft (Edge): the settings dialog and
  the user guide say so. Added here: hands-free is a second switch with a
  visible bubble, answering permissions and questions by voice is a setting of its own (`voice.approvals`) and the answer
  carries the request id it was asked about (the server refuses it with `changed` otherwise, and from the phone or for a
  session that is not Jarvis), and the phone page carries no voice. The ported branch head is 0e4d190; the branch is
  not merged upstream and may still change (upstream feat/jefe 61ce1ed, 0e4d190)
- **Panel on the phone, on the home Wi-Fi** (`src/server/lan.mjs`, `routes/lan.mjs`, `qr.mjs`): an optional second
  server on the PC's private address (same port), off by default and switched on from Ajustes > Celular (state in
  `<data>/lan.json`, no restart). Every request from the network, reads included, needs a paired device: a one-use code
  that expires in 5 minutes, shown as a QR, gives the phone an `HttpOnly` `SameSite=Strict` cookie for 90 days (only the
  hash of its secret is stored; revocable). The `Host` must be that address and port; `/api/lan/*` only answers from the
  PC. The QR encoder has no dependencies. Added here over upstream: the pairing exchange is rate limited per remote
  address (5 a minute) and a used, an expired and an unknown code get the same refusal, the server never binds a
  public, loopback or wildcard address even if `lan.json` names one, every answer carries the frame, content type and
  referrer headers and a CSP, an error in a route is a generic 500 (the detail goes to the log), switching off cuts the
  open connections, a malformed cookie is a 401 and not a 500, and a missing or corrupt `lan.json` means off (upstream
  7a36f80).
- **The phone version at `/m`** (`src/web/mobile.html`, `js/mobile.js`, `css/mobile.css`): a front end of its own for one
  hand, under the page CSP (no inline script). Inicio is an inbox of what needs you (approve or reject with the command
  in view and a risk warning, one button per option of a question, quick replies), then what is working and your turn;
  Chats read like a messaging app (folded tool steps, older messages on demand, the pending request above the reply box,
  a draft per chat, info sheet with the generated files); Proyectos with Pasos, Hilos, Chats and Ficha, Retomar and
  Seguir este hilo; a new session through the panel CLI with task-type cards; search; and a menu with VS Code status,
  bring to front, restart and the full version. A paired phone that opens `/` goes to `/m` (`?completo=1` keeps the
  desktop version); the PC is never redirected. The search hits mark the person's own messages with "Tú:" (upstream
  tested for a role that the server never sends) (upstream 4f7affb, 5a8933f, dde0495).
- **Shared prompts** (`src/web/js/prompts.js`): the prompts of Retomar, Seguir hilo, Nuevo hilo, Consolidar and Condensar
  live in one module that the desktop dialogs and the phone page both use (upstream 5a8933f).
- Smoke gate: probes that the phone access is off and nothing listens beyond `127.0.0.1`, and a headless-browser run of
  `/m` and of the Celular settings tab (upstream 7a36f80).
- **Seguir desde la ficha inherits the attributes** (`src/projects/inheritance.mjs`): the new session gets the note and
  its kind, pinned, auto-accept, own title and the project and thread of the previous one (with the scribe seeded). The
  panel registers the inheritance (`POST /api/herencia`, `<data>/herencias.json`, which survives a restart) and
  recognises the child by "Continúa la sesión <8>" in its first message. It expires after 2 hours; a child that cannot
  be written yet (database busy) is retried (upstream 302baab).
- **Errors and what was tried**: the scribe keeps in each thread the section "Errores y lo que se probó (no repetir)"
  (the literal error, the attempt, the result and what to do; it includes the person's corrections) and in the card
  "No repetir" (up to 6 lessons of the project). The prompts of new chats ask to review them before proposing
  (upstream 302baab).
- **The scribe learns rules and errors from the project chats** (`src/projects/learnings.mjs`; upstream 38a6927): about
  every 40 KB of a chat (or when it closes) it reads what is new and adds the main session's errors to "No repetir" in
  the card and the rules the person said explicitly ("siempre…", "no toques…", "usa X") to "## Reglas aprendidas" in
  `instrucciones.md`. Lines are only added (deduplicated, dated, with the chat), the hand-written text never changes, a
  malformed model answer writes nothing, and each pass is one commit with actor `escriba`. "Terminar" runs a last pass
  after saving; a failure there does not fail it (upstream 38a6927).
- **Proponer instructions** (`POST /api/flujos/instrucciones/proponer` and a button in the instructions editor): the
  scribe drafts `instrucciones.md` from the card, the latest threads and the current text; it is saved only when the
  person presses Guardar (upstream 38a6927).
- **Projects v2** (what is useful of Claude Code Projects, without the cloud; upstream 03d684c, 302baab, a7bf41e):
  - **Threads by state** (`src/projects/thread-states.mjs`): Te espera, Trabajando, Listo para revisión (open PR),
    Aterrizando (approved PR), Quieto and Resuelto. Computed from the state of the thread's chats and the PRs they cite
    (`integrations/git.mjs` `prInfo`, read only). The project list shows the counts and a red dot with the threads that
    wait for you.
  - **Resolve / reopen** a thread by hand (`proyecto.json` `hilos.<hilo>.resuelto|reabierto`). A thread also resolves
    by itself when all its PRs complete (with no open chat), when the card says closed, or after 7 days without
    activity; if one of its chats works again it leaves Resuelto. The resolved ones are folded.
  - **Next steps with a play button**: each step of the card opens "Nuevo hilo" with name and goal already set.
  - **Project instructions** (`<project>/instrucciones.md`, up to 16 000 characters): fixed rules apart from the state.
    The scribe only adds to "Reglas aprendidas" (upstream 38a6927); the prompts of Retomar, Seguir hilo, Nuevo hilo and "Seguir desde la ficha" cite
    them. With history and restore. Writes are refused outside the project folder, like every other project write.
  - **Usage of the month per project and thread** (`GET /api/flujos/costos?mes=`): cost equivalent to the API,
    messages, USD per message and re-cache. A pill in the list and a card in the detail.
  - **Alerts per project** (`proyecto.json` `avisos`): like the browser's, also every time a chat ends, or only when it
    needs you. Archived projects do not alert. `GET /api/flujos/avisos`; the browser notifications need no inline script.
  - **Archive a project** (`proyecto.json` `archivado`): it leaves the list (chip "Archivados") and its alerts go silent.
  - **Default profile of the project** (`proyecto.json` `perfil`): wins over the suggestion by words when opening the
    project's chats ("Nueva CLI" applies it; in VS Code it says which `/model` and `/effort` to set).
  - `POST /api/flujos/hilo/estado`, `POST /api/flujos/ajustes`, `POST /api/flujos/instrucciones`; the PRs of the
    sessions keep their URL. The Hilos por estado and Chats del proyecto cards are twice as wide when two columns fit.

- **Loose chats** (`src/projects/unassigned.mjs`): the special project `sueltos` receives the chats no project took (not by
  assignment, name, story or origin session). When the scribe has no thread to summarize it writes one line per chat
  (topic and summary, with Haiku) in `sueltos/hilos/indice.md` and rebuilds the card as a map: chats grouped by topic and
  groups that look like a project (grouped by repo when the model fails). The first time it also seeds the old chats
  without a project. Assigning a chat to a project takes it out of the index by itself. State in `.sueltos.json` of the
  projects folder (kept out of the history). The Projects view lists every chat of the index, titled by topic, with the
  summary on hover and a scrollable list; the card is rewritten in the same commit as the index, with the last topic map
  (pruned of the chats that left, new ones under "Sin agrupar") or a by-repo map until the first topic map arrives
  (upstream 4cac045, 1dab2d1).
- **Incognito chats** (`src/sessions/incognito.mjs`, `src/web/js/incognito.js`): an "Incógnito" button in the top bar (VS
  Code or the panel's CLI); the mark is `[incognito]` at the start of the first message. They show while alive, so they
  can be answered, but never enter a project, "sueltos", the scribe or a thread, and "Terminar" only closes and deletes
  them. Once closed (no live process, not owned by the panel, two minutes without activity) the sweep deletes their
  transcript and subagents, `debug/`, `file-history/`, `session-env/`, `todos/`, their lines of `history.jsonl`, the
  panel's attachments folder and their rows in `panel.db` (upstream 4cac045, fcb73e8).
  - The deletion is fenced, because it removes files the panel did not write: the session must be marked incognito,
    closed and not panel-owned (checked again at the moment of deleting, whoever asks); the id must be a UUID; every path
    is a direct child, named by that id, of one of the folders above; a symlink or junction is removed as a link and
    never followed; `history.jsonl` is rewritten through a temporary file in its folder and renamed over it; the
    transcript, which is what lets the next sweep find the session again, goes last and only when everything else could
    be removed. The assignment route refuses an incognito chat (`reason: "incognito"`).
  - The Chrome-style hat-and-glasses icon marks the button, the dialog and the badge of an incognito row
    (upstream 387983f).
- **Panel-owned sessions** (server side; the front end follows): every session has an owner, VS Code (a tab driven
  through UI Automation) or the panel (`claude -p` driven over stdin/stdout, no focus and no UI Automation). The usual
  routes (send, answer, close, pending, the inbox) look at the owner and branch; the panel answers permissions, questions
  (also several, also multi-select) and plans, interrupts, changes model and mode in the middle of a session, and asks
  "do not ask again" with rules that last the whole conversation (replayed with `--allowedTools`).
  - New routes: `POST /api/sesiones/nueva`, `/<id>/permiso`, `/<id>/interrumpir`, `/<id>/motor`, `/<id>/al-panel`,
    `/<id>/a-vscode`, `/<id>/tarea` and `GET /api/sesiones/<id>/vivo` (Server-Sent Events). Rows carry `motor`,
    `panel` and `dos_duenos`; a session alive in another process (a terminal, another panel) is marked `otro`.
  - The process sleeps after `cliSessions.idleMinutes` (15) without use and the next message resumes it with
    `--resume`; the registry is the `panel_cli_sesiones` table of `panel.db`, so restarting the panel only cuts a turn in
    progress. Switch: `cliSessions.enabled` or `PANEL_CLI_SESSIONS=0`; off, everything works as before. At start the
    panel warns when the installed CLI is not the tested one (2.1.287).
  - `src/panel-cli/manager.mjs` (processes, protocol, registry), `engine.mjs` (owner and state), `escalation.mjs`; tests
    against a fake CLI (`test/fixtures/fake-claude.mjs`).
  - Here, beyond upstream: an answer to a panel session is bound to the request the person reviewed (`expect`, refused
    with `changed`; `/permiso` refuses a request that is not pending), a panel session auto-accepts under its own flag or
    the global switch and lists its approvals with the others, `SIGINT`, `SIGTERM`, `SIGBREAK` and any other exit kill
    every `claude -p` the server started, and finishing a panel session releases it first (upstream db69f00).
- **The right model per task**: per-session effort (`--effort`; changing it relaunches the process when the turn ends,
  queued messages are not lost, and on Opus 5.5 and Sonnet 5.5 it keeps the cache), and **verifiable tasks with
  escalation** (`src/panel-cli/escalation.mjs`): a verification command runs when each turn ends; a failure sends Claude
  the output and goes up one rung, first the effort and last the model (Sonnet to Opus). `POST /api/sesiones/<id>/tarea
  { accion: detener | reanudar }` (upstream db69f00).
- **Cost and cache** (`src/activity/costs.mjs`): per-session cache state in `GET /api/sesiones` (`cache`: valid or
  expired, what coming back costs, what each message costs, a context-size warning from 250k and 400k, and when to
  follow from the card), `context_tokens` on the row, and `GET /api/costos?mes=YYYY-MM` (where the month's cost goes, cache
  re-writes after pauses, cost by context size, by day and model, the most expensive sessions, and by main model the
  share of prompts that correct Claude, a rough quality signal). `cacheTtlMinutes` sets the cache lifetime (60;
  `PANEL_CACHE_TTL_MIN`) (upstream db69f00).
- **Panel-owned sessions in the page** (`src/web/js/panel-cli.js`): the "Nueva CLI" button and dialog (folder, first
  message, task type, model, effort, mode and an optional verification command), "Pasar a CLI" / "Pasar a VS Code" /
  "Continuar con CLI", interrupt, model, effort and mode selectors, the verifiable-task box (attempts, history,
  "Reanudar" and "Detener verificación"), the **CLI**, "otro proceso" and "dos dueños" marks, the pending request of a
  panel session answered in place (approve, reject, "approve and do not ask again", a plan, questions with several
  options or several questions) and a live stream that reloads the row as the process reports. Every answer carries the
  id of the request the person reviewed. The setting "Abrir los chats de Proyectos con el CLI" sends the chats of
  Projects to "Nueva" instead of a VS Code tab. With `cliSessions.enabled` off the page shows none of it (the
  "Nueva CLI" button stays hidden and the "otro proceso" notice is off too) (upstream db69f00).
- **Task profiles** (`src/web/js/profiles.js`): "Nueva CLI" suggests model and effort from the first message (Mecánica:
  Sonnet medium; Consulta: Sonnet low; Implementación: opusplan; Difícil: Opus high; General: Opus medium) and the
  person can override it; a chat opened in VS Code from Projects says which `/model` and `/effort` to type, and a VS Code
  session gets "Subir esfuerzo" (copies `/effort high`) (upstream db69f00).
- **Cost and cache in the page**: "caché vence en N min" and "caché fría" pills in the list, the cache line in the
  detail, the context warning (yellow from 250k, red from 400k) with "Seguir desde la ficha" (CLI or VS Code: finishes the
  session, then opens a new one with the thread's message; it needs a project) and the "Costos del mes" tab of the Day
  dialog (month navigation, where the cost goes, cache writes by pause, cost by context size, by day, by model, by main
  model with corrections, the most expensive sessions). The top bar buttons shrink to their icons on narrow windows
  (upstream db69f00).
- **VS Code** button in the top bar: diagnoses a minimized, hidden, off-screen, other-desktop or "ghost" VS Code and
  offers "Traer al frente" or "Reiniciar VS Code" (with confirmation and a warning for the sessions that are working).
  `src/automation/vscode-rescue.mjs` + `powershell/vscode-rescue.ps1`; routes `GET /api/vscode`,
  `POST /api/vscode/mostrar` and `POST /api/vscode/reiniciar`. Show and restart join the single UI queue (they never
  race an approval or a send) and refuse with `keyboard_disabled` when the keyboard is off (upstream 0c4c0b8).
- Agent CLI: `claude-sessions choques | proyectos | ficha | vscode | terminar | ayuda`, all with `--json` and exit
  codes 0/1/2/3. The command with no subcommand is still the session summary (upstream 0c4c0b8).
- `choques <ruta>` (and `otras` in `GET /api/choques?ruta=&excluir=`): warns when **one** other open session already
  edited that path or repo, without waiting for two (`whoEdits` in `src/activity/clashes.mjs`); also for repos outside
  the workspace roots (upstream 0c4c0b8).
- `skill/SKILL.md` so Claude chats use the CLI (upstream 0c4c0b8).
- `locale` setting (`config.json` or `PANEL_LOCALE`, a BCP 47 tag, default `es-CL`): the format of every number and
  date in the page, the CLI and the conversation view, validated at start (an unsupported tag falls back to `es-CL`).
- Full TypeScript `strict` mode on both type-check projects (noImplicitAny included): every value typed through
  JSDoc, the JSON the server sends mirrored for the page in `src/web/js/api-types.js` and `project-types.js` (the untyped
  `Json` alias is gone); `npm run check` rejects `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error` and JSDoc `any`.
- Quality gates as dev-only tools locked in `package-lock.json`: Biome 2.6.9 (`npm run lint`, `npm run format`),
  TypeScript 7.0.2 `checkJs` for the server and the front end (`npm run typecheck`), PSScriptAnalyzer 1.25.0
  (`npm run lint:ps`), `npm run verify` for all gates; CI runs them.
- The smoke gate loads the page in a headless browser through the DevTools protocol (no dependency) and fails on any
  exception, console error, failed request or HTTP error.
- `src/errors.mjs`: caught values are read safely (a thrown string or null no longer breaks error reporting).
- `ClaudeSessionPanel.cmd` (double-click launcher) and `scripts/shortcut.ps1` (Desktop and Start menu shortcuts).
- Global auto-accept switch (`POST /api/autoaccept`), outcomes (`GET /api/autoaccept`), session reveal
  (`POST /api/sesiones/<id>/abrir`), read-only `GET /api/sesiones/<id>/ubicacion` and `GET /api/automation/snapshot`,
  and `scripts/vscode-ui.ps1` (read-only diagnostics).
- Unit tests for the sessions layer and the automation (window resolution, auto-accept state machine, worker protocol).
- `scripts/bootstrap.ps1`: checks the prerequisites without installing system software (Node >= 22.13, npm, git,
  VS Code, the Claude Code extension against the tested version, the Claude home, the focus shortcut, gh, az with
  azure-devops, the claude CLI for the scribe), writes `config.json` from `config.example.json` when missing
  (`-DataDir`, `-WorkspaceRoots`, `-DeprioritizedRepos`, `-Port`, `-NoScribe`), shows the effective settings and runs
  `npm test`, `npm run check` and `npm run smoke`.
- `scripts/run_local.ps1`: runs the server in the current terminal (nothing outlives it) with per-run `-Port`,
  `-Config`, `-NoScribe`, `-NoKeyboard`, `-TempDir` and `-Open`; `smoke` mode runs the smoke gate.
- `scripts/smoke.mjs` (`npm run smoke`, also in CI): end-to-end gate on a generated, isolated Claude home: page and
  token, every static asset, the read API, one write, adversarial input (Host, token, JSON, body size, traversal,
  methods, URL allowlist, keyboard switch) and the CLI.
- `panel.ps1 -Action Keybinding`: adds only the VS Code focus shortcut.
- `docs/scripts.md`: every script, its options and what it changes outside the checkout.

## [0.1.0] - 2026-11-26

Primera versión pública, **beta**. Probada en Windows 11 limpio con la extensión Claude Code 2.1.332.
Antes vivía dentro de un repo de gestión personal.

### Agregado

- Configuración única (`config.json` + variables `PANEL_*`), con `config.example.json` y `/api/diagnostico`.
- Raíces de trabajo configurables o deducidas solas de las carpetas de trabajo de las sesiones (`src/workspace.mjs`).
- Estado de PR de GitHub con `gh`, además de Azure DevOps.
- `scripts/panel.ps1`: Init, Start, Open, Stop, Restart, Status, Install y Uninstall; verifica la versión de Node,
  rota logs y admite varios perfiles (un `config.json` y un puerto por perfil).
- `npm run check`: sintaxis y bloqueo de correos, rutas personales, tokens y palabras prohibidas locales.
- CI en GitHub Actions (Windows, Node 22 y 24): tests, check y análisis de los `.ps1`.
- Mensajes claros si el puerto está ocupado o el `config.json` es inválido, y apagado limpio.

### Cambiado

- Azure DevOps pasa a ser opcional (`azureDevOps.org`); cada PR se consulta con la organización de su enlace.
- Las llamadas a `az` van sin shell (antes, `az` con una cadena de comando).
- El cliente de work items ya no depende de otro paquete: usa `az boards work-item show` directamente.
- Las familias de etiquetas de Proyectos (`tags.types`, `tags.groups`) y las palabras ignoradas al sugerir proyecto
  salen de la configuración.
- El perfil «lab» deja de ser un caso especial: cualquier perfil es otro `config.json`.

### Corregido

- `aprobar.ps1`, `enviar.ps1`, `cerrar_pestana.ps1` y `toast.ps1` se guardan con BOM UTF-8: Windows PowerShell 5.1
  los leía como ANSI y el patrón `S[ií]` nunca reconocía el botón «Sí» de VS Code en español.

Encontrado al probar desde cero en una VM con Windows 11 limpio (`scripts/dev/test-vm.ps1`, `docs/prueba-desde-cero.md`):

- `panel.ps1 -Action Install` registraba la tarea con `$env:USERDOMAIN\$env:USERNAME`, que no siempre corresponde a la
  cuenta real («No mapping between account names and security IDs»). Ahora usa la identidad real del usuario.
- Responder preguntas con opciones (AskUserQuestion) desde el panel:
  - si UI Automation lanzaba «Unrecognized error», el script se caía entero (`script_error`);
  - buscaba las opciones en toda la ventana y hacía clic en preguntas ya respondidas del historial (fuera de
    pantalla), así que informaba «Elegido» sin efecto;
  - con un solo resultado, PowerShell 5.1 devuelve el objeto suelto y `.Count` queda vacío, así que encontraba la
    opción y no la pulsaba.
    Ahora busca solo dentro del cuadro de la pregunta abierta, ignora lo que está fuera de pantalla, verifica que la
    pregunta se cerró, reintenta con clics reales y, si no se cierra, responde `not_applied` en vez de decir que funcionó.
- Enviar texto a un chat necesita el atajo `Ctrl+Alt+Shift+F9 → claude-vscode.focus`, que nadie creaba (`not_confirmed`).
  `panel.ps1 -Action Install`/`Init` lo agrega a `keybindings.json` con respaldo.
- Los scripts lanzaban un enlace `vscode://` (un `Code.exe` nuevo) cada ~1 s mientras no encontraban la pestaña; ahora como
  máximo 3 por acción. Nuevo `scripts/reiniciar-vscode.ps1` para el VS Code «fantasma» (ver `docs/problemas-conocidos.md`).
- Abrir un chat nuevo con prompt desde el panel no lo enviaba si VS Code no tenía una carpeta abierta (el título de la
  ventana no trae la carpeta). El patrón del título ahora la acepta opcional.
- `/api/choques` no reportaba dos sesiones editando el mismo archivo si estaba fuera de las raíces de trabajo (sesiones
  iniciadas en la carpeta de usuario). Ahora el choque por archivo se reporta siempre, y las raíces también se aprenden
  de la carpeta de cada transcripción.
- El escribano no encontraba el CLI `claude` en equipos que solo tienen la extensión de VS Code: ahora usa también el
  binario que trae la extensión. `/api/diagnostico` informa `scribe_cli` y `scribe_cli_found`.
