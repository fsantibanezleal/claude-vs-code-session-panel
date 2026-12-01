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

export {};
