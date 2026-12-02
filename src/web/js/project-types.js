// Types of the JSON the Projects routes send, for the front end's type check (JSDoc only: this module exports nothing
// at run time). Each typedef mirrors the server function named in its comment; change both together.

/**
 * Why a write did not happen. A route answers `{ ok: false, reason }` (the server functions in src/projects/changes.mjs
 * never throw for a bad request); the 403 of a wrong token answers `{ error }` and a body that cannot be read answers
 * `{ ok: false, reason: "json_invalido" | "demasiado_grande" }` (src/server/http.mjs), and the front end's own network
 * failure (projects-dialogs.js api) is `{ ok: false, reason: <error text> }`.
 * @typedef {{ ok?: false, reason?: string, error?: string }} Failure
 */

/**
 * A work item (story) as the cache of src/integrations/ado.mjs holds it (WorkItem); `url` is null with the
 * integration off. The project's own link adds `vinculada` (date); the route merges both (/api/flujos).
 * @typedef {object} Story
 * @property {number} id
 * @property {string | null} [url]
 * @property {string | null} [type]
 * @property {string | null} [title]
 * @property {string | null} [state]
 * @property {string | null} [assigned]
 * @property {string} [at] when ADO was last read
 * @property {string} [error] why the last read failed
 * @property {string} [error_at]
 * @property {string} [vinculada] YYYY-MM-DD the story was linked (only on linked stories)
 */

/**
 * A live or recent session behind a thread (src/projects/model.mjs sessionInfo; an old origin session found by its id
 * comes from sesionArchivada with via "archivo", a live chat of the thread replaces it with via "chat").
 * @typedef {object} SessionInfo
 * @property {string} session_id
 * @property {string | null} title
 * @property {import("./api-types.js").SessionState} state
 * @property {boolean} alive
 * @property {string} open_url
 * @property {string | null} last_activity
 * @property {"archivo" | "chat"} [via]
 */

/**
 * The scribe's state for one thread (src/projects/scribe.mjs annotate).
 * @typedef {object} HiloEscriba
 * @property {boolean} on
 * @property {string | null} last_run
 * @property {number} pending_kb
 * @property {number} sessions
 * @property {boolean} running
 * @property {string | null} error
 * @property {number} cost_usd
 * @property {number} passes
 * @property {boolean} forced
 */

/**
 * One thread of a project (src/projects/model.mjs listProjects, plus `escriba` from annotate). The route drops the
 * text (`markdown`): it is asked apart with /api/flujos/texto.
 * @typedef {object} Hilo
 * @property {string} name
 * @property {string} session first 8 characters of the origin session id, or ""
 * @property {string} estado
 * @property {string} file
 * @property {boolean} exists
 * @property {number} chars
 * @property {boolean} over
 * @property {string | null} mtime
 * @property {SessionInfo | null} session_info
 * @property {Chat[]} chats
 * @property {HiloEscriba} escriba
 * @property {ThreadOverview} [overview] the thread's state (src/projects/thread-states.mjs threadState; GET /api/flujos adds it)
 */

/**
 * A PR a thread's chats cite, with what the panel knows of it (src/projects/thread-states.mjs threadPrs; the state comes
 * from src/integrations/git.mjs prInfo, read only).
 * @typedef {object} ThreadPr
 * @property {"ado" | "github"} provider
 * @property {string} repo
 * @property {number} id
 * @property {string} [url]
 * @property {string} key "repo#id"
 * @property {{ key: string, label?: string, detail?: string } | null} state null while the PR cache has no data yet
 * @property {string | null} title
 */

/**
 * The state of a thread (src/projects/thread-states.mjs threadState): "te_espera" (a chat needs you), "trabajando",
 * "revision" (a PR is open), "aterrizando" (a PR is approved), "quieto" or "resuelto".
 * @typedef {object} ThreadOverview
 * @property {"te_espera" | "trabajando" | "revision" | "aterrizando" | "quieto" | "resuelto"} estado
 * @property {string} motivo why, in words
 * @property {ThreadPr[]} prs
 */

/**
 * A thread with its text, as the editor receives it (the text comes from /api/flujos/texto).
 * @typedef {Hilo & { markdown: string }} HiloConTexto
 */

/**
 * A chat that belongs to a project (src/projects/model.mjs listProjects, `chats`).
 * @typedef {object} Chat
 * @property {string} session_id
 * @property {string | null} title
 * @property {import("./api-types.js").SessionState} state
 * @property {boolean} alive
 * @property {string} open_url
 * @property {string | null} last_activity
 * @property {string | null} hilo
 * @property {string} first_prompt
 * @property {boolean} asks_question the last turn ended with a question
 * @property {{ provider: "ado" | "github", repo: string, id: number, url?: string }[]} prs the PRs the chat cites
 * @property {string | null} note
 * @property {string | null} note_kind "bloqueo", "validacion", "listo", "info" or null
 * @property {"asignada" | "origen" | "nombre" | "us" | "suelto"} via "suelto": in the "sueltos" project because no other took it
 * @property {number | null} [via_us] the linked story that brought it in (via "us")
 * @property {string | null} [tema] "sueltos" only: the topic the index gives the chat (src/projects/unassigned.mjs)
 * @property {string | null} [resumen] "sueltos" only: its one-line summary
 */

/**
 * A manual reservation line of the card (src/projects/model.mjs parseReservas).
 * @typedef {object} Reserva
 * @property {string} raw
 * @property {string | null} at
 * @property {number | null} age_h
 * @property {boolean} stale
 * @property {string} hilo
 * @property {string} target
 * @property {string} motivo
 */

/**
 * The fixed rules of a project (src/projects/model.mjs, instrucciones.md): the route leaves out the text.
 * @typedef {{ path: string, exists: boolean, chars: number, mtime: string | null, over: boolean }} Instrucciones
 */

/**
 * One project (src/projects/model.mjs listProjects; the route merges the stories' ADO info and drops `markdown`).
 * @typedef {object} Project
 * @property {string} slug
 * @property {string} title
 * @property {string | null} updated
 * @property {string} estado
 * @property {string} path
 * @property {string} ficha_path
 * @property {number} ficha_chars
 * @property {boolean} ficha_over
 * @property {string | null} ficha_mtime
 * @property {string[]} bloqueos
 * @property {string[]} inconsistencias
 * @property {string[]} proximos
 * @property {Reserva[]} reservas
 * @property {Hilo[]} hilos
 * @property {Chat[]} chats
 * @property {string[]} etiquetas
 * @property {Story[]} historias
 * @property {{ id: string, hilo?: string | null, asignada?: string | null }[]} asignadas chats assigned from the panel (proyecto.json)
 * @property {Record<string, { resuelto: string | null, reabierto: string | null }>} hilos_meta manual marks per thread (proyecto.json hilos)
 * @property {string | null} archivado the day the project was archived (proyecto.json), or null
 * @property {"normal" | "turnos" | "solo_input"} avisos alerts of the project's chats (proyecto.json)
 * @property {string | null} perfil the project's default task profile id (proyecto.json), or null
 * @property {Instrucciones} instrucciones instrucciones.md of the project (its text is asked apart: file "@instrucciones")
 * @property {{ conteo: Record<"te_espera" | "trabajando" | "revision" | "aterrizando" | "quieto" | "resuelto", number>, te_espera: number }} [overview] how many threads are in each state
 * @property {Story[]} us_detectadas stories the card or threads quote and that are not linked
 * @property {true} [sueltos] the special project that gathers the chats no other project took; its `chats` are every chat of the index
 */

/**
 * One session of a clash (src/activity/clashes.mjs resumen).
 * @typedef {object} ClashSession
 * @property {string} session_id
 * @property {string} title
 * @property {import("./api-types.js").SessionState} state
 * @property {boolean} alive
 * @property {string} open_url
 * @property {string | null} git_branch
 * @property {string[]} archivos
 */

/**
 * A clash between open sessions (src/activity/clashes.mjs detectClashes): the same file ("archivo", `file` set) or the
 * same repository ("repo", `file` null).
 * @typedef {object} Choque
 * @property {"archivo" | "repo"} nivel
 * @property {string} repo
 * @property {string | null} file
 * @property {ClashSession[]} sesiones
 */

/**
 * State of the git history of flujos/ (src/projects/history.mjs historyStatus).
 * @typedef {{ on: boolean, ready: boolean, error: string | null, last_commit: { hash: string, at: string, subject: string } | null }} HistoryStatus
 */

/**
 * GET /api/flujos (src/server/routes/projects.mjs, built by src/projects/model.mjs listProjects and
 * src/projects/scribe.mjs annotate).
 * @typedef {object} ProjectsPayload
 * @property {string} dir
 * @property {{ ficha: number, hilo: number, instrucciones: number }} limits
 * @property {number} stale_hours
 * @property {string} generated_at
 * @property {Project[]} projects
 * @property {HistoryStatus} historial
 * @property {string[]} etiquetas
 * @property {Choque[]} choques
 * @property {{ on: boolean, model: string, running: { sid: string, project: string, hilo: string, since: string } | null, sueltos: SueltosStatus }} escriba
 */

/**
 * What the index of the chats without a project reports (src/projects/unassigned.mjs unassignedStatus).
 * @typedef {{ chats: number, por_resumir: number, sin_resumir: number, antiguos: { at: string, sembrados: number } | null, costo_usd: number }} SueltosStatus
 */

/**
 * GET /api/flujos/costos (src/server/routes/projects.mjs groupCostsByProject): the month's equivalent API cost per
 * project and per thread.
 * @typedef {{ usd: number, mensajes: number, sesiones: number, usd_por_mensaje: number | null }} CostoHilo
 */
/**
 * @typedef {{ usd: number, mensajes: number, recache_usd: number, sesiones: number, por_hilo: Record<string, CostoHilo>, sin_hilo_usd: number, usd_por_mensaje: number | null }} CostoProyecto
 */
/**
 * @typedef {{ ok: true, mes: string, generado: string, total_usd: number, fuera_de_proyectos_usd: number, proyectos: Record<string, CostoProyecto> } | Failure} CostosPayload
 */

/**
 * GET /api/flujos/avisos (src/server/routes/projects.mjs alertsBySession): the alerts of the sessions of projects whose
 * alerts are not "normal"; "silencio" is an archived project.
 * @typedef {Record<string, "turnos" | "solo_input" | "silencio">} AlertsPayload
 */

/**
 * GET /api/flujos/texto (src/server/routes/projects.mjs): the card (file ""), a thread, or the instructions (file "@instrucciones").
 * @typedef {{ ok: true, text: string } | { ok: false, reason: string }} TextoReply
 */

/**
 * A suggested project for a session (src/projects/suggest.mjs puntuar).
 * @typedef {{ project: string, title: string, score: number, hilo: string | null, motivos: string[] }} Sugerencia
 */

/**
 * Where a session belongs (src/projects/suggest.mjs suggestAssignments): its project (`via` says why) or, with no
 * project, the best suggestions (an incognito chat has none: `incognito`).
 * @typedef {{ project: string, title: string, hilo: string | null, via: "asignada" | "origen" | "nombre" | "us" } | { project: null, incognito?: true, sugerencias: Sugerencia[] }} Asignacion
 */

/**
 * GET /api/flujos/sesiones (src/server/routes/projects.mjs): the assignment of every session of the last 7 days (by
 * session id) and the projects a session can be assigned to.
 * @typedef {object} AsignacionesPayload
 * @property {Record<string, Asignacion>} asignaciones
 * @property {{ slug: string, title: string, etiquetas: string[], hilos: string[] }[]} proyectos
 */

/**
 * POST /api/flujos/proyecto (src/projects/changes.mjs createProject).
 * @typedef {{ ok: true, slug: string, title: string, ficha_path: string, semillas: string[] } | Failure} CrearProyectoReply
 */

/**
 * POST /api/flujos/hilo (src/projects/changes.mjs createThread).
 * @typedef {{ ok: true, existed: boolean, name: string } | Failure} CrearHiloReply
 */

/**
 * POST /api/flujos/hilo/guardar (src/projects/changes.mjs saveThread). Failure "cambiado": the scribe rewrote the
 * thread meanwhile, and the reply carries its current `mtime` and text.
 * @typedef {{ ok: true, chars: number, over: boolean, mtime: string } | (Failure & { mtime?: string, markdown?: string | null })} GuardarHiloReply
 */

/**
 * POST /api/flujos/hilo/mover (src/projects/changes.mjs moveThread).
 * @typedef {{ ok: true, moved_to: string } | Failure} MoverHiloReply
 */

/**
 * POST /api/flujos/hilo/sacar (src/projects/changes.mjs archiveThread).
 * @typedef {{ ok: true, archived_to: string, row: string | null } | Failure} SacarHiloReply
 */

/**
 * POST /api/flujos/liberar (src/projects/changes.mjs releaseReservation).
 * @typedef {{ ok: true } | Failure} LiberarReply
 */

/**
 * POST /api/flujos/etiquetas (src/projects/changes.mjs setTags).
 * @typedef {{ ok: true, etiquetas: string[], sin_cambios?: boolean } | Failure} EtiquetasReply
 */

/**
 * POST /api/flujos/historia (src/server/routes/projects.mjs, src/projects/changes.mjs linkStory): `info` is what
 * ADO answered for the work item (it carries `error` when the read failed).
 * @typedef {{ ok: true, id: number, info: Story } | Failure} HistoriaReply
 */

/**
 * POST /api/flujos/historia/lote (src/projects/changes.mjs linkStories).
 * @typedef {{ ok: true, ids: number[], sin_cambios?: boolean } | Failure} HistoriaLoteReply
 */

/**
 * POST /api/flujos/historia/quitar (src/projects/changes.mjs unlinkStory).
 * @typedef {{ ok: true, id: number } | Failure} HistoriaQuitarReply
 */

/**
 * POST /api/flujos/historia/refrescar (src/server/routes/projects.mjs).
 * @typedef {{ ok: true, n: number } | Failure} HistoriaRefrescarReply
 */

/**
 * POST /api/flujos/hilo/estado (src/projects/changes.mjs setThreadResolved).
 * @typedef {{ ok: true, hilo: string, resuelto: boolean } | Failure} EstadoHiloReply
 */

/**
 * POST /api/flujos/ajustes (src/projects/changes.mjs setSettings).
 * @typedef {{ ok: true, sin_cambios?: boolean, archivado?: string | null, avisos?: string, perfil?: string | null } | Failure} AjustesReply
 */

/**
 * POST /api/flujos/instrucciones (src/projects/changes.mjs saveInstructions). Failure "cambio_en_disco": the file
 * changed meanwhile and the reply carries its current `mtime` (null: it was deleted); "muy_largo" carries `max`.
 * @typedef {{ ok: true, chars?: number, mtime?: string, borrado?: true, sin_cambios?: true } | (Failure & { mtime?: string | null, max?: number })} InstruccionesReply
 */

/**
 * POST /api/flujos/instrucciones/proponer (src/projects/scribe.mjs proposeInstructions): the draft text, saved nowhere.
 * Failures: "escriba_ocupado", "escriba_apagado", "sin_ficha", "modelo" (with `error`), "respuesta_no_valida", "parametros".
 * @typedef {{ ok: true, markdown: string, chars: number, cost: number } | (Failure & { error?: string })} ProponerReply
 */

/**
 * POST /api/herencia (src/projects/inheritance.mjs registerInheritance): `marca` is the text the new session's first
 * message must carry.
 * @typedef {{ ok: boolean, reason?: string, marca?: string }} HerenciaReply
 */

/**
 * What seeding the scribe for a newly assigned session answered (src/projects/scribe.mjs seedSession).
 * @typedef {{ ok: true, ya: boolean } | { ok: true, pendiente_kb: number } | { ok: false, reason: string }} SeedReply
 */

/**
 * POST /api/flujos/asignar (src/server/routes/projects.mjs, src/projects/changes.mjs assignSession). Failures can
 * carry `paso` ("crear_hilo": the new thread could not be created); `escriba` is added when the thread is known.
 * @typedef {{ ok: true, sin_cambios?: boolean, project?: string, hilo?: string | null, desde?: string | null, escriba?: SeedReply } | (Failure & { paso?: string })} AsignarReply
 */

/**
 * POST /api/flujos/desasignar (src/projects/changes.mjs unassignSession).
 * @typedef {{ ok: true, project: string } | Failure} DesasignarReply
 */

/**
 * POST /api/escriba/ahora (src/projects/scribe.mjs forceThread).
 * @typedef {{ ok: true, sessions: number } | Failure} EscribaAhoraReply
 */

/**
 * One finish job (src/projects/finish.mjs finishSession and finishStatus): close the tab first, then save (hilo and ficha, or the conversation straight into the ficha).
 * @typedef {object} FinishJob
 * @property {true} ok
 * @property {boolean} [ya] a job for the session was already running
 * @property {string} sid
 * @property {"hilo" | "ficha" | "cerrar" | "incognito"} modo "hilo" (project and thread), "ficha" (project, no thread), "cerrar" (no project), "incognito" (close and delete the local trace)
 * @property {string | null} project
 * @property {string | null} hilo
 * @property {string | null} hiloFile
 * @property {string | null} transcript
 * @property {boolean} live
 * @property {boolean} [panel] the session is a panel-owned one: closing it closes its process, there is no tab
 * @property {boolean} cerrar
 * @property {"inicio" | "hilo" | "ficha" | "aprendizajes" | "cerrar" | "borrar" | "listo" | "error"} paso
 * @property {string | null} detalle
 * @property {string} inicio
 * @property {string | null} fin set when the job ended
 * @property {string | null} error
 * @property {{ ok: boolean, result?: string, reason?: string } | null} [ficha_result] src/projects/scribe.mjs consolidateCard
 * @property {{ ok: boolean, result?: string, reason?: string } | null} [aprendizajes_result] src/projects/scribe.mjs learnSession (not fatal)
 * @property {{ ok: boolean, reason?: string } | null} [cerrar_result] src/automation/actions.mjs closeSession
 * @property {boolean} [archivada]
 * @property {{ ok: boolean, sid: string, borrados: string[], failed: string[], reason?: string } | null} [borrar_result] src/sessions/incognito.mjs deleteTrace (incognito mode)
 */

/**
 * POST /api/flujos/sesion/terminar and GET /api/flujos/sesion/<id>/terminar: the job, or why there is none
 * (finishSession: "session_invalida", "not_found", "sin_proyecto" when only saving a session with no project, "incognito" when only saving an incognito chat;
 * finishStatus: "sin_proceso").
 * @typedef {FinishJob | Failure} FinishReply
 */

/**
 * One commit of the history of flujos/ (src/projects/history.mjs HistoryItem).
 * @typedef {{ hash: string, full: string, fecha: string, actor: string, asunto: string, accion: string | null, proyecto: string | null, hilo: string | null, desde: string | null, archivos: { estado: string, path: string }[] }} HistoryItem
 */

/**
 * GET /api/flujos/historial (src/projects/history.mjs listHistory): `on` false when the history is off or not started.
 * @typedef {{ on: boolean, items: HistoryItem[], error?: string }} HistorialReply
 */

/**
 * GET /api/flujos/historial/diff (src/projects/history.mjs diffCommit).
 * @typedef {{ ok: true, text: string } | { ok: false, reason: string }} DiffReply
 */

/**
 * POST /api/flujos/restaurar (src/projects/changes.mjs restoreVersion).
 * @typedef {{ ok: true, chars: number, archivo: string } | Failure} RestaurarReply
 */

/**
 * The reply of each POST route the Projects modules call, by URL (projects-dialogs.js api).
 * @typedef {{
 *   "/api/flujos/proyecto": CrearProyectoReply,
 *   "/api/flujos/hilo": CrearHiloReply,
 *   "/api/flujos/hilo/guardar": GuardarHiloReply,
 *   "/api/flujos/hilo/mover": MoverHiloReply,
 *   "/api/flujos/hilo/sacar": SacarHiloReply,
 *   "/api/flujos/liberar": LiberarReply,
 *   "/api/flujos/etiquetas": EtiquetasReply,
 *   "/api/flujos/historia": HistoriaReply,
 *   "/api/flujos/historia/lote": HistoriaLoteReply,
 *   "/api/flujos/historia/quitar": HistoriaQuitarReply,
 *   "/api/flujos/historia/refrescar": HistoriaRefrescarReply,
 *   "/api/flujos/asignar": AsignarReply,
 *   "/api/flujos/desasignar": DesasignarReply,
 *   "/api/flujos/sesion/terminar": FinishReply,
 *   "/api/escriba/ahora": EscribaAhoraReply,
 *   "/api/flujos/restaurar": RestaurarReply,
 *   "/api/flujos/hilo/estado": EstadoHiloReply,
 *   "/api/flujos/ajustes": AjustesReply,
 *   "/api/flujos/instrucciones": InstruccionesReply,
 *   "/api/flujos/instrucciones/proponer": ProponerReply,
 *   "/api/herencia": HerenciaReply,
 * }} PostReplies
 */

export {};
