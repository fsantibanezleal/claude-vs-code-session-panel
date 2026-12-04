/**
 * Projects (a card plus threads), the scribe, the git history of the projects folder, inheritance ("Seguir desde la
 * ficha"), learnings and the unassigned chats ("sueltos"). Source: src/projects/*.mjs (model.mjs, changes.mjs,
 * scribe.mjs, finish.mjs, history.mjs, inheritance.mjs, thread-states.mjs, unassigned.mjs), src/server/routes/projects.mjs
 * and the front-end typedefs src/web/js/project-types.js. A write never throws for a bad request: it answers
 * `{ ok: false, reason }` with status 200 (a few with 400 `parametros` or `mes inválido`).
 */
import { z } from "zod";
import { Failure, IsoTime, Month, OkOnly, OpenUrl, SessionId, SessionState } from "./common.ts";

/** A work item (story) as the cache of src/integrations/ado.mjs holds it; `url` is null with the integration off. */
export const Story = z.looseObject({
  id: z.number(),
  url: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  assigned: z.string().nullable().optional(),
  at: IsoTime.optional().describe("when ADO was last read"),
  error: z.string().optional().describe("why the last read failed"),
  error_at: IsoTime.optional(),
  vinculada: z.string().optional().describe("YYYY-MM-DD the story was linked (only on linked stories)"),
});
export type Story = z.infer<typeof Story>;

export const PrProvider = z.enum(["ado", "github"]);

/** A PR a chat cites. */
const ChatPr = z.object({ provider: PrProvider, repo: z.string(), id: z.number(), url: z.string().optional() });

/**
 * A live or recent session behind a thread (model.mjs sessionInfo). When a live chat of the thread exists, the server
 * replaces it with that chat spread in (model.mjs line 444) and `via: "chat"`: the chat fields below then come with it.
 * Neither project-types.js nor model.mjs declare them (finding F-SessionInfo).
 */
export const SessionInfo = z.object({
  session_id: SessionId,
  title: z.string().nullable(),
  state: SessionState,
  alive: z.boolean(),
  open_url: OpenUrl,
  last_activity: IsoTime.nullable(),
  via: z.enum(["archivo", "chat"]).optional(),
  hilo: z.string().nullable().optional(),
  first_prompt: z.string().optional(),
  asks_question: z.boolean().optional(),
  prs: z.array(ChatPr).optional(),
  note: z.string().nullable().optional(),
  note_kind: z.string().nullable().optional(),
  via_us: z.number().nullable().optional(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;

/** The scribe's state for one thread (scribe.mjs annotate). */
export const HiloEscriba = z.object({
  on: z.boolean(),
  last_run: IsoTime.nullable(),
  pending_kb: z.number(),
  sessions: z.number(),
  running: z.boolean(),
  error: z.string().nullable(),
  cost_usd: z.number(),
  passes: z.number(),
  forced: z.boolean(),
});
export type HiloEscriba = z.infer<typeof HiloEscriba>;

/** A PR a thread's chats cite, with what the panel knows of it (thread-states.mjs threadPrs). */
export const ThreadPr = z.object({
  provider: PrProvider,
  repo: z.string(),
  id: z.number(),
  url: z.string().optional(),
  key: z.string().describe('"repo#id"'),
  state: z
    .object({ key: z.string(), label: z.string().optional(), detail: z.string().optional() })
    .nullable()
    .describe("null while the PR cache has no data yet"),
  title: z.string().nullable(),
});
export type ThreadPr = z.infer<typeof ThreadPr>;

/** The state of a thread (thread-states.mjs threadState). */
export const ThreadStateName = z.enum(["te_espera", "trabajando", "revision", "aterrizando", "quieto", "resuelto"]);
export type ThreadStateName = z.infer<typeof ThreadStateName>;

export const ThreadOverview = z.object({
  estado: ThreadStateName,
  motivo: z.string().describe("why, in words"),
  prs: z.array(ThreadPr),
});
export type ThreadOverview = z.infer<typeof ThreadOverview>;

/** How a chat came to be in a project. "suelto": in the "sueltos" project because no other took it. */
export const ChatVia = z.enum(["asignada", "origen", "nombre", "us", "suelto"]);

/** A chat that belongs to a project (model.mjs ProjectChat). */
export const Chat = z.object({
  session_id: SessionId,
  title: z.string().nullable(),
  state: SessionState,
  alive: z.boolean(),
  open_url: OpenUrl,
  last_activity: IsoTime.nullable(),
  hilo: z.string().nullable(),
  first_prompt: z.string(),
  asks_question: z.boolean().describe("the last turn ended with a question"),
  prs: z.array(ChatPr).describe("the PRs the chat cites"),
  note: z.string().nullable(),
  note_kind: z.string().nullable().describe('"bloqueo", "validacion", "listo", "info" or null'),
  via: ChatVia,
  via_us: z.number().nullable().optional().describe('the linked story that brought it in (via "us")'),
  tema: z.string().nullable().optional().describe('"sueltos" only: the topic the index gives the chat'),
  resumen: z.string().nullable().optional().describe('"sueltos" only: its one-line summary'),
});
export type Chat = z.infer<typeof Chat>;

/** One thread of a project, without its text (the route drops `markdown`; it is asked with /api/flujos/texto). */
export const Hilo = z.object({
  name: z.string(),
  session: z.string().describe("first 8 characters of the origin session id, or an empty string"),
  estado: z.string(),
  file: z.string(),
  exists: z.boolean(),
  chars: z.number(),
  over: z.boolean(),
  mtime: IsoTime.nullable(),
  session_info: SessionInfo.nullable(),
  chats: z.array(Chat),
  escriba: HiloEscriba,
  overview: ThreadOverview.optional().describe("GET /api/flujos adds it (thread-states.mjs annotateStates)"),
});
export type Hilo = z.infer<typeof Hilo>;

/** A manual reservation line of the card (model.mjs parseReservas). */
export const Reserva = z.object({
  raw: z.string(),
  at: IsoTime.nullable(),
  age_h: z.number().nullable(),
  stale: z.boolean(),
  hilo: z.string(),
  target: z.string(),
  motivo: z.string(),
});
export type Reserva = z.infer<typeof Reserva>;

/** The fixed rules of a project (instrucciones.md): the route leaves out the text. */
export const Instrucciones = z.object({
  path: z.string(),
  exists: z.boolean(),
  chars: z.number(),
  mtime: IsoTime.nullable(),
  over: z.boolean(),
});
export type Instrucciones = z.infer<typeof Instrucciones>;

export const AlertMode = z.enum(["normal", "turnos", "solo_input"]);
export type AlertMode = z.infer<typeof AlertMode>;

/** One project of `GET /api/flujos` (model.mjs listProjects; the route merges the stories' ADO info, drops `markdown`). */
export const Project = z.object({
  slug: z.string(),
  title: z.string(),
  updated: z.string().nullable(),
  estado: z.string(),
  path: z.string(),
  ficha_path: z.string(),
  ficha_chars: z.number(),
  ficha_over: z.boolean(),
  ficha_mtime: IsoTime.nullable(),
  bloqueos: z.array(z.string()),
  inconsistencias: z.array(z.string()),
  proximos: z.array(z.string()),
  reservas: z.array(Reserva),
  hilos: z.array(Hilo),
  chats: z.array(Chat),
  etiquetas: z.array(z.string()),
  historias: z.array(Story),
  asignadas: z
    .array(
      z.object({ id: z.string(), hilo: z.string().nullable().optional(), asignada: z.string().nullable().optional() }),
    )
    .describe("chats assigned from the panel (proyecto.json)"),
  hilos_meta: z
    .record(z.string(), z.object({ resuelto: IsoTime.nullable(), reabierto: IsoTime.nullable() }))
    .describe("manual marks per thread (proyecto.json hilos)"),
  archivado: z.string().nullable().describe("the day the project was archived, or null"),
  avisos: AlertMode.describe("alerts of the project's chats"),
  perfil: z.string().nullable().describe("the project's default task profile id, or null"),
  instrucciones: Instrucciones,
  overview: z
    .object({ conteo: z.record(ThreadStateName, z.number()), te_espera: z.number() })
    .optional()
    .describe("how many threads are in each state"),
  us_detectadas: z.array(Story).describe("stories the card or threads quote and that are not linked"),
  sueltos: z.literal(true).optional().describe("the special project that gathers the chats no other project took"),
});
export type Project = z.infer<typeof Project>;

/** One session of a clash (activity/clashes.mjs resumen). */
export const ClashSession = z.object({
  session_id: SessionId,
  title: z.string(),
  state: SessionState,
  alive: z.boolean(),
  open_url: OpenUrl,
  git_branch: z.string().nullable(),
  archivos: z.array(z.string()),
});
export type ClashSession = z.infer<typeof ClashSession>;

/** A clash between open sessions (clashes.mjs detectClashes): the same file ("archivo") or repository ("repo", file null). */
export const Choque = z.object({
  nivel: z.enum(["archivo", "repo"]),
  repo: z.string(),
  file: z.string().nullable(),
  sesiones: z.array(ClashSession),
});
export type Choque = z.infer<typeof Choque>;

/** `GET /api/choques?ruta=&horas=&excluir=`: the clashes, and the other open sessions that already edited that path or repo. */
export const ClashesPayload = z.object({
  choques: z.array(Choque),
  otras: z.array(ClashSession.extend({ nivel: z.enum(["archivo", "repo"]) })),
});
export type ClashesPayload = z.infer<typeof ClashesPayload>;

/** State of the git history of the projects folder (history.mjs historyStatus). */
export const HistoryStatus = z.object({
  on: z.boolean(),
  ready: z.boolean(),
  error: z.string().nullable(),
  last_commit: z.object({ hash: z.string(), at: IsoTime, subject: z.string() }).nullable(),
});
export type HistoryStatus = z.infer<typeof HistoryStatus>;

/** What the index of the chats without a project reports (unassigned.mjs unassignedStatus). */
export const SueltosStatus = z.object({
  chats: z.number(),
  por_resumir: z.number(),
  sin_resumir: z.number(),
  antiguos: z.object({ at: IsoTime, sembrados: z.number() }).nullable(),
  costo_usd: z.number(),
});
export type SueltosStatus = z.infer<typeof SueltosStatus>;

/** `GET /api/flujos` (routes/projects.mjs, built by model.mjs listProjects and scribe.mjs annotate). */
export const ProjectsPayload = z.object({
  dir: z.string(),
  limits: z.object({ ficha: z.number(), hilo: z.number(), instrucciones: z.number() }),
  stale_hours: z.number(),
  generated_at: IsoTime,
  projects: z.array(Project),
  historial: HistoryStatus,
  etiquetas: z.array(z.string()),
  choques: z.array(Choque),
  escriba: z.object({
    on: z.boolean(),
    model: z.string(),
    running: z.object({ sid: SessionId, project: z.string(), hilo: z.string(), since: IsoTime }).nullable(),
    sueltos: SueltosStatus,
  }),
});
export type ProjectsPayload = z.infer<typeof ProjectsPayload>;

/** The month's cost of one thread (routes/projects.mjs groupCostsByProject). */
export const CostoHilo = z.object({
  usd: z.number(),
  mensajes: z.number(),
  sesiones: z.number(),
  usd_por_mensaje: z.number().nullable(),
});
export type CostoHilo = z.infer<typeof CostoHilo>;

/** The month's cost of one project. */
export const CostoProyecto = z.object({
  usd: z.number(),
  mensajes: z.number(),
  recache_usd: z.number(),
  sesiones: z.number(),
  por_hilo: z.record(z.string(), CostoHilo),
  sin_hilo_usd: z.number(),
  usd_por_mensaje: z.number().nullable(),
});
export type CostoProyecto = z.infer<typeof CostoProyecto>;

/** `GET /api/flujos/costos?mes=YYYY-MM`: the equivalent API cost per project and thread, or 400 `mes inválido`. */
export const CostosPayload = z.union([
  z.object({
    ok: z.literal(true),
    mes: Month,
    generado: IsoTime,
    total_usd: z.number(),
    fuera_de_proyectos_usd: z.number(),
    proyectos: z.record(z.string(), CostoProyecto),
  }),
  Failure,
]);
export type CostosPayload = z.infer<typeof CostosPayload>;

/** `GET /api/flujos/avisos`: the alerts of the sessions of projects whose alerts are not "normal" ("silencio": archived). */
export const AlertsPayload = z.record(z.string(), z.enum(["turnos", "solo_input", "silencio"]));
export type AlertsPayload = z.infer<typeof AlertsPayload>;

/** `GET /api/flujos/texto?project=&file=`: the card (file empty), a thread, or the instructions (`@instrucciones`). */
export const TextoReply = z.union([z.object({ ok: z.literal(true), text: z.string() }), Failure]);
export type TextoReply = z.infer<typeof TextoReply>;

/** A suggested project for a session (suggest.mjs puntuar). */
export const Sugerencia = z.object({
  project: z.string(),
  title: z.string(),
  score: z.number(),
  hilo: z.string().nullable(),
  motivos: z.array(z.string()),
});
export type Sugerencia = z.infer<typeof Sugerencia>;

/** Where a session belongs (suggest.mjs suggestAssignments): its project, or the best suggestions (incognito has none). */
export const Asignacion = z.union([
  z.object({
    project: z.string(),
    title: z.string(),
    hilo: z.string().nullable(),
    via: z.enum(["asignada", "origen", "nombre", "us"]),
  }),
  z.object({ project: z.null(), incognito: z.literal(true).optional(), sugerencias: z.array(Sugerencia) }),
]);
export type Asignacion = z.infer<typeof Asignacion>;

/** `GET /api/flujos/sesiones`: the assignment of every session of the last 7 days and the projects one can be assigned to. */
export const AsignacionesPayload = z.object({
  asignaciones: z.record(z.string(), Asignacion),
  proyectos: z.array(
    z.object({ slug: z.string(), title: z.string(), etiquetas: z.array(z.string()), hilos: z.array(z.string()) }),
  ),
});
export type AsignacionesPayload = z.infer<typeof AsignacionesPayload>;

// ---------- write routes: bodies and replies ----------

/** Failure of a write that can name the failed step (`paso`) or carry a fresh `mtime` and text (`cambiado`). */
const FailureWith = <T extends z.ZodRawShape>(extra: T) => Failure.extend(extra);

/** `POST /api/flujos/proyecto` body (slug, title, goal, seed lines, tags). */
export const CreateProjectBody = z.object({
  slug: z.string(),
  title: z.string(),
  objetivo: z.string().optional(),
  semillas: z.array(z.string()).optional(),
  etiquetas: z.array(z.string()).optional(),
});
export type CreateProjectBody = z.infer<typeof CreateProjectBody>;
export const CreateProjectReply = z.union([
  z.object({
    ok: z.literal(true),
    slug: z.string(),
    title: z.string(),
    ficha_path: z.string(),
    semillas: z.array(z.string()),
  }),
  Failure,
]);
export type CreateProjectReply = z.infer<typeof CreateProjectReply>;

export const CreateThreadBody = z.object({ project: z.string(), name: z.string(), objetivo: z.string().optional() });
export type CreateThreadBody = z.infer<typeof CreateThreadBody>;
export const CreateThreadReply = z.union([
  z.object({ ok: z.literal(true), existed: z.boolean(), name: z.string() }),
  Failure,
]);
export type CreateThreadReply = z.infer<typeof CreateThreadReply>;

/** `POST /api/flujos/hilo/guardar` (limit 200000 bytes). Failure `cambiado`: the scribe rewrote the thread meanwhile. */
export const SaveThreadBody = z.object({
  project: z.string(),
  file: z.string(),
  markdown: z.string(),
  mtime: IsoTime.nullable().optional(),
});
export type SaveThreadBody = z.infer<typeof SaveThreadBody>;
export const SaveThreadReply = z.union([
  z.object({ ok: z.literal(true), chars: z.number(), over: z.boolean(), mtime: IsoTime }),
  FailureWith({ mtime: IsoTime.optional(), markdown: z.string().nullable().optional() }),
]);
export type SaveThreadReply = z.infer<typeof SaveThreadReply>;

export const MoveThreadBody = z.object({ project: z.string(), file: z.string(), destino: z.string() });
export const MoveThreadReply = z.union([z.object({ ok: z.literal(true), moved_to: z.string() }), Failure]);
export type MoveThreadReply = z.infer<typeof MoveThreadReply>;

export const ArchiveThreadBody = z.object({ project: z.string(), file: z.string() });
export const ArchiveThreadReply = z.union([
  z.object({ ok: z.literal(true), archived_to: z.string(), row: z.string().nullable() }),
  Failure,
]);
export type ArchiveThreadReply = z.infer<typeof ArchiveThreadReply>;

export const ReleaseBody = z.object({ project: z.string(), line: z.union([z.string(), z.number()]) });
export const ReleaseReply = z.union([OkOnly, Failure]);
export type ReleaseReply = z.infer<typeof ReleaseReply>;

export const TagsBody = z.object({ project: z.string(), etiquetas: z.array(z.string()) });
export const TagsReply = z.union([
  z.object({ ok: z.literal(true), etiquetas: z.array(z.string()), sin_cambios: z.boolean().optional() }),
  Failure,
]);
export type TagsReply = z.infer<typeof TagsReply>;

/** `POST /api/flujos/historia`: `info` is what ADO answered for the work item (it carries `error` when the read failed). */
export const LinkStoryBody = z.object({ project: z.string(), id: z.union([z.number(), z.string()]) });
export const LinkStoryReply = z.union([z.object({ ok: z.literal(true), id: z.number(), info: Story }), Failure]);
export type LinkStoryReply = z.infer<typeof LinkStoryReply>;

export const LinkStoriesBody = z.object({ project: z.string(), ids: z.array(z.union([z.number(), z.string()])) });
export const LinkStoriesReply = z.union([
  z.object({ ok: z.literal(true), ids: z.array(z.number()), sin_cambios: z.boolean().optional() }),
  Failure,
]);
export type LinkStoriesReply = z.infer<typeof LinkStoriesReply>;

export const UnlinkStoryBody = z.object({ project: z.string(), id: z.union([z.number(), z.string()]) });
export const UnlinkStoryReply = z.union([z.object({ ok: z.literal(true), id: z.number() }), Failure]);
export type UnlinkStoryReply = z.infer<typeof UnlinkStoryReply>;

export const RefreshStoriesBody = z.object({ project: z.string() });
export const RefreshStoriesReply = z.union([z.object({ ok: z.literal(true), n: z.number() }), Failure]);
export type RefreshStoriesReply = z.infer<typeof RefreshStoriesReply>;

export const ThreadStateBody = z.object({ project: z.string(), hilo: z.string(), resuelto: z.boolean() });
export const ThreadStateReply = z.union([
  z.object({ ok: z.literal(true), hilo: z.string(), resuelto: z.boolean() }),
  Failure,
]);
export type ThreadStateReply = z.infer<typeof ThreadStateReply>;

/** `POST /api/flujos/ajustes`: only the keys present change. */
export const SettingsBody = z.object({
  project: z.string(),
  archivado: z.union([z.boolean(), z.string(), z.null()]).optional(),
  avisos: z.string().optional(),
  perfil: z.string().nullable().optional(),
});
export type SettingsBody = z.infer<typeof SettingsBody>;
export const SettingsReply = z.union([
  z.object({
    ok: z.literal(true),
    sin_cambios: z.boolean().optional(),
    archivado: z.string().nullable().optional(),
    avisos: z.string().optional(),
    perfil: z.string().nullable().optional(),
  }),
  Failure,
]);
export type SettingsReply = z.infer<typeof SettingsReply>;

/** `POST /api/flujos/instrucciones` (limit 80000 bytes). Failure `cambio_en_disco` carries the current `mtime`; `muy_largo` the `max`. */
export const SaveInstructionsBody = z.object({
  project: z.string(),
  markdown: z.string(),
  mtime: IsoTime.nullable().optional(),
});
export type SaveInstructionsBody = z.infer<typeof SaveInstructionsBody>;
export const SaveInstructionsReply = z.union([
  z.object({
    ok: z.literal(true),
    chars: z.number().optional(),
    mtime: IsoTime.optional(),
    borrado: z.literal(true).optional(),
    sin_cambios: z.literal(true).optional(),
  }),
  FailureWith({ mtime: IsoTime.nullable().optional(), max: z.number().optional() }),
]);
export type SaveInstructionsReply = z.infer<typeof SaveInstructionsReply>;

/** `POST /api/flujos/instrucciones/proponer`: a draft by the scribe, saved nowhere (400 `parametros` for a bad project). */
export const ProposeInstructionsBody = z.object({ project: z.string() });
export const ProposeInstructionsReply = z.union([
  z.object({ ok: z.literal(true), markdown: z.string(), chars: z.number(), cost: z.number() }),
  Failure,
]);
export type ProposeInstructionsReply = z.infer<typeof ProposeInstructionsReply>;

/** What seeding the scribe for a newly assigned session answered (scribe.mjs seedSession). */
export const SeedReply = z.union([
  z.object({ ok: z.literal(true), ya: z.boolean() }),
  z.object({ ok: z.literal(true), pendiente_kb: z.number() }),
  Failure,
]);
export type SeedReply = z.infer<typeof SeedReply>;

/** `POST /api/flujos/asignar`: `paso` names the failed step; `escriba` is added when the thread is known. */
export const AssignBody = z.object({
  session: SessionId,
  project: z.string(),
  hilo: z.string().nullable().optional(),
  nuevo_hilo: z.string().optional(),
  objetivo: z.string().optional(),
  reciente: z.boolean().optional(),
});
export type AssignBody = z.infer<typeof AssignBody>;
export const AssignReply = z.union([
  z.object({
    ok: z.literal(true),
    sin_cambios: z.boolean().optional(),
    project: z.string().optional(),
    hilo: z.string().nullable().optional(),
    desde: z.string().nullable().optional(),
    escriba: SeedReply.optional(),
  }),
  FailureWith({ paso: z.string().optional() }),
]);
export type AssignReply = z.infer<typeof AssignReply>;

export const UnassignBody = z.object({ session: SessionId });
export const UnassignReply = z.union([z.object({ ok: z.literal(true), project: z.string() }), Failure]);
export type UnassignReply = z.infer<typeof UnassignReply>;

/** `GET /api/flujos/sesion/<id>`: the scribe's state for that session (scribe.mjs SessionScribeStatus). */
export const SessionScribeStatus = z.union([
  z.object({ on: z.boolean(), conocida: z.literal(false) }),
  z.object({
    on: z.boolean(),
    conocida: z.literal(true),
    project: z.string().optional(),
    hilo: z.string().optional(),
    pendiente_kb: z.number(),
    al_dia: z.boolean(),
    corriendo: z.boolean(),
    en_cola: z.boolean(),
    status: z.string(),
    error: z.string().nullable(),
    last_run: IsoTime.nullable(),
    result: z.string().nullable(),
  }),
]);
export type SessionScribeStatus = z.infer<typeof SessionScribeStatus>;

/** `POST /api/flujos/sesion/guardar` body: forces the scribe pass of a session. Its answer is a seed-like `{ ok, ... }`. */
export const ForceSessionBody = z.object({ session: SessionId });
export const ForceSessionReply = z.union([z.looseObject({ ok: z.literal(true) }), Failure]);

/** `POST /api/escriba/ahora`. */
export const ForceThreadBody = z.object({ project: z.string(), hilo: z.string() });
export const ForceThreadReply = z.union([z.object({ ok: z.literal(true), sessions: z.number() }), Failure]);
export type ForceThreadReply = z.infer<typeof ForceThreadReply>;

const StepResult = z.object({ ok: z.boolean(), result: z.string().optional(), reason: z.string().optional() });

/** One finish job (finish.mjs finishSession and finishStatus): close the tab first, then save. */
export const FinishJob = z.object({
  ok: z.literal(true),
  ya: z.boolean().optional().describe("a job for the session was already running"),
  sid: SessionId,
  modo: z.enum(["hilo", "ficha", "cerrar", "incognito"]),
  project: z.string().nullable(),
  hilo: z.string().nullable(),
  hiloFile: z.string().nullable(),
  transcript: z.string().nullable(),
  live: z.boolean(),
  panel: z.boolean().optional().describe("the session is a panel-owned one: closing it closes its process"),
  cerrar: z.boolean(),
  paso: z.enum(["inicio", "hilo", "ficha", "aprendizajes", "cerrar", "borrar", "listo", "error"]),
  detalle: z.string().nullable(),
  inicio: IsoTime,
  fin: IsoTime.nullable().describe("set when the job ended"),
  error: z.string().nullable(),
  ficha_result: StepResult.nullable().optional(),
  aprendizajes_result: StepResult.nullable().optional(),
  cerrar_result: z.looseObject({ ok: z.boolean(), reason: z.string().optional() }).nullable().optional(),
  archivada: z.boolean().optional(),
  borrar_result: z
    .object({
      ok: z.boolean(),
      sid: SessionId,
      borrados: z.array(z.string()),
      failed: z.array(z.string()),
      reason: z.string().optional(),
    })
    .nullable()
    .optional(),
});
export type FinishJob = z.infer<typeof FinishJob>;

/** `POST /api/flujos/sesion/terminar` body: `cerrar` defaults to true. */
export const FinishBody = z.object({ session: SessionId, cerrar: z.boolean().optional() });
export type FinishBody = z.infer<typeof FinishBody>;

/** The job, or why there is none (`session_invalida`, `not_found`, `sin_proyecto`, `incognito`, `sin_proceso`). */
export const FinishReply = z.union([FinishJob, Failure]);
export type FinishReply = z.infer<typeof FinishReply>;

/** One commit of the history of the projects folder (history.mjs HistoryItem). */
export const HistoryItem = z.object({
  hash: z.string(),
  full: z.string(),
  fecha: IsoTime,
  actor: z.string(),
  asunto: z.string(),
  accion: z.string().nullable(),
  proyecto: z.string().nullable(),
  hilo: z.string().nullable(),
  desde: z.string().nullable(),
  archivos: z.array(z.object({ estado: z.string(), path: z.string() })),
});
export type HistoryItem = z.infer<typeof HistoryItem>;

/** `GET /api/flujos/historial`: `on` false when the history is off or not started; a bad `limit` may answer a failure. */
export const HistorialReply = z.union([
  z.object({ on: z.boolean(), items: z.array(HistoryItem), error: z.string().optional() }),
  Failure,
]);
export type HistorialReply = z.infer<typeof HistorialReply>;

/** `GET /api/flujos/historial/diff?hash=&file=`. */
export const DiffReply = z.union([z.object({ ok: z.literal(true), text: z.string() }), Failure]);
export type DiffReply = z.infer<typeof DiffReply>;

/** `POST /api/flujos/restaurar` body: a card, thread or proyecto.json to its version in a commit. */
export const RestoreBody = z.object({ hash: z.string(), file: z.string() });
export const RestoreReply = z.union([
  z.object({ ok: z.literal(true), chars: z.number(), archivo: z.string() }),
  Failure,
]);
export type RestoreReply = z.infer<typeof RestoreReply>;

/** `POST /api/herencia` body: "Seguir desde la ficha", the new session inherits from `parent`. */
export const InheritBody = z.object({
  parent: SessionId,
  project: z.string().nullable().optional(),
  hilo: z.string().nullable().optional(),
});
export type InheritBody = z.infer<typeof InheritBody>;
/** `marca` is the text the new session's first message must carry. */
export const InheritReply = z.object({ ok: z.boolean(), reason: z.string().optional(), marca: z.string().optional() });
export type InheritReply = z.infer<typeof InheritReply>;

/** `GET /api/herencia`: `{ child: parent }` of the last inheritances applied. */
export const InheritancesPayload = z.record(z.string(), z.string());
export type InheritancesPayload = z.infer<typeof InheritancesPayload>;
