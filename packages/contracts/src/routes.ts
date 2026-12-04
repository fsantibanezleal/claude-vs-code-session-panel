/**
 * The route table (spec section 3): one entry per route the server serves today, with its method, path (as served,
 * `:param` placeholders), query and body schemas, response schema (including the documented failure union of a route
 * that answers `200 { ok: false, reason }`), the non-200 answers it documents, auth, feature switch and body limit.
 * The contract test drives the real server through every entry and compares the table with the router's registered
 * routes: a route served but missing here, or listed here but not served, fails it.
 *
 * Source of truth: src/server/routes/{page,sessions,projects,lan,jefe,jarvis}.mjs and src/server/http.mjs. The router
 * answers a few things for every route before a handler runs (see `ROUTER_FAILURES`): 403 for a wrong or missing write
 * token or a request from another site, 400 and 413 for a body that cannot be read, 421 for a Host that is not the
 * panel's, 405 for a wrong method. Every POST needs the write token today and no GET does (finding S7, kept).
 */
import { z } from "zod";
import { DayActivity } from "./activity.ts";
import { AutoAcceptStatus, LocateReply, OpenChatBody, SnapshotReply, VsActionReply, VsState } from "./automation.ts";
import { BodyRejected, Day, Failure, Month, RouterForbidden } from "./common.ts";
import { Diagnostics, PublicConfig } from "./config.ts";
import { MonthAnalysis } from "./costs.ts";
import { LiveNotice } from "./events.ts";
import { GitInfo } from "./git.ts";
import {
  JarvisResetReply,
  JarvisStatus,
  JarvisTalkBody,
  JarvisTalkReply,
  JefeBody,
  JefeLaunchBody,
  JefeLaunchReply,
  JefeReply,
} from "./jefe.ts";
import {
  LanActivateBody,
  LanActivateReply,
  LanPairing,
  LanPcOnly,
  LanRevokeBody,
  LanRevokeReply,
  LanStatus,
} from "./lan.ts";
import {
  MotorReply,
  NewSessionReply,
  PanelAnswerReply,
  PanelReply,
  PanelSendReply,
  PanelSleepReply,
  TaskAction,
  ToPanelReply,
  ToVscodeReply,
} from "./panel.ts";
import { PendingPayload, PendingReply } from "./pending.ts";
import {
  PermissionDecideBody,
  PermissionDecideReply,
  PermissionMode,
  PermissionModeBody,
  PermissionsState,
} from "./permissions.ts";
import {
  AlertsPayload,
  ArchiveThreadBody,
  ArchiveThreadReply,
  AsignacionesPayload,
  AssignBody,
  AssignReply,
  ClashesPayload,
  CostosPayload,
  CreateProjectBody,
  CreateProjectReply,
  CreateThreadBody,
  CreateThreadReply,
  DiffReply,
  FinishBody,
  FinishReply,
  ForceSessionBody,
  ForceSessionReply,
  ForceThreadBody,
  ForceThreadReply,
  HistorialReply,
  InheritancesPayload,
  InheritBody,
  InheritReply,
  LinkStoriesBody,
  LinkStoriesReply,
  LinkStoryBody,
  LinkStoryReply,
  MoveThreadBody,
  MoveThreadReply,
  ProjectsPayload,
  ProposeInstructionsBody,
  ProposeInstructionsReply,
  RefreshStoriesBody,
  RefreshStoriesReply,
  ReleaseBody,
  ReleaseReply,
  RestoreBody,
  RestoreReply,
  SaveInstructionsBody,
  SaveInstructionsReply,
  SaveThreadBody,
  SaveThreadReply,
  SessionScribeStatus,
  SettingsBody,
  SettingsReply,
  TagsBody,
  TagsReply,
  TextoReply,
  ThreadStateBody,
  ThreadStateReply,
  UnassignBody,
  UnassignReply,
  UnlinkStoryBody,
  UnlinkStoryReply,
} from "./projects.ts";
import { SearchPayload } from "./search.ts";
import {
  ActionResult,
  AttachmentResult,
  MetaRow,
  SessionDetail,
  SessionMetaPatch,
  SessionNotFound,
  SessionRow,
  SessionsPayload,
} from "./sessions.ts";

// ---------- query parameters, coerced from strings ----------
// The server never rejects a query value: it clamps a number into its range, falls back to the default for one that is
// not a number, and ignores what it does not know. The schemas describe the intended values; a client that validates
// requests with them is stricter than the server on purpose.

/** A number in a query string, clamped by the server to `min..max`. */
const num = (min: number, max: number) => z.coerce.number().min(min).max(max).optional();

export const SessionsQuery = z.object({
  hours: num(1, 168).describe("window in hours, default 12"),
  archivadas: z.enum(["0", "1"]).optional().describe("1 includes archived sessions"),
  pausa_h: num(0.25, 168).describe("hours without activity after which a session counts as paused"),
  conflicto_h: num(1, 168).describe("window in hours for edit conflicts"),
});
export const ClashesQuery = z.object({
  ruta: z.string().optional().describe('a path, "repo", "repo/folder" or "repo/folder/file"'),
  horas: num(1, 72),
  excluir: z.string().optional().describe("id or prefix of the session that asks"),
});
export const MonthQuery = z.object({
  mes: Month.optional().describe("YYYY-MM, default the current month"),
  forzar: z.enum(["0", "1"]).optional().describe("1 recomputes instead of using the cache (costs only)"),
});
export const DayQuery = z.object({ dia: Day.optional().describe("YYYY-MM-DD, default today") });
export const SearchQuery = z.object({ q: z.string().max(200).optional(), dias: num(1, 120).describe("default 14") });
export const DetailQuery = z.object({ turnos: num(1, 400).describe("default 8") });
export const AttachmentQuery = z.object({
  name: z.string().optional().describe("the file name, made safe by the server"),
});
export const AutoAcceptQuery = z.object({ limit: num(1, 200).describe("events to list, default 50") });
export const TextQuery = z.object({
  project: z.string(),
  file: z.string().optional().describe('empty: the card; "@instrucciones"; or a thread file name ending in .md'),
});
export const HistoryQuery = z.object({
  project: z.string().optional(),
  file: z.string().optional().describe("a path relative to the projects folder"),
  limit: z.coerce.number().optional(),
});
export const HistoryDiffQuery = z.object({ hash: z.string(), file: z.string().optional() });

/** How the body of an answer is to be read: JSON, or text of another kind that no JSON schema describes. */
export type ResponseKind = "json" | "html" | "text" | "markdown" | "sse" | "raw";

/** The route table entry (spec section 3, plus `kind`, `failures`, `requestKind` and `description`). */
export interface RouteSpec<Q = unknown, B = unknown, R = unknown> {
  /** Stable identifier, for example `"sessions.list"`. */
  id: string;
  method: "GET" | "POST";
  /** Exactly as served today, with `:param` placeholders (the router matches them with a regular expression). */
  path: string;
  /** Query parameters, coerced from strings. */
  query?: z.ZodType<Q>;
  /** The JSON body of a POST. */
  body?: z.ZodType<B>;
  /** `json` (default) unless the route answers a page, plain text, Markdown, SSE or a file. */
  kind: ResponseKind;
  /** The body is JSON (default) or raw bytes (`adjunto`). */
  requestKind?: "json" | "binary";
  /** The success answer, with the documented `200 { ok: false }` failure union where the route answers one. */
  response: z.ZodType<R>;
  /** Documented answers with another status than 200, by status. */
  failures?: Record<number, z.ZodType>;
  /** Today every POST needs the write token (`X-Monitor-Token`) and no GET does. */
  auth: "none" | "token";
  /** The config switch that enables the route (cliSessions, keyboard, jefe, jarvis). */
  feature?: string;
  /** Request body limit in bytes (the router's default is 8192). */
  bodyLimit?: number;
  description: string;
}

/** What the router itself answers before a handler runs, for every POST. */
export const ROUTER_FAILURES: Record<number, z.ZodType> = {
  400: BodyRejected,
  403: RouterForbidden,
  413: BodyRejected,
};

const get = <R, Q = unknown>(
  spec: Omit<RouteSpec<Q, never, R>, "method" | "auth" | "kind"> & { kind?: ResponseKind },
) => ({ kind: "json", auth: "none", method: "GET", ...spec }) as RouteSpec<Q, never, R>;

const post = <R, B = unknown, Q = unknown>(
  spec: Omit<RouteSpec<Q, B, R>, "method" | "auth" | "kind" | "failures"> & {
    failures?: Record<number, z.ZodType>;
    kind?: ResponseKind;
  },
) =>
  ({
    kind: "json",
    auth: "token",
    method: "POST",
    ...spec,
    failures: { ...ROUTER_FAILURES, ...spec.failures },
  }) as RouteSpec<Q, B, R>;

/** The failures of the routes that go through `withManager` (src/server/routes/sessions.mjs): the error's own status. */
const MANAGER_FAILURES = { 400: Failure, 404: Failure, 409: Failure };
/** A plain-text answer (`method no permitido`, `no encontrado`) the router or a handler writes with a 4xx status. */
const PlainText = z.string();

const NoBody = z.object({});
const KB = 1024;

export const routes = {
  // ---------- page and skeleton (routes/page.mjs) ----------
  pageRoot: get({
    id: "page.root",
    path: "/",
    kind: "html",
    response: z.string(),
    description:
      "The panel page with the per-boot write token and the public config embedded (a phone gets a 302 to /m).",
  }),
  pageMobile: get({
    id: "page.mobile",
    path: "/m",
    kind: "html",
    response: z.string(),
    description: "The phone page: same token and public config, its own script and styles.",
  }),
  pageIndex: get({
    id: "page.index",
    path: "/index.html",
    kind: "html",
    response: z.string(),
    description: "Alias of /.",
  }),
  health: get({
    id: "page.health",
    path: "/health",
    kind: "text",
    response: z.literal("ok"),
    description: "Liveness: the text ok.",
  }),
  config: get({
    id: "config.public",
    path: "/api/config",
    response: PublicConfig,
    description: "The public configuration.",
  }),
  diagnostics: get({
    id: "config.diagnostics",
    path: "/api/diagnostico",
    response: Diagnostics,
    description: "Version, effective paths and active integrations (no secrets).",
  }),
  vscodeState: get({
    id: "vscode.state",
    path: "/api/vscode",
    response: VsState,
    description: "VS Code state with its diagnosis, plus the open sessions a restart would cut.",
  }),
  vscodeShow: post({
    id: "vscode.show",
    path: "/api/vscode/mostrar",
    body: NoBody,
    response: VsActionReply,
    feature: "keyboard",
    description: "Makes the VS Code windows visible and brings them to the front.",
  }),
  vscodeRestart: post({
    id: "vscode.restart",
    path: "/api/vscode/reiniciar",
    body: z.object({ confirmar: z.literal(true), force: z.boolean().optional() }),
    response: VsActionReply,
    failures: { 400: Failure },
    feature: "keyboard",
    description: "Closes every Code.exe and opens it again; 400 reason confirmar without the explicit confirmation.",
  }),
  static: get({
    id: "page.static",
    path: "/static/:dir/:file",
    kind: "raw",
    response: z.string(),
    failures: { 404: PlainText },
    description: "Front-end files: only simple names inside web/js, web/css and web/img (dir is js, css or img).",
  }),
  view: get({
    id: "page.view",
    path: "/ver/:path",
    kind: "raw",
    response: z.string(),
    failures: { 404: PlainText },
    description:
      "A file a session generated, served in a sandbox (only those resolveServable allows); the path is the rest of the URL.",
  }),

  // ---------- sessions, activity, search, git (routes/sessions.mjs) ----------
  sessionsList: get({
    id: "sessions.list",
    path: "/api/sesiones",
    query: SessionsQuery,
    response: SessionsPayload,
    description: "Every session of the last `hours`, with clashes, engine and cache marks.",
  }),
  clashes: get({
    id: "sessions.clashes",
    path: "/api/choques",
    query: ClashesQuery,
    response: ClashesPayload,
    description: "Clashes between open sessions, and the others that already edited `ruta`.",
  }),
  today: get({
    id: "activity.today",
    path: "/api/hoy",
    kind: "markdown",
    response: z.string(),
    description: "The day summary grouped by repo, as Markdown.",
  }),
  costs: get({
    id: "costs.month",
    path: "/api/costos",
    query: MonthQuery,
    response: MonthAnalysis,
    failures: { 400: Failure },
    description: "Where the month's cost goes; 400 for a month that is not YYYY-MM.",
  }),
  activity: get({
    id: "activity.day",
    path: "/api/actividad",
    query: DayQuery,
    response: DayActivity,
    description: "The day's timeline, tokens and estimated cost per session.",
  }),
  search: get({
    id: "search.transcripts",
    path: "/api/buscar",
    query: SearchQuery,
    response: SearchPayload,
    description: "Search across every conversation.",
  }),
  git: get({
    id: "git.info",
    path: "/api/git",
    response: GitInfo,
    description: "Git state of the repos and PRs of the sessions.",
  }),
  pending: get({
    id: "pending.list",
    path: "/api/pendientes",
    response: PendingPayload,
    description: "Permissions and questions waiting for a decision (VS Code sessions and panel sessions).",
  }),
  sessionDetail: get({
    id: "sessions.detail",
    path: "/api/sesiones/:id/detalle",
    query: DetailQuery,
    response: SessionDetail,
    description: "The last exchanges of a session.",
  }),
  sessionRow: get({
    id: "sessions.row",
    path: "/api/sesiones/:id/fila",
    response: SessionRow,
    failures: { 404: SessionNotFound },
    description: "The row of any session, even an old one.",
  }),
  sessionPending: get({
    id: "sessions.pending",
    path: "/api/sesiones/:id/pendiente",
    response: PendingReply,
    description: "What a session waits for, classified, or { pending: false }.",
  }),
  sessionMeta: post({
    id: "sessions.meta",
    path: "/api/sesiones/:id/meta",
    body: SessionMetaPatch,
    response: z.union([MetaRow, Failure]),
    description: "Pin, archive, note, own title, seen and auto-accept of a session; answers the stored row.",
  }),
  sessionSend: post({
    id: "sessions.send",
    path: "/api/sesiones/:id/enviar",
    body: z.object({ text: z.string() }),
    response: z.union([ActionResult, PanelSendReply]),
    bodyLimit: 128 * KB,
    description: "Sends a message in the session's chat (VS Code through UI Automation, or the panel manager).",
  }),
  sessionAttach: post({
    id: "sessions.attach",
    path: "/api/sesiones/:id/adjunto",
    query: AttachmentQuery,
    requestKind: "binary",
    response: AttachmentResult,
    bodyLimit: 25 * KB * KB,
    description: "Saves a binary attachment (up to 25 MB) in the attachments folder and answers its path.",
  }),
  sessionReveal: post({
    id: "sessions.reveal",
    path: "/api/sesiones/:id/revelar",
    body: z.object({ nombre: z.string() }),
    response: ActionResult,
    description: "Opens the folder of a file the session mentions (found by name).",
  }),
  reveal: post({
    id: "files.reveal",
    path: "/api/revelar",
    body: z.object({ path: z.string() }),
    response: ActionResult,
    description: "Opens Explorer with a file selected (never opens or runs it).",
  }),
  sessionClose: post({
    id: "sessions.close",
    path: "/api/sesiones/:id/cerrar",
    body: NoBody,
    response: z.union([ActionResult, PanelSleepReply]),
    description: "Closes the chat tab of a VS Code session, or puts a panel session's process to sleep.",
  }),
  sessionAnswer: post({
    id: "sessions.answer",
    path: "/api/sesiones/:id/responder",
    body: z.object({
      decision: z.enum(["yes", "no"]).optional(),
      keys: z.array(z.unknown()).optional(),
      options: z.array(z.unknown()).optional(),
      expect: z.string().optional(),
      por_voz: z.boolean().optional(),
    }),
    response: z.union([ActionResult, PanelAnswerReply]),
    description: "Answers the session's dialog; `expect` binds the answer to the request the person reviewed.",
  }),
  sessionOpen: post({
    id: "sessions.open",
    path: "/api/sesiones/:id/abrir",
    body: z.object({ prompt: z.string().optional() }),
    response: ActionResult,
    bodyLimit: 64 * KB,
    feature: "keyboard",
    description: "Brings its chat to the front in the window that holds it (never a blind link).",
  }),
  sessionLocate: get({
    id: "sessions.locate",
    path: "/api/sesiones/:id/ubicacion",
    response: LocateReply,
    feature: "keyboard",
    description: "Read only: where its chat is (window, tab) and what an action would do.",
  }),
  sessionLive: get({
    id: "sessions.live",
    path: "/api/sesiones/:id/vivo",
    kind: "sse",
    response: LiveNotice,
    failures: { 404: Failure },
    feature: "cliSessions",
    description:
      "Server-Sent Events: one JSON notice per event of a panel session's process; 404 no_es_del_panel otherwise.",
  }),
  sessionNew: post({
    id: "sessions.new",
    path: "/api/sesiones/nueva",
    body: z.object({
      cwd: z.string(),
      prompt: z.string(),
      model: z.string().optional(),
      modo: z.string().optional(),
      effort: z.string().optional(),
      verificacion: z.object({ cmd: z.string(), max_intentos: z.number().optional() }).optional(),
    }),
    response: NewSessionReply,
    failures: MANAGER_FAILURES,
    bodyLimit: 128 * KB,
    feature: "cliSessions",
    description: "Starts a panel-owned session; with `verificacion` a verifiable task with escalation.",
  }),
  sessionTask: post({
    id: "sessions.task",
    path: "/api/sesiones/:id/tarea",
    body: z.object({ accion: TaskAction.optional() }),
    response: PanelReply,
    failures: MANAGER_FAILURES,
    feature: "cliSessions",
    description: "Stops or resumes the verifiable task of a panel session (anything but reanudar stops it).",
  }),
  sessionPermission: post({
    id: "sessions.permission",
    path: "/api/sesiones/:id/permiso",
    body: z.object({
      request_id: z.string().optional(),
      decision: z.enum(["allow", "deny"]),
      respuestas: z.record(z.string(), z.unknown()).optional(),
      mensaje: z.string().optional(),
      recordar: z.boolean().optional(),
    }),
    response: PanelReply,
    failures: MANAGER_FAILURES,
    bodyLimit: 64 * KB,
    feature: "cliSessions",
    description: "Decides a permission of a panel session, bound to its request id.",
  }),
  sessionInterrupt: post({
    id: "sessions.interrupt",
    path: "/api/sesiones/:id/interrumpir",
    body: NoBody,
    response: PanelReply,
    failures: MANAGER_FAILURES,
    feature: "cliSessions",
    description: "Interrupts the turn of a panel session (dormida when its process is asleep).",
  }),
  sessionMotor: post({
    id: "sessions.motor",
    path: "/api/sesiones/:id/motor",
    body: z.object({ model: z.string().optional(), modo: z.string().optional(), effort: z.string().optional() }),
    response: MotorReply,
    failures: MANAGER_FAILURES,
    feature: "cliSessions",
    description: "Model and mode apply at once; effort relaunches the process.",
  }),
  sessionToVscode: post({
    id: "sessions.toVscode",
    path: "/api/sesiones/:id/a-vscode",
    body: NoBody,
    response: ToVscodeReply,
    failures: MANAGER_FAILURES,
    feature: "cliSessions",
    description: "The panel lets the session go (closes its process); the page opens `open_url` in VS Code.",
  }),
  sessionToPanel: post({
    id: "sessions.toPanel",
    path: "/api/sesiones/:id/al-panel",
    body: NoBody,
    response: ToPanelReply,
    failures: { 404: Failure },
    feature: "cliSessions",
    description: "Closes the VS Code tab and leaves the session to the panel.",
  }),
  openChat: post({
    id: "chat.open",
    path: "/api/abrir",
    body: OpenChatBody,
    response: ActionResult,
    bodyLimit: 64 * KB,
    description: "Opens a Claude Code chat link in VS Code (optionally sending the prompt).",
  }),
  autoAcceptState: get({
    id: "autoaccept.state",
    path: "/api/autoaccept",
    query: AutoAcceptQuery,
    response: AutoAcceptStatus,
    description: "Auto-accept switches, open prompts and the latest outcomes.",
  }),
  autoAcceptSet: post({
    id: "autoaccept.set",
    path: "/api/autoaccept",
    body: z.object({ all: z.boolean() }),
    response: AutoAcceptStatus,
    description: "The global switch: auto-accept every VS Code chat and panel session (never Jarvis).",
  }),
  automationSnapshot: get({
    id: "automation.snapshot",
    path: "/api/automation/snapshot",
    response: SnapshotReply,
    feature: "keyboard",
    description: "Read only: every VS Code window, its editor tabs and visible permission dialogs.",
  }),
  permissions: get({
    id: "permissions.state",
    path: "/api/permisos",
    response: PermissionsState,
    description: "The remote approval mode and the requests the hook recorded.",
  }),
  permissionsMode: post({
    id: "permissions.mode",
    path: "/api/permisos/modo",
    body: PermissionModeBody,
    response: PermissionMode,
    description: "Switches remote approval on for `hours` (0.25 to 24, default 4) or off.",
  }),
  permissionsDecide: post({
    id: "permissions.decide",
    path: "/api/permisos/decidir",
    body: PermissionDecideBody,
    response: PermissionDecideReply,
    failures: { 500: PlainText },
    description:
      "Allows or denies pending requests by id; a decision other than allow or deny answers 500 today (finding).",
  }),

  // ---------- projects (routes/projects.mjs) ----------
  projects: get({
    id: "projects.list",
    path: "/api/flujos",
    response: ProjectsPayload,
    description: "Projects without the text of cards and threads, clashes and tags.",
  }),
  projectText: get({
    id: "projects.text",
    path: "/api/flujos/texto",
    query: TextQuery,
    response: TextoReply,
    failures: { 400: Failure },
    description: "The text of a card (file empty), a thread, or the instructions (file @instrucciones).",
  }),
  projectCreate: post({
    id: "projects.create",
    path: "/api/flujos/proyecto",
    body: CreateProjectBody,
    response: CreateProjectReply,
    description: "Creates a project card.",
  }),
  threadCreate: post({
    id: "projects.threadCreate",
    path: "/api/flujos/hilo",
    body: CreateThreadBody,
    response: CreateThreadReply,
    description: "Creates a thread (or answers that it existed).",
  }),
  threadSave: post({
    id: "projects.threadSave",
    path: "/api/flujos/hilo/guardar",
    body: SaveThreadBody,
    response: SaveThreadReply,
    bodyLimit: 200_000,
    description: "Saves the text of a thread; reason cambiado when the scribe rewrote it meanwhile.",
  }),
  threadMove: post({
    id: "projects.threadMove",
    path: "/api/flujos/hilo/mover",
    body: MoveThreadBody,
    response: MoveThreadReply,
    description: "Moves a thread to another project.",
  }),
  threadArchive: post({
    id: "projects.threadArchive",
    path: "/api/flujos/hilo/sacar",
    body: ArchiveThreadBody,
    response: ArchiveThreadReply,
    description: "Takes a thread out of the table (archives its file).",
  }),
  reservationRelease: post({
    id: "projects.release",
    path: "/api/flujos/liberar",
    body: ReleaseBody,
    response: ReleaseReply,
    description: "Releases a reservation line of the card.",
  }),
  tagsSet: post({
    id: "projects.tags",
    path: "/api/flujos/etiquetas",
    body: TagsBody,
    response: TagsReply,
    description: "Sets the tags of a project (proyecto.json).",
  }),
  storyLink: post({
    id: "projects.storyLink",
    path: "/api/flujos/historia",
    body: LinkStoryBody,
    response: LinkStoryReply,
    description: "Links a work item to a project (reads it from ADO, read only).",
  }),
  storiesLink: post({
    id: "projects.storiesLink",
    path: "/api/flujos/historia/lote",
    body: LinkStoriesBody,
    response: LinkStoriesReply,
    bodyLimit: 16 * KB,
    description: "Links several work items in one commit.",
  }),
  storyUnlink: post({
    id: "projects.storyUnlink",
    path: "/api/flujos/historia/quitar",
    body: UnlinkStoryBody,
    response: UnlinkStoryReply,
    description: "Unlinks a work item.",
  }),
  storiesRefresh: post({
    id: "projects.storiesRefresh",
    path: "/api/flujos/historia/refrescar",
    body: RefreshStoriesBody,
    response: RefreshStoriesReply,
    bodyLimit: 4096,
    description: "Reads the project's stories from ADO again.",
  }),
  assignments: get({
    id: "projects.assignments",
    path: "/api/flujos/sesiones",
    response: AsignacionesPayload,
    description: "Where each session of the last 7 days belongs, and the projects one can be assigned to.",
  }),
  assign: post({
    id: "projects.assign",
    path: "/api/flujos/asignar",
    body: AssignBody,
    response: AssignReply,
    description: "Assigns a session to a project and thread (an incognito chat answers reason incognito).",
  }),
  unassign: post({
    id: "projects.unassign",
    path: "/api/flujos/desasignar",
    body: UnassignBody,
    response: UnassignReply,
    description: "Takes a session out of its project.",
  }),
  sessionScribe: get({
    id: "scribe.session",
    path: "/api/flujos/sesion/:id",
    response: SessionScribeStatus,
    description: "The scribe's state for a session.",
  }),
  sessionScribeSave: post({
    id: "scribe.sessionSave",
    path: "/api/flujos/sesion/guardar",
    body: ForceSessionBody,
    response: ForceSessionReply,
    description: "Forces the scribe pass of a session.",
  }),
  sessionFinish: post({
    id: "projects.finish",
    path: "/api/flujos/sesion/terminar",
    body: FinishBody,
    response: FinishReply,
    description: "Finish a session: thread, card, learnings, then close the tab (or delete an incognito chat's trace).",
  }),
  sessionFinishStatus: get({
    id: "projects.finishStatus",
    path: "/api/flujos/sesion/:id/terminar",
    response: FinishReply,
    description: "Progress of that finish job.",
  }),
  scribeNow: post({
    id: "scribe.now",
    path: "/api/escriba/ahora",
    body: ForceThreadBody,
    response: ForceThreadReply,
    description: "Forces the scribe pass of a thread.",
  }),
  history: get({
    id: "history.list",
    path: "/api/flujos/historial",
    query: HistoryQuery,
    response: HistorialReply,
    description: "Commits of the projects folder (actor, action, files).",
  }),
  historyDiff: get({
    id: "history.diff",
    path: "/api/flujos/historial/diff",
    query: HistoryDiffQuery,
    response: DiffReply,
    description: "The diff of a commit.",
  }),
  historyRestore: post({
    id: "history.restore",
    path: "/api/flujos/restaurar",
    body: RestoreBody,
    response: RestoreReply,
    description: "Restores a card, thread or proyecto.json to its version in a commit.",
  }),
  threadState: post({
    id: "projects.threadState",
    path: "/api/flujos/hilo/estado",
    body: ThreadStateBody,
    response: ThreadStateReply,
    description: "Marks a thread resolved or reopens it.",
  }),
  projectSettings: post({
    id: "projects.settings",
    path: "/api/flujos/ajustes",
    body: SettingsBody,
    response: SettingsReply,
    description: "Archive flag, alert mode and default task profile of a project.",
  }),
  instructionsSave: post({
    id: "projects.instructionsSave",
    path: "/api/flujos/instrucciones",
    body: SaveInstructionsBody,
    response: SaveInstructionsReply,
    bodyLimit: 80_000,
    description: "Saves instrucciones.md, the project's fixed rules.",
  }),
  instructionsPropose: post({
    id: "projects.instructionsPropose",
    path: "/api/flujos/instrucciones/proponer",
    body: ProposeInstructionsBody,
    response: ProposeInstructionsReply,
    failures: { 400: Failure },
    description: "A draft of instrucciones.md by the scribe (saves nothing); 400 parametros for a bad project name.",
  }),
  projectCosts: get({
    id: "projects.costs",
    path: "/api/flujos/costos",
    query: MonthQuery,
    response: CostosPayload,
    failures: { 400: Failure },
    description: "The month's equivalent API cost per project and thread.",
  }),
  projectAlerts: get({
    id: "projects.alerts",
    path: "/api/flujos/avisos",
    response: AlertsPayload,
    description: "Alert mode per session for the projects whose alerts are not normal.",
  }),
  inherit: post({
    id: "projects.inherit",
    path: "/api/herencia",
    body: InheritBody,
    response: InheritReply,
    description:
      "Seguir desde la ficha: the new session inherits note, pin, auto-accept, title and project and thread.",
  }),
  inheritances: get({
    id: "projects.inheritances",
    path: "/api/herencia",
    response: InheritancesPayload,
    description: "{ child: parent } of the last inheritances applied.",
  }),

  // ---------- phone access (routes/lan.mjs); PC only ----------
  lanState: get({
    id: "lan.state",
    path: "/api/lan",
    response: LanStatus,
    failures: { 403: LanPcOnly },
    description: "Phone access state: on, address, paired devices.",
  }),
  lanActivate: post({
    id: "lan.activate",
    path: "/api/lan/activar",
    body: LanActivateBody,
    response: LanActivateReply,
    failures: { 403: z.union([LanPcOnly, RouterForbidden]) },
    description: "Switches the phone access on or off without a restart.",
  }),
  lanPair: post({
    id: "lan.pair",
    path: "/api/lan/emparejar",
    body: NoBody,
    response: LanPairing,
    failures: { 403: z.union([LanPcOnly, RouterForbidden]) },
    description: "A one-use pairing code (5 minutes) with its QR as SVG.",
  }),
  lanRevoke: post({
    id: "lan.revoke",
    path: "/api/lan/revocar",
    body: LanRevokeBody,
    response: LanRevokeReply,
    failures: { 403: z.union([LanPcOnly, RouterForbidden]) },
    description: "Removes a paired device.",
  }),

  // ---------- Jefe and Jarvis (routes/jefe.mjs, routes/jarvis.mjs); off by default ----------
  jefe: post({
    id: "jefe.route",
    path: "/api/jefe",
    body: JefeBody,
    response: JefeReply,
    failures: { 404: Failure },
    bodyLimit: 64 * KB,
    feature: "jefe",
    description: "Routes one message to a project and thread (decision, alternatives, tasks).",
  }),
  jefeLaunch: post({
    id: "jefe.launch",
    path: "/api/jefe/lanzar",
    body: JefeLaunchBody,
    response: JefeLaunchReply,
    failures: { 400: Failure, 404: Failure },
    bodyLimit: 128 * KB,
    feature: "jefe",
    description: "Launches a panel session with the message, or writes it to an open chat (accion enviar_chat).",
  }),
  jarvisState: get({
    id: "jarvis.state",
    path: "/api/jarvis",
    response: JarvisStatus,
    failures: { 400: Failure, 404: Failure },
    feature: "jarvis",
    description: "The Jarvis session: id, alive, state, model and effort.",
  }),
  jarvisTalk: post({
    id: "jarvis.talk",
    path: "/api/jarvis",
    body: JarvisTalkBody,
    response: JarvisTalkReply,
    failures: { 400: Failure, 404: Failure },
    bodyLimit: 128 * KB,
    feature: "jarvis",
    description: "Passes a message to Jarvis; creates it when it does not exist.",
  }),
  jarvisReset: post({
    id: "jarvis.reset",
    path: "/api/jarvis/nuevo",
    body: NoBody,
    response: JarvisResetReply,
    failures: { 400: Failure, 404: Failure },
    feature: "jarvis",
    description: "A new conversation: archives the previous one.",
  }),
} as const;

/** Every route of the table, in the order of the table. */
export const ROUTES: readonly RouteSpec[] = Object.values(routes) as RouteSpec[];

/** The route with that id, or undefined. */
export function routeById(id: string): RouteSpec | undefined {
  return ROUTES.find((r) => r.id === id);
}

/** The `:param` names of a path, in order. */
export function pathParams(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1] ?? "");
}

/** `path` with its `:param` placeholders replaced by `values` (each value is URL-encoded, except for `path` params). */
export function fillPath(path: string, values: Record<string, string>): string {
  return path.replace(/:([A-Za-z]+)/g, (_m, name: string) => {
    const v = values[name];
    if (v === undefined) throw new Error(`no value for :${name} in ${path}`);
    return name === "path" ? v : encodeURIComponent(v);
  });
}
