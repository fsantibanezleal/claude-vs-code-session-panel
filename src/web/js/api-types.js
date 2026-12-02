// Types of the JSON the server sends, for the front end's type check (JSDoc only: this module exports nothing at
// run time). Each typedef mirrors the server function named in its comment; change both together.

/**
 * State of a session (src/sessions/state.mjs deriveState).
 * @typedef {"necesita_input" | "esperando" | "trabajando" | "en_pausa" | "vacia" | "cerrada"} SessionState
 */

/**
 * A file a session generated or edited that the panel can show or open (src/sessions/assets.mjs assetsOf).
 * @typedef {object} Asset
 * @property {string} path
 * @property {string} name
 * @property {string} ext
 * @property {string} type "markdown", "html", "imagen", "pdf", "office", "datos" or "texto"
 * @property {string} op "creado", "editado", "mencionado" or "en carpeta"
 * @property {string | null} at
 * @property {boolean} exists
 * @property {number | null} size
 * @property {string | null} mtime
 * @property {string} rel
 * @property {boolean} servable
 * @property {string} vscode_url
 */

/**
 * A pull request a transcript mentions (src/sessions/transcript.mjs).
 * @typedef {{ url: string, provider: "ado" | "github", org?: string, repo: string, id: number }} PrRef
 */

/**
 * Another live session that edited the same file (src/sessions/collect.mjs markConflicts).
 * @typedef {{ file: string, with: { short_id: string, title: string, open_url: string }[] }} Conflict
 */

/**
 * One row of /api/sesiones (src/sessions/collect.mjs collectSessions).
 * @typedef {object} SessionRow
 * @property {string} session_id
 * @property {string} short_id
 * @property {SessionState} state
 * @property {string} title
 * @property {string | null} auto_title
 * @property {boolean} pinned
 * @property {boolean} archived
 * @property {boolean} unseen
 * @property {string | null} finished_at
 * @property {string | null} note
 * @property {string | null} note_kind
 * @property {boolean} auto_accept
 * @property {{ file: string, at: string | null }[]} edited_files
 * @property {Asset[]} assets
 * @property {{ id: number, url: string }[]} work_items
 * @property {PrRef[]} prs
 * @property {number | null} context_pct
 * @property {{ text: string | null, status: string }[]} todos
 * @property {{ tool: string, label: string, at: string | null } | null} last_action
 * @property {Conflict[]} conflicts
 * @property {string | null} workspace
 * @property {string | null} cwd
 * @property {string[]} repos
 * @property {string | null} git_branch
 * @property {string | null} first_prompt
 * @property {string | null} last_prompt
 * @property {string | null} last_response
 * @property {string | null} needs_input_detail
 * @property {boolean} asks_question
 * @property {string} open_url
 * @property {string | null} turn_started_at
 * @property {number | null} last_turn_secs
 * @property {string | null} last_activity
 * @property {string | null} started_at
 * @property {number | null} pid
 * @property {string | null} entrypoint
 * @property {string | null} model
 * @property {number | null} transcript_mb
 * @property {string | null} transcript_path
 * @property {boolean} hooks_active
 * @property {RepoClash[]} [repo_choques] added by /api/sesiones and /api/sesiones/<id>/fila
 * @property {AutoAcceptEvent | null} [auto_last] set by the page after each poll (app.js load): the latest auto-accept outcome
 */

/**
 * Other sessions working in the same repository (src/activity/clashes.mjs markRepos).
 * @typedef {{ repo: string, with: { session_id: string, title: string, open_url: string, archivos: string[] }[] }} RepoClash
 */

/**
 * /api/sesiones (src/sessions/collect.mjs collectSessions; the route adds `repo_choques` to every row).
 * @typedef {object} SessionsPayload
 * @property {string} generated_at
 * @property {number} hours
 * @property {number} archived_count
 * @property {boolean} unread_source
 * @property {number} unseen_count
 * @property {SessionRow[]} sessions
 */

/**
 * The outcome of an action on a VS Code chat (send, answer, open, reveal): src/automation/actions.mjs
 * (sendToSession, respondToSession, revealSession), src/automation/reveal.mjs revelar and src/projects/open-chat.mjs.
 * The routes answer 200 with this; an error answers { error } and the page falls back to `reason: "http_<status>"`.
 * @typedef {object} ActionResult
 * @property {boolean} [ok]
 * @property {string} [reason] why it did not happen (see `actionWhy` in open.js)
 * @property {string} [error]
 * @property {boolean} [focused] false: the window did not come to the front
 * @property {boolean} [sent] POST /api/abrir with send: the message was submitted
 * @property {string | null} [send_reason]
 * @property {boolean} [started] POST /api/abrir: VS Code had to be started
 * @property {string} [dir] folder opened by POST /api/revelar and /api/sesiones/<id>/revelar
 * @property {string} [path] file revealed by POST /api/revelar
 * @property {string | null} [now] POST /responder, reason "changed": the request the session moved on to
 */

/**
 * Result of POST /api/sesiones/<id>/adjunto (src/sessions/attachments.mjs saveAttachment).
 * @typedef {{ ok: true, path: string, name: string, size: number } | { ok: false, reason: string }} AttachmentResult
 */

/**
 * Git state of one repository (src/integrations/git.mjs refreshRepo, entry of `repos` in /api/git).
 * @typedef {object} GitRepoState
 * @property {string | null} branch
 * @property {string | null} upstream
 * @property {number} ahead
 * @property {number} behind
 * @property {number} changed
 * @property {number} untracked
 * @property {{ hash: string, when: string, subject: string } | null} last
 * @property {string | null} error
 */

/**
 * Readable state of a pull request (src/integrations/git.mjs prState).
 * @typedef {{ key: string, label: string, detail?: string }} PrStateLabel
 */

/**
 * A pull request of /api/git (src/integrations/git.mjs gitInfo: what fetchPr read, plus `state`).
 * @typedef {object} GitPr
 * @property {PrStateLabel} state
 * @property {string} [status]
 * @property {boolean} [isDraft]
 * @property {string} [title]
 * @property {number[]} [votes]
 * @property {string} [merge]
 * @property {string} [target]
 * @property {string} [source]
 * @property {string} [error]
 */

/**
 * /api/git (src/integrations/git.mjs gitInfo).
 * @typedef {{ repos: Record<string, GitRepoState>, prs: Record<string, GitPr> }} GitInfo
 */

/**
 * The detail of what a session waits for (src/sessions/pending.mjs pendingRequest): `command` for a command,
 * `file_path` + `old` + `new` for an edit, `plan` for a plan, `input` for any other tool.
 * @typedef {object} PendingDetail
 * @property {string | null} [command]
 * @property {string | null} [description]
 * @property {string | null} [file_path]
 * @property {string | null} [old]
 * @property {string | null} [new]
 * @property {string | null} [plan]
 * @property {string | null} [input]
 */

/**
 * A question of an AskUserQuestion (src/sessions/pending.mjs pendingRequest, kind "choice").
 * @typedef {{ question: string | null, header: string | null, multiSelect: boolean, options: { label: string | null, description: string | null }[] }} PendingQuestion
 */

/**
 * What a session waits for, classified: GET /api/sesiones/<id>/pendiente (src/sessions/pending.mjs pendingRequest).
 * @typedef {object} PendingRequest
 * @property {undefined} [pending] absent here, `false` in PendingNone
 * @property {string} id the tool_use id
 * @property {string} tool
 * @property {string | null} at
 * @property {string | null} label
 * @property {"command" | "edit" | "plan" | "tool" | "choice"} kind
 * @property {boolean} manual
 * @property {string} summary
 * @property {PendingDetail} [detail] every kind but "choice"
 * @property {PendingQuestion[]} [questions] kind "choice"
 */

/**
 * Nothing pending, or not readable (the route answers { pending: false } when pendingRequest returns null or throws).
 * @typedef {{ pending: false }} PendingNone
 */

/**
 * One row of /api/pendientes (src/server/routes/sessions.mjs: live VS Code sessions in state necesita_input).
 * @typedef {object} PendingItem
 * @property {string | null} id
 * @property {string} session_id
 * @property {string} title
 * @property {string} open_url
 * @property {string | null} workspace
 * @property {boolean} auto_accept
 * @property {PendingRequest["kind"]} kind
 * @property {boolean} manual
 * @property {string} tool
 * @property {string} summary
 * @property {PendingDetail | null} detail
 * @property {PendingQuestion[] | null} questions
 * @property {boolean} risky
 * @property {string | null} risk_reason
 */

/**
 * /api/pendientes.
 * @typedef {{ pendientes: PendingItem[], generated_at: string }} PendingPayload
 */

/**
 * One exchange of a session: GET /api/sesiones/<id>/detalle (src/sessions/detail.mjs sessionDetail).
 * @typedef {object} SessionTurn
 * @property {string} prompt
 * @property {string | null} at
 * @property {string | null} reply
 * @property {string | null} [end_at]
 * @property {{ tool: string, label: string }[]} tools the last 25
 * @property {number} tool_count
 */

/**
 * GET /api/sesiones/<id>/detalle (src/sessions/detail.mjs sessionDetail; without a transcript only `turns: []`).
 * @typedef {{ session_id: string, hay_mas?: boolean, turns: SessionTurn[] }} SessionDetail
 */

/**
 * One outcome of the server's auto-accept (src/automation/auto-accept.mjs createAutoAccepter, `record`).
 * @typedef {object} AutoAcceptEvent
 * @property {string} at
 * @property {string} session_id
 * @property {string} status "approved", "failed", "skipped", "resolved" or "retrying"
 * @property {string | undefined} reason
 * @property {number} attempt
 * @property {string | null} [window]
 * @property {string | null} [button]
 * @property {string | null} [detail]
 */

/**
 * An open permission prompt the server is working on (src/automation/auto-accept.mjs createAutoAccepter, `open`).
 * @typedef {{ session_id: string, status: string, reason?: string, attempts: number, since: string, updated_at: string | null }} AutoAcceptOpen
 */

/**
 * GET and POST /api/autoaccept (src/automation/auto-accept.mjs autoAcceptStatus).
 * @typedef {object} AutoAcceptStatus
 * @property {boolean} available the global switch acts on something (VS Code tabs or the panel's own sessions)
 * @property {boolean} keyboard VS Code tabs are covered (Windows and keyboard on)
 * @property {boolean} running
 * @property {boolean} all
 * @property {string[]} sessions
 * @property {AutoAcceptOpen[]} open
 * @property {AutoAcceptEvent[]} events newest first
 */

/**
 * Token counts of dayActivity: input, output, cache read, cache written (5 minutes), cache written (1 hour).
 * @typedef {{ in: number, out: number, cr: number, cw5: number, cw1: number }} TokenCount
 */

/**
 * One session of the day: GET /api/actividad (src/activity/activity.mjs dayActivity, `rows`).
 * @typedef {object} DaySession
 * @property {string} session_id
 * @property {string} title
 * @property {string[]} repos
 * @property {string | null} workspace
 * @property {SessionState} state
 * @property {string} open_url
 * @property {{ k: string, a: string, b: string }[]} segments `k` is "trabajando" or "esperando"
 * @property {number} working_ms
 * @property {number} waiting_ms
 * @property {number} prompts
 * @property {TokenCount} tokens
 * @property {number} cost_usd
 * @property {Record<string, number>} by_model cost by model name
 * @property {boolean} unknown_model
 */

/**
 * GET /api/actividad (src/activity/activity.mjs dayActivity).
 * @typedef {object} DayActivity
 * @property {string} day YYYY-MM-DD
 * @property {string} day_start
 * @property {string} now
 * @property {DaySession[]} sessions
 * @property {{ working_ms: number, waiting_ms: number, cost_usd: number, prompts: number, tokens: TokenCount }} total
 */

/**
 * One conversation with matches: GET /api/buscar (src/activity/search.mjs searchTranscripts, `results`).
 * @typedef {object} SearchResult
 * @property {string} session_id
 * @property {string} title
 * @property {string[]} repos
 * @property {string | null} last_activity
 * @property {string} open_url
 * @property {number} total
 * @property {{ role: string, at: string | null, snippet: string }[]} hits `role` is "tú" or "claude"
 */

/**
 * GET /api/buscar (src/activity/search.mjs searchTranscripts).
 * @typedef {object} SearchPayload
 * @property {string} q
 * @property {string[]} terms
 * @property {number} days
 * @property {number} scanned
 * @property {number} read
 * @property {boolean} truncated
 * @property {number} ms
 * @property {SearchResult[]} results
 */

/**
 * One VS Code window with its verdict: GET /api/vscode (src/automation/vscode-rescue.mjs diagnose, `ventanas`).
 * @typedef {object} VsWindowState
 * @property {string} titulo
 * @property {number} pid
 * @property {boolean} visible
 * @property {boolean} minimizada
 * @property {boolean} fuera_pantalla
 * @property {boolean} cloaked on another virtual desktop
 * @property {boolean} sana visible, on screen and not minimized
 */

/**
 * GET /api/vscode: the VS Code state with its diagnosis, plus the sessions a restart would cut (page.mjs). A script
 * that could not run answers { reason: "script_error" | "solo_windows", detail? }.
 * @typedef {object} VsState
 * @property {boolean} [ok]
 * @property {string} [reason]
 * @property {string} [detail]
 * @property {"sin_vscode" | "ok" | "minimizada" | "oculta" | "otro_escritorio" | "fantasma"} [diagnostico]
 * @property {string} [texto]
 * @property {number} [procesos] Code.exe processes
 * @property {VsWindowState[]} [ventanas]
 * @property {"mostrar" | "reiniciar" | null} [sugerencia] what to try first
 * @property {{ vivas: number, trabajando: { id: string, title: string | null }[] }} [sesiones] open VS Code sessions, and those working now
 */

/**
 * POST /api/vscode/mostrar and /api/vscode/reiniciar: the state after the action. `reason`: "ya_visible", "sin_ventanas",
 * "otro_escritorio", "sigue_oculta", "sana" (restart refused), "no_cerro", "sin_ventana_tras_abrir", "sin_exe",
 * "confirmar" (400), "keyboard_disabled", "solo_windows", "script_error".
 * @typedef {object} VsActionReply
 * @property {boolean} [ok]
 * @property {string} [reason]
 * @property {string} [detail]
 * @property {string[]} [hechos] what "Traer al frente" did
 * @property {number} [cerrados] processes closed by a restart
 * @property {number} [quedan] processes left after a failed close
 * @property {boolean} [abierto]
 */

export {};
