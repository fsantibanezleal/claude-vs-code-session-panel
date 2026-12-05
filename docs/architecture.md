# Architecture

One Node process (no npm dependencies) listens on `127.0.0.1`, reads what Claude Code and VS Code already
write on the machine, and serves a plain JavaScript front end (ES modules, no build step). VS Code is driven through
one long-lived Windows PowerShell worker that uses UI Automation. Optionally (Ajustes > Celular) a second server
listens on the PC's private Wi-Fi address, only for phones paired with a QR code (see [Phone access](#phone-access)).

```mermaid
flowchart LR
  subgraph Machine["The user's machine"]
    CC["Claude Code<br/>~/.claude/sessions/*.json<br/>~/.claude/projects/*/*.jsonl"]
    VS["VS Code<br/>state.vscdb (unread marks)<br/>storage.json (open windows)<br/>~/.claude/ide/*.lock"]
    P["Panel server (Node)<br/>127.0.0.1:7820"]
    DB[("panel.db<br/>SQLite")]
    FL["Projects<br/>ficha.md + hilos/*.md<br/>(local git repo)"]
    W["UI worker<br/>PowerShell STA + UI Automation"]
  end
  B["Browser"] -->|HTTP + per-start token| P
  P -->|reads| CC
  P -->|reads| VS
  P <--> DB
  P <-->|reads, writes, commits| FL
  P -->|claude -p (scribe, panel-owned sessions)| CC
  P -->|JSON lines| W
  W -->|select tab, click Yes/No, paste| VS
  P -.->|optional| AZ["az / gh<br/>PR and work item status"]
```

## Source layout

```
src/
  config.mjs                  single source of paths, ports and switches (config.json + PANEL_* variables)
  server/
    main.mjs                  entry point: HTTP server, Host check, background loops
    http.mjs                  responses, size-limited body, write token, minimal router
    routes/page.mjs           HTML, the phone page /m, web assets (/static/js, /static/css, /static/img), /ver, /health,
                              /api/config, /api/diagnostico, the VS Code rescue (/api/vscode)
    routes/sessions.mjs       sessions, activity, costs, search, git, clashes, permissions, VS Code actions, auto-accept,
                              the panel-owned sessions (new, permission, interrupt, engine, to the panel, to VS Code, live)
    routes/projects.mjs       projects (card + threads), scribe, history, opening chats
    routes/jefe.mjs           the "Jefe": POST /api/jefe (route a message), /api/jefe/lanzar (launch or send); off by default
    routes/jarvis.mjs         Jarvis: GET/POST /api/jarvis, /api/jarvis/nuevo; off by default
    lan.mjs                   the second server on the private address: paired devices, pairing codes, security headers
    qr.mjs                    dependency-free QR encoder (byte mode, level M, versions 1 to 9) for the pairing URL
    routes/lan.mjs            /api/lan (state, switch, pair, revoke): only from the PC
  sessions/                   index.mjs is the public API; the rest are internal
    registry.mjs              live registry (~/.claude/sessions/<pid>.json); never reads *.key
    transcript.mjs            locating and reading transcripts (head and tail, cached), written-file scans
    state.mjs                 derived state of a session and its sort order
    collect.mjs               one row per session (collectSessions, sessionRow), daily summary
    detail.mjs, pending.mjs   last exchanges; the pending permission or question
    assets.mjs                generated files a session may preview (SECRET_RE, resolveServable: a generated HTML page
                              loads resources only from its own folder, and only when that folder is not a repository
                              or workspace root)
    db.mjs                    panel.db: session cache and user metadata (pin, archive, note, title, seen, auto-accept)
    vscode-state.mjs          unread marks from VS Code's state.vscdb
    workspace.mjs             workspace roots: which repo a path belongs to, learned roots
    attachments.mjs           files sent to a chat from the panel (kept 30 days)
    incognito.mjs             incognito chats: the minute sweep and deleteTrace, the fenced deletion of their local trace
  activity/                   activity.mjs (day timeline, tokens, cost, for any day: only the transcripts written after
                              the day began and started before it ended are read), search.mjs, daily.mjs, clashes.mjs,
                              costs.mjs (cache state per session, month cost analysis)
  panel-cli/                  sessions the panel owns: `claude -p` driven without VS Code (config.cliSessions)
    manager.mjs               the processes, the stream-json protocol, the registry table in panel.db, closeAll
    engine.mjs                which engine drives each session; translates a panel session into the row and pending formats
    escalation.mjs            verifiable tasks: a verification command after each turn, effort then model escalation
  projects/                   model (read), changes (write), history (git), scribe (claude -p), learnings (No repetir
                              and Reglas aprendidas: prompts, answer parsing and section edits), suggest, finish,
                              unassigned (the "sueltos" index of the chats without a project),
                              thread-states (the state of each thread), inheritance (attributes of a continued session)
  automation/                 everything that touches VS Code's UI
    windows.mjs               which VS Code window owns a session, from storage.json and workspace files (pure)
    ui-worker.mjs             client of the PowerShell worker: one queue (runExclusive, shared by every UI action),
                              timeouts, restart
    vscode-rescue.mjs         diagnose, bring to front and restart a hidden or "ghost" VS Code; show and restart join the
                              UI queue and refuse with the keyboard off
    actions.mjs               reveal, respond, send, close, locate, snapshot
    auto-accept.mjs           automatic approval of permission prompts (state machine + wiring)
    open-chat.mjs             vscode:// links: session links through actions, new chats through Code.exe
    permissions.mjs           remote approval mode (PermissionRequest hook), risk rules
    reveal.mjs                open the folder of a file a session mentions
    powershell/VsCodeUi.psm1  UI Automation over every VS Code window (the only UI code)
    powershell/worker.ps1     the worker: JSON requests on stdin, replies on stdout
    powershell/vscode-rescue.ps1  window state, show and restart of VS Code (one JSON line; run per call, in the queue)
  integrations/               exec.mjs (az / gh without a shell), git.mjs (status and PR), ado.mjs (work items)
  cli/                        claude-sessions, the CLI for people and agents (npm run sessions)
    sessions.mjs              entry and usage; args.mjs (flags, `out`, `fail`, exit codes), summary.mjs (the session
                              summary), commands.mjs (choques, proyectos, ficha, vscode, terminar)
  web/                        the front end: index.html, css/app.css, js/*.js; the phone version: mobile.html,
                              css/mobile.css, js/mobile.js, img/mobile-icon.svg
skill/SKILL.md                skill that teaches Claude chats to use the claude-sessions CLI
scripts/                      bootstrap, run_local, panel, shortcut, smoke, check, vscode-ui, restart-vscode, dev/test-vm
test/                         per area: sessions/, projects/, automation/, activity/, web/, shared/
ClaudeSessionPanel.cmd        double-click launcher
```

`packages/contracts/` (outside `src/`) holds the schemas of the API, see [Contracts](#contracts-packagescontracts).

Dependencies point one way: `server` uses every area; `automation`, `activity`, `panel-cli` and `projects` use `sessions`
(`panel-cli` also reads the auto-accept switches from `automation`, and `projects` releases a panel session through
`panel-cli`); `sessions` uses only `config`. The front end talks to the server over HTTP only.

Dates and numbers: everything the panel writes or shows uses the machine's local time zone (cards, threads, the daily
summary, the scribe's stamps, the page), and numbers and dates are formatted with the `locale` setting (`config.json` or
`PANEL_LOCALE`, default `es-CL`, validated at start and passed to the page in its embedded config).

## Contracts (`packages/contracts`)

`@agent-sessions/contracts` is the one place that defines a payload shape of the suite: Zod 4 schemas with their inferred
TypeScript types, written in erasable TypeScript that Node runs directly (native type stripping, no build step). Its one
runtime dependency is `zod` (exact pin, [dependencies.md](dependencies.md)). Nothing in `src/` imports it yet: this step
describes the API as the server serves it today, and later units make the servers validate requests and (in tests and
development) responses against it and the clients parse with the same schemas.

| Module                                                                        | Holds                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `common.ts`                                                                   | ids and time strings, the `Failure` envelope `{ ok: false, reason, error? }`, the router's 403 and 400 answers, the session state                                                                                                                                 |
| `config.ts`                                                                   | the public config (`/api/config`) and the diagnostics (`/api/diagnostico`)                                                                                                                                                                                        |
| `sessions.ts`, `pending.ts`, `costs.ts`, `activity.ts`, `search.ts`, `git.ts` | the session row and detail, what a session waits for, the month analysis and cache state, the day activity, search, git and PR state                                                                                                                              |
| `automation.ts`, `permissions.ts`, `panel.ts`                                 | auto-accept, the VS Code rescue and the worker replies; remote approval; panel-owned sessions, their tasks and replies                                                                                                                                            |
| `projects.ts`                                                                 | projects, threads, the scribe, history, finish jobs, inheritance, learnings, the unassigned chats, every write body and reply                                                                                                                                     |
| `lan.ts`, `jefe.ts`                                                           | the phone access; the Jefe and Jarvis                                                                                                                                                                                                                             |
| `events.ts`                                                                   | the event stream (`GET /api/sesiones/<id>/vivo`, one SSE message per process event)                                                                                                                                                                               |
| `provider.ts`                                                                 | provider data schemas (`ProviderId`, `Capability`, `SessionSummary`, `SessionEvent`, `Usage`, `Decision`...) and the adapter interface types (`ProviderAdapter`, `OwnedSession`, types only), plus the table that maps the neutral state to the Spanish row state |
| `routes.ts`                                                                   | the route table: 87 entries (method, path, query, body, response with its documented failure union, the non-200 answers, auth, feature switch, body limit, response kind)                                                                                         |
| `json-schema.ts`                                                              | `toJsonSchema(id)`: the JSON Schema of a route's response, body or query, for docs and MCP                                                                                                                                                                        |

Wire compatibility comes first: names, Spanish values, optionality and nullability are exactly what the server sends
today, and the multi-provider fields (`provider`, `capabilities`, `providers`) are additive and optional. Where the
front-end typedefs (`src/web/js/api-types.js`, `project-types.js`) and the server disagree the schema follows the server;
the disagreements are findings, listed in the report of the contracts unit.

Two tests keep the table honest (`npm test` runs them; they are in `packages/contracts/test/`):

- `routes.table.test.ts` builds the router of `src/server/http.mjs` with every module of `src/server/routes/` (the same
  `register` calls `main.mjs` makes, which the test also checks), and fails when a registered route is missing from the
  table or a table route is not served by one, or when the table disagrees with the router on auth or body limit.
- `routes.live.test.ts` starts the real server twice on the isolated fixture (the smoke gate's isolation; the second one
  with the Jefe, Jarvis and voice on), calls every route of the table and validates each answer with the schema of its
  entry: the schema must parse the answer and declare every field in it (parsing drops nothing), and a status other than
  200 must be documented in the entry. Routes that need a live VS Code, a real `claude` process or a model are called on
  their refusal path; their success shapes are checked from recorded samples in `schemas.test.ts` (the output of the real
  server function where one can be called, else an object copied from the code that builds it, each marked).

## Quality gates

Every change passes the same gates locally (`npm run verify`) and in CI: Biome lint and format, a TypeScript type check of
the plain JavaScript through JSDoc (two projects: Node for the server, scripts and tests; DOM for the front end), PSScriptAnalyzer
on every PowerShell file, unit tests per area, the leak guard, the supply-chain policy check, and the smoke gate, which runs the real server on an isolated
fixture and loads the page in a headless browser. Details and commands: [scripts.md](scripts.md#quality-gates).

## Security of the local server

The server listens on `127.0.0.1` only. What stands between a web page or another local user and the panel, in the
order a request meets it (the tests are `test/server/http-security.test.mjs`):

1. **Host** (`main.mjs`): only `127.0.0.1:<port>` and `localhost:<port>`, anything else answers 421 (DNS rebinding).
2. **Origin and Sec-Fetch-Site** (`http.mjs`, `foreignRequest`): a state-changing request (POST) whose `Origin` is present
   and is not `http://<its own Host>` (so `Origin: null` and every other site), or whose `Sec-Fetch-Site` is `cross-site`
   or `same-site`, answers 403 before its body is read, even with a valid token, and the connection is closed. The
   panel's own page (`same-origin`) and the CLI and tests (neither header) are untouched. GET requests are not affected:
   they change nothing, and no `Access-Control-*` header is ever sent, so a page cannot read the answer.
3. **Write token**: every POST needs `X-Monitor-Token` (24 random bytes per start, compared in constant time). It is
   embedded in the page HTML, so it protects against other web pages, not against another local user: the redesign of
   that authentication is tracked in the suite plan (finding S1 of the threat model).
4. **Headers of the page**: a CSP (`default-src 'self'`, scripts only from the panel plus the hashed inline script,
   `frame-ancestors 'none'`, `base-uri 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, `nosniff`, no referrer.
   Generated files served by `/ver/` run in a sandboxed opaque origin.
5. **Commands**: a verifiable task's verification command runs without a shell by default (split into an executable and
   arguments, the executable resolved to an absolute path, npm and npx run as node plus their CLI script); shell syntax
   is refused with a reason that names the `escalation.shellCommands` setting, which turns the system shell on. A token
   holder can run a command either way: the setting decides whether shell syntax is interpreted, not whether commands run.
   Other child processes use argument arrays; the bare executable names that remain (`powershell.exe`, `explorer.exe`,
   `git`) are waivers with an expiry in `deps-policy.json`.
6. **Streams and crashes**: every `createReadStream` has an `error` handler, and an `uncaughtException` logs and shuts the
   server down cleanly.

`scripts/check-supply-chain.mjs` (rule R15) checks items 5 and 6 in the source on every `npm run verify`.

## Phone access

`server/lan.mjs` can open a second HTTP server on the PC's private IPv4 address (same port), switched on and off at run
time from Ajustes > Celular (state in `<data>/lan.json`: `enabled`, `address`, `dispositivos`). Both servers share one router
(`main.mjs` `serve`), so every route, the write token and the page headers are the same; what differs is who may ask.

```mermaid
flowchart LR
  PC["Browser on the PC"] -->|127.0.0.1:7820| L["Local server<br/>Host check"]
  PH["Phone on the Wi-Fi"] -->|192.168.x.y:7820| N["Network server (lan.mjs)<br/>Host check, paired device,<br/>rate limit, headers"]
  L --> R["Router<br/>routes/*.mjs"]
  N -->|only paired devices| R
```

Rules, each with a test (`test/server/lan.test.mjs`, `lan-security.test.mjs`):

- Off by default: with the switch off nothing listens beyond `127.0.0.1`. A missing or corrupt `lan.json` means off and no
  devices. With no private address (or a failed bind) the switch reports it and stays off.
- The server binds only a private address of this machine (192.168/16, 10/8, 172.16/12), chosen from the network
  interfaces: a public, loopback or wildcard address named in `lan.json` or by a caller is ignored or refused.
- The `Host` must be exactly that address and the panel port (DNS rebinding); anything else is a 421.
- Every request from the network, reads included, needs a paired device: the `panel_disp` cookie (`<id>.<secret>`,
  `HttpOnly`, `SameSite=Strict`, 90 days; it cannot be `Secure` over plain HTTP). Only the hash of the secret is stored.
  Without one only the "not paired" page and the exchange of a pairing code answer (everything else is a 401).
- Pairing: `POST /api/lan/emparejar` (PC only) makes a one-use code that expires in 5 minutes and returns the URL
  `/emparejar?c=<code>` with its QR. The exchange is rate limited per remote address (5 a minute) and a used, an expired and
  an unknown code get the same refusal.
- `/api/lan/*` is never served from the network, even to a paired device; the routes check again through
  `isNetworkRequest`, a mark only `lan.mjs` can put on a request.
- Switching off closes the server and its open connections at once; revoking a device invalidates its cookie at once.
- Every answer the network server writes carries the frame, content type and referrer headers and a restrictive CSP; the
  pages the router serves keep their own CSP (script only from the panel, `connect-src 'self'`, `frame-ancestors 'none'`),
  and an error in a route is a generic 500 with the detail in the log.
- A paired phone that opens `/` is redirected to `/m` (cookie `panel_vista=completa` through `?completo=1` keeps the
  full version); the PC is never redirected.

The phone page `/m` (`web/mobile.html`, `js/mobile.js`, `css/mobile.css`) is a separate front end: it shares with the desktop
one only the API, the prompts (`js/prompts.js`), the task profiles and the Markdown renderer. It has no inline script, so its
CSP allows scripts from the panel only. Views by hash: Inicio (what needs you, with the action on the card), Chats (a
conversation like a messaging app), Proyectos (steps, threads, chats, card), a new session, search, and sheets for VS Code
and the chat info.

## Jefe, Jarvis and voice

Three features ported from the unmerged upstream branch `feat/jefe` (head 0e4d190), each **off by default** behind its own
setting (`jefe.enabled`, `jarvis.enabled`, `voice.enabled`, plus `voice.approvals`; `config.mjs` and `docs` in the README).
With a setting off its routes answer 404 `jefe_desactivado` / `jarvis_desactivado` (or a refusal reason) and the page
shows nothing of it: `publicConfig` carries `jefe`, `jarvis`, `voz`, `voz_permisos`.

```
message --> POST /api/jefe --> router.mjs: catalog of projects + hints + one query to the scribe's model (queryModel,
            same isolation as the scribe) --> decision, alternatives, tasks, auto
        --> web/js/jefe.js builds the first message with the prompts of Projects --> POST /api/jefe/lanzar
        --> manager.create (a panel session) or, for "enviar_chat", manager.message / sendToSession
```

- **Router** (`projects/router.mjs`): validates the model's JSON against what exists (a real project, a real thread, a free
  name), falls back to the hints of `suggest.mjs` when the model fails (confidence 0.4, the panel asks), and launches on its own
  only with confidence at least 0.85, or 0.75 when no alternative points to another project; never to create a project and
  never into a chat that is working.
- **Planning functions** (`web/js/jefe.js`): `describe`, `promptFor`, `engineFor`, `launchOption`, `launchTasks`. Pure: they
  import only `profiles.js` and `prompts-core.js`, so the CLI and the tests load them in Node. The suite moves this module to
  a shared package (plan v2).
- **CLI actions** (`cli/actions.mjs`): `pendientes`, `responder`, `enviar`, `archivar`, `hilo`, `nueva`, `derivar`. They talk
  to `http://127.0.0.1:<port>` only and read the write token from the panel's own page. `responder` refuses the permission of the
  calling session and every permission of Jarvis, current or former (`self_approval`), and takes `--expect <request id>`
  (printed by `pendientes`; an approval or a choice without it is refused with `falta_expect`), sent as `expect` so a
  prompt that moved on answers `changed`.
- **Jarvis** (`projects/jarvis.mjs`): a panel session (Sonnet, medium) created with `reglas`, the `--allowedTools` of the
  read commands of our CLI (`node <repo>/src/cli/sessions.mjs sesiones|pendientes|proyectos|ficha|choques|vscode estado|ayuda`),
  at the root of the repository; its id lives in `<data>/jarvis.json` (`projects/jarvis-state.mjs`, a leaf module). Whatever
  acts goes through the normal permission prompt, the second confirmation.
- **Never auto-accepted**: `automation/auto-accept.mjs` `isAutoAccepted` and the manager's `accepts` return false for the Jarvis
  session whatever the flag or the global switch say; the status never lists it; `POST /api/sesiones/<id>/meta` refuses
  `auto_accept`, `/permiso` refuses "do not ask again" and `/motor` refuses `acceptEdits` and `bypassPermissions` for it.
  "Conversación nueva" (`resetJarvis`) first writes the old id into `anteriores` of `jarvis.json` (at most 20) and then ends the
  old process (`sleep` with `force`), so a process that still carries Jarvis's instructions is never seen as an ordinary
  session; `isJarvisSession` also answers true for those ids. While `jarvis.json` exists but cannot be read, the state is
  unknown, and a session whose first prompt is the Jarvis prompt is treated as Jarvis (never auto-accepted); a missing
  file is a known state (no Jarvis yet).
- **Voice** (`web/js/voice.js` pure, `voice-pc.js` the microphone and the speakers): the browser's own dictation and voice, so
  the audio goes to Google (Chrome) or Microsoft (Edge). It needs a secure context, which the phone page never has, and the phone
  page does not import it. Hands-free is a second switch with a visible bubble. Answering by voice sends `por_voz: true` and the
  request id (`expect`) to `POST /api/sesiones/<id>/responder`, which refuses it unless `voice.approvals` is on, the target is
  Jarvis, the request comes from the PC and the id is the one in line (`changed` otherwise).

## Data sources (read only)

| Source                                 | What it gives                                                                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.claude/sessions/<pid>.json`        | Live sessions: pid, cwd, `status` (`busy`, `idle`, `waiting`), `waitingFor` (for example `permission prompt`).                          |
| `~/.claude/projects/<slug>/<id>.jsonl` | Transcript: title, prompts, replies, tools, edited files, PRs and work items, context use. Head and tail only, cached by size and date. |
| VS Code `state.vscdb`                  | Which sessions finished without being seen.                                                                                             |
| VS Code `globalStorage/storage.json`   | The open windows and the workspace file or folder of each one.                                                                          |
| `~/.claude/ide/*.lock`                 | Live VS Code windows that run the extension.                                                                                            |

## What the panel writes

| Where                              | What                                                                                                                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `panel.db` (SQLite, `node:sqlite`) | Your decisions in the panel: pin, archive, note, own title, seen, auto-accept per session; the global auto-accept switch; the panel-owned sessions (`panel_cli_sesiones`). |
| Projects folder                    | Cards and threads; every change is a commit with its author (`panel`, `escriba`, `chat`); external edits are swept every minute.                                           |
| `herencias.json` (data folder)     | The pending and the applied inheritances of "Seguir desde la ficha" (the last 50); pending ones expire after 2 hours.                                                      |
| Attachments                        | Files you send to a chat from the panel; deleted after 30 days.                                                                                                            |
| `sueltos/` of the projects folder  | The index of the chats without a project (`hilos/indice.md`, `ficha.md`); its state is `.sueltos.json` (outside the history).                                              |
| Claude's own folders               | Only for an incognito chat once closed: its files are deleted (see "Incognito chats"). Nothing else under `~/.claude` is ever written or removed.                          |
| Temp folder                        | `claude-session-panel-automation.log` (worker lifecycle and every action's result).                                                                                        |

## Panel-owned sessions

Every session has an **owner**: VS Code (a tab, driven through UI Automation) or the panel (`claude -p`, no window).
The usual routes (`enviar`, `responder`, `cerrar`, `pendiente`, `/api/pendientes`) look at the owner and branch;
`engine.mjs` translates the manager's state into the format of `/api/sesiones`, so the front end uses the same
components for both. The switch is `cliSessions.enabled` in `config.json` (or `PANEL_CLI_SESSIONS=0`); off, everything
works as before. A panel session needs no UI Automation, so the keyboard switch does not block it.

| Action                     | Protocol message (stream-json)                                                                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Send a message             | stdin `{type:"user", message:{role:"user", content}}`                                                                                                           |
| Permission request         | stdout `control_request` `can_use_tool`, then stdin `control_response` `{behavior:"allow", updatedInput}` or `{behavior:"deny", message}`                       |
| Question (AskUserQuestion) | the same permission; approved with `updatedInput.answers = { "<question>": "<label>" }`                                                                         |
| Approve a plan             | the permission of `ExitPlanMode`                                                                                                                                |
| Do not ask again           | allow + `updatedPermissions` (the CLI's suggestions, destination `session`); also saved, and replayed with `--allowedTools` on resume                           |
| Interrupt                  | `control_request` `{subtype:"interrupt"}`; the turn ends with `error_during_execution` and the session goes on                                                  |
| Model / mode               | `control_request` `set_model` / `set_permission_mode` (tested live); the effort relaunches the process with `--effort` (messages wait in a queue, none is lost) |

An answer is bound to the prompt the person reviewed: `POST /api/sesiones/<id>/responder` takes `expect` (the request id
the inbox shows) and refuses with `changed` when the prompt in line is another one, as for VS Code;
`POST .../permiso` names the `request_id`, and a request that is not pending any more is a 409 `no_pendiente`.

Life cycle:

- **New**: the panel picks the id (`--session-id`), registers it in `panel.db` (`panel_cli_sesiones`) and starts the CLI.
- **Asleep**: with no turn and no permissions for `cliSessions.idleMinutes` (15) the input closes and the CLI ends. The next
  message resumes it with `--resume` (same model, mode and rules). Restarting the panel is the same as putting them to sleep.
- **To the panel**: closes the VS Code tab, waits for its process to end and registers the session with the folder of its
  transcript. Nothing starts until the next message.
- **To VS Code**: the panel closes its process and drops it from the registry; the page opens `vscode://…open?session=`.
- **Finish** ("Terminar"): as for VS Code, but the first step releases the panel session (that counts as a confirmed close).
- **One owner**: two processes on one session split its transcript. If it also shows up in VS Code the row says "dos
  dueños". A session alive in another process (a terminal, another panel instance) is marked "otro proceso" and the panel
  does not try to answer it.
- **Auto-accept**: a panel session auto-accepts a tool permission when its own flag or the global switch is on (never a
  question or a plan), and each approval is listed in `GET /api/autoaccept` with the others.
- **No process outlives the server**: every `claude -p` is a child of the server (never detached); `SIGINT`, `SIGTERM` and
  `SIGBREAK` close them all, an exit handler does the same on any other way out, and nothing is relaunched after it.

Panel sessions show up in `~/.claude/sessions` with `entrypoint: "sdk-cli"`, so clashes see them like any other. What
VS Code gives and the panel cannot: editor diagnostics (`--ide` does not connect in `-p` mode, tested with 2.1.287),
selection, diffs in the editor and rewind; that is what "To VS Code" is for.

The protocol is not a documented public API: everything that depends on its shape lives in `panel-cli/manager.mjs`,
`test/panel-cli/manager.test.mjs` covers it with a fake CLI (`test/fixtures/fake-claude.mjs`), and the panel warns at start
when the installed CLI is not the tested version (`CLI_SESSIONS.tested`).

**Cost and cache** (`activity/costs.mjs`): per session, whether the cache is valid, what coming back costs and what each
message costs, with a context-size warning (250k yellow, 400k red) and when it pays to follow from the project card. For
the month (`GET /api/costos?mes=YYYY-MM`): where the cost goes (cache reads, cache writes, output), writes by the pause
before them, what was lost to expired caches, cost by context size, by day and by model, the most expensive sessions, and,
by the session's main model, the cost per message and the share of prompts that correct Claude. Measured assumptions: a
1 h cache (`cacheTtlMinutes`), about 10 calls per message of yours, and a call costing about 2 times its cache read.

**Verifiable tasks** (`panel-cli/escalation.mjs`): a session can start with a verification command (tests, linter...). When
each turn ends the panel runs it in the session's folder; a failure sends Claude the output and goes up one rung of the
ladder: first the effort (the cache is kept), then the model (Sonnet to Opus, new cache). The state is in memory.

**Front end of panel-owned sessions** (`web/js`). The server marks every row with its engine (`motor`: `vscode`, `panel` or
`otro`) and, on a panel session, `panel` (process alive, model, mode, effort, cost, verifiable task); the page never guesses.
`panel-cli.js` holds everything that talks to the routes of these sessions: the actions of the header (to the panel, to
VS Code, interrupt), the answers to a permission (every button carries the id of the request the person reviewed, which
the server checks), the model, effort and mode selectors, the verifiable-task buttons, the "Nueva" dialog (folder, first
message, task profile, optional verification command) and the live stream (`GET /api/sesiones/<id>/vivo`, a notice reloads
the row at once). `profiles.js` has no DOM: the task profiles (model and effort per kind of work) and the suggestion
from the first message, tested in `test/web/profiles.test.mjs`. `ui.js` draws the engine pill, the cache pill and the
cost notice of a row and the pending request of a panel session; `day.js` has the "Costos del mes" tab over
`GET /api/costos`. With `sesiones_cli` false in the page config nothing of this is wired: the "Nueva CLI" button stays
hidden, the page ignores `motor` (not even the "otro proceso" notice is shown) and every button is the VS Code one.

## Driving VS Code

All VS Code windows belong to one `Code.exe` process, and a `vscode://anthropic.claude-code/open?session=<id>`
link is handed to the window that was active last. The extension then opens that session in that window; a window
that does not hold it shows a new, empty chat. So the panel never sends such a link blind. Every action resolves the
session the same way (`Resolve-SessionView` in `VsCodeUi.psm1`):

1. the session's editor tab in any VS Code window (EnumWindows, then the UI Automation `TabItem` whose name is the
   session title), selected through UI Automation, with no focus change and no link;
2. otherwise a window whose title shows the session as the active editor (a chat in the side bar);
3. otherwise its owner window (`windows.mjs`: the window whose workspace folders contain the session's cwd), brought
   to the front and verified, and only then the link, once;
4. otherwise nothing is sent and the reason comes back (`window_unknown`, `ambiguous`, `focus_refused`...).

An approval clicks only the plain Yes (or No) of a dialog that shows both, inside the session's editor group, and is
verified by those buttons disappearing (by element identity, so a new prompt that appears right after is not
approved by the same request). A panel approval also carries the id of the request the user reviewed and is refused
when the session has moved on to another prompt. Sending text pastes into the chat input after
`Ctrl+Alt+Shift+F9` (`claude-vscode.focus`) and confirms delivery in the transcript; the clipboard is restored.

The worker is one Windows PowerShell started with `-STA` on first use. It loads UI Automation and its Win32 helpers
once, answers one JSON request per line, and runs one request at a time. A request that times out kills the worker;
the next request starts a new one.

## Auto-accept

Per session (the zap button) or for every chat (the top-bar switch); panel-owned sessions answer over the protocol and
follow the same switches (see above). The rest of this section is the VS Code loop. The loop reads the live registry every
1.5 seconds. A session with auto-accept on whose registry entry says `waiting` with `waitingFor` containing
`permission` has an open prompt; each waiting period (`statusUpdatedAt`) is one prompt instance. Each instance gets up
to three approvals through the worker, with a backoff, and ends `approved`, `failed` (with the reason), `skipped`
(a question with options: never answered automatically) or `resolved` (answered elsewhere). After an approval in a
tab that was in the background, the tab the user had selected in that group is selected again. There is no
confirmation dialog in the panel; failures raise a notice and every outcome shows on the session's pill and in
`GET /api/autoaccept`.

## Incognito chats and the "sueltos" index

**Incognito.** A session whose first message starts with `[incognito]` carries `incognito: true` on its row
(`sessions/collect.mjs`, `isIncognito`). The project model, the suggestions and the assignment route leave it out, the
scribe never reads it, and "Terminar" has a mode that only closes it (`projects/finish.mjs`, no archiving, nothing saved).
`sessions/incognito.mjs` removes what is left on disk once it is closed. It is the only code that deletes files the panel
did not write, so `deleteTrace` is fenced:

- It re-checks, at the moment of deleting and whoever asks (the minute sweep or "Terminar"), that the session is marked
  incognito, has no live process and is not owned by a panel process. The panel's ownership is passed in
  (`isPanelOwned`) because `sessions` does not depend on `panel-cli`.
- The id must be a UUID. Every path is a direct child, named by that id, of a real folder it resolves: the folders of
  `projects/`, `debug/`, `file-history/`, `session-env/`, `todos/` (`<id>*.json`) and the attachments folder. A transcript
  location given by the caller is used only when its folder is a direct child of `projects/`.
- A link (symlink or junction) is removed as a link and never followed, at the top and inside the trees it removes.
- `history.jsonl` is rewritten only when it holds a line of the session, through a temporary file in its own folder that
  is then renamed over it; a failure leaves the original untouched.
- The transcript is the anchor the next sweep finds the session by: it is removed last and only when everything else was
  removed, so a failure (a file VS Code still holds) is retried each minute.
- Rows of `agent_sessions`, `agent_session_meta`, `panel_cli_sesiones` and `permission_requests` go too.

Without a Claude home, a projects folder or a `history.jsonl` the sweep and the step do nothing and never throw.

**"sueltos".** `projects/unassigned.mjs` keeps `sueltos/hilos/indice.md` (one row per loose chat) and `sueltos/ficha.md`
(the map by topic) up to date. `listProjects` decides what is loose (what no other project took, minus incognito); the
scribe calls the step only when it has no thread to summarize, with its own runner (one call at a time, its timeout). One
Haiku call per chat with something new writes its topic and summary; when the index changes the card is rewritten in the
same commit (`changes.writeFilesByScribe`), and a topic map is asked for when nothing is left to summarize. The first pass
seeds the old chats outside the 7 day window; a chat assigned to a project, or whose transcript is gone, leaves the index.
The texts of the index, the card and the prompts are Spanish, like every project file.

**Learnings.** `projects/learnings.mjs` is pure (no model, no disk): it builds the prompts, reads the model's JSON answer
and edits the text. `scribe.mjs` makes the call, with less priority than the threads and more than "sueltos": per
project chat (never an incognito one or an archived project) it reads the transcript about every 40 KB of new text (or
when the chat is closed, from 2 KB), asks Haiku and writes in one commit with actor `escriba` (`changes.writeFilesByScribe`,
action `aprendizajes`). Errors of the main session (no thread) go to the "No repetir" section of `ficha.md`, up to 6 lines
(a thread already keeps its own in "Errores y lo que se probó"); rules the user said explicitly go to "Reglas aprendidas"
of `instrucciones.md`, up to 5 per pass: lines are only added, deduplicated against the whole file, the file is created on
the first rule, and the hand-written text never changes. The answer is untrusted: a malformed one writes nothing and the
chat is retried after 5 minutes, and a pass is skipped (redone later) when either file changed while the model worked.
"Terminar" runs one final pass for its session after saving (`finish.mjs`, `learnSession`); a failure there never fails
it. `POST /api/flujos/instrucciones/proponer` (`{ project }`) answers a draft of `instrucciones.md` built from the card,
the six latest threads and the current text (`proposeInstructions`); it saves nothing, the editor's "Proponer" button
puts it in the textarea and only "Guardar" writes it.

## Projects v2: thread states, instructions, settings, costs, inheritance

**Thread state.** `projects/thread-states.mjs` (pure functions, no disk) gives each thread of `GET /api/flujos` an
`overview` (`estado`, `motivo`, `prs`) and each project an `overview` (count per state): `te_espera` (a live chat needs
input or ended with a question), `trabajando`, `aterrizando` (a cited PR is approved), `revision` (a cited PR is open),
`resuelto` and `quieto`. The PRs are the ones the thread's chats cite (`sessions/transcript.mjs`, with their URL); their
state is read through `integrations/git.mjs` `prInfo` (the PR part of `gitInfo`: cache of 5 minutes, refreshed in the
background, read only). A thread resolves by hand (`proyecto.json` `hilos.<hilo>.resuelto|reabierto`), when all its PRs
are completed and no chat is open, when the card table says closed, or after 7 days without activity; a chat that works
again after a manual mark reopens it.

**`proyecto.json` fields** (written only when set, so the file is unchanged for projects that do not use them):
`hilos` (the marks above), `archivado` (the day), `avisos` (`normal`, `turnos`, `solo_input`), `perfil` (a task profile
id). `readMeta` validates each one and falls back to its default. `instrucciones.md` sits next to `ficha.md`: the
project's fixed rules, up to 16 000 characters (`limits.instrucciones`), changed by the scribe only by adding lines to its
"## Reglas aprendidas" section (see "Learnings" above), saved only if its
mtime is the one the editor opened (`cambio_en_disco` otherwise), deleted by saving empty text, and in the history and
restore like the card. Its text is asked apart (`GET /api/flujos/texto?file=@instrucciones`: `@` is outside the alphabet
of a thread file name, so it can never name one).

| Route                                     | What it does                                                                                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/flujos/hilo/estado`            | `{ project, hilo, resuelto }`: `changes.setThreadResolved`                                                                                   |
| `POST /api/flujos/ajustes`                | `{ project, archivado?, avisos?, perfil? }`: `changes.setSettings`                                                                           |
| `POST /api/flujos/instrucciones`          | `{ project, markdown, mtime }`: `changes.saveInstructions` (body up to 80 KB)                                                                |
| `GET /api/flujos/costos?mes=AAAA-MM`      | `activity/costs.mjs` `analyzeMonth` (`por_sesion`) grouped by project and thread; cached 2 minutes, a bad month is a 400 with a fixed reason |
| `GET /api/flujos/avisos`                  | `{ session: "turnos" \| "solo_input" \| "silencio" }` for the browser notifications; an archived project is `silencio`; cached 30 s          |
| `POST /api/herencia`, `GET /api/herencia` | register an inheritance; who each session inherited from                                                                                     |

Every project, thread and file that comes from a request goes through the same plain-name check as the rest of the
writers (`SLUG`, no leading dot, no folder part): a `..` project or thread never builds a path, and the instructions
write only `<projects>/<project>/instrucciones.md`. The page needs no inline script for any of it: the browser alerts
of a project are `new Notification` calls made by `app.js`, and every dynamic value is escaped.
`web/js/thread-name.js` has no DOM (the thread name the play button of a next step proposes) and is tested from Node.

**Inheritance.** "Seguir desde la ficha" registers the parent before opening the new session (`POST /api/herencia`:
note and kind, pinned, auto-accept and title come from `agent_session_meta`, the project and thread from the card), and
the new session's first message ends in "Continúa la sesión <8 characters>". `projects/inheritance.mjs` ticks every 5
seconds: the child is the session that carries the mark, is not the parent and started at most a minute before the
registration; the attributes are copied, the child is assigned to the parent's project and thread (`assignChild` in
`routes/projects.mjs`, which also seeds the scribe), and the entry moves from `pendientes` to `hechas` in
`<data>/herencias.json`. A child that could not be written yet (database busy) stays pending and is retried.

**Elevation.** A panel started from an administrator console would open VS Code, its own `claude` sessions and their
terminals elevated. `config.mjs` `panelElevated` (`net session`, measured once) puts `elevated` in `/api/diagnostico`
and the startup log warns; `scripts/panel.ps1` starts the panel through its scheduled task (RunLevel Limited) from an
elevated console, and `automation/powershell/vscode-rescue.ps1` opens VS Code through `explorer.exe` when it is
elevated (its answer has `elevado` and `abierto_sin_elevar`). See `known-issues.md`.

## Session states

`necesita_input` (asked for a permission or asked you something), `trabajando` (working), `esperando` (your turn),
`en_pausa` (no activity for `staleHours`), `cerrada` (the process ended), `vacia` (opened with no prompt yet).
The values are Spanish on purpose: they are part of the HTTP contract with the front end.
