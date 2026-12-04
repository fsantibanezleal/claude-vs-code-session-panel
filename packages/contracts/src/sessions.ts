/**
 * Sessions: the row of `GET /api/sesiones` and `/api/sesiones/<id>/fila`, the detail of a session, its metadata, the
 * outcome of an action on a VS Code chat and attachments. Source of truth: src/sessions/collect.mjs (SessionRow),
 * src/sessions/detail.mjs, src/sessions/db.mjs (MetaRow), src/automation/actions.mjs; the front-end typedefs are in
 * src/web/js/api-types.js.
 *
 * Multi-provider fields are additive and optional ("added in the suite"): `provider` and `capabilities` on a row.
 */
import { z } from "zod";
import { Failure, IsoTime, JsonRecord, OpenUrl, SessionId, SessionState } from "./common.ts";
import { CacheState } from "./costs.ts";
import { EnginePanel } from "./panel.ts";

/** A file a session generated or edited that the panel can show or open (src/sessions/assets.mjs assetsOf). */
export const Asset = z.object({
  path: z.string(),
  name: z.string(),
  ext: z.string(),
  type: z.string().describe('"markdown", "html", "imagen", "pdf", "office", "datos" or "texto"'),
  op: z.string().describe('"creado", "editado", "mencionado" or "en carpeta"'),
  at: IsoTime.nullable(),
  exists: z.boolean(),
  size: z.number().nullable(),
  mtime: IsoTime.nullable(),
  rel: z.string(),
  servable: z.boolean(),
  vscode_url: z.string(),
});
export type Asset = z.infer<typeof Asset>;

/** A pull request a transcript mentions (src/sessions/transcript.mjs CitedPr). */
export const PrRef = z.object({
  url: z.string(),
  provider: z.enum(["ado", "github"]),
  org: z.string().optional(),
  repo: z.string(),
  id: z.number(),
});
export type PrRef = z.infer<typeof PrRef>;

/** Another live session that edited the same file (src/sessions/collect.mjs markConflicts). */
export const Conflict = z.object({
  file: z.string(),
  with: z.array(z.object({ short_id: z.string(), title: z.string(), open_url: OpenUrl })),
});
export type Conflict = z.infer<typeof Conflict>;

/** Other sessions working in the same repository (src/activity/clashes.mjs markRepos), row.repo_choques. */
export const RepoClash = z.object({
  repo: z.string(),
  with: z.array(
    z.object({ session_id: SessionId, title: z.string(), open_url: OpenUrl, archivos: z.array(z.string()) }),
  ),
});
export type RepoClash = z.infer<typeof RepoClash>;

/** The states a person-set note can have (src/sessions/db.mjs NOTE_KINDS); anything else is stored as null. */
export const NoteKind = z.enum(["bloqueo", "validacion", "listo", "info"]);

/** The engine of a row after `markEngine`: VS Code, the panel, another process (alive, no tab) or none. */
export const Engine = z.enum(["vscode", "panel", "otro"]);

/**
 * One row of `/api/sesiones` (src/sessions/collect.mjs collectSessions). `repo_choques`, `motor`, `cache` are added by
 * `/api/sesiones` and `/fila`; `panel` and `dos_duenos` only on panel-owned sessions. Where api-types.js and the server
 * disagree (`pid`, `todos[].status`, `last_action.tool` may be absent) the server wins.
 */
export const SessionRow = z.object({
  session_id: SessionId,
  short_id: z.string().describe("first 8 characters of the id"),
  state: SessionState,
  title: z.string().describe("the person's title, else the transcript's, else the first prompt"),
  auto_title: z.string().nullable(),
  pinned: z.boolean(),
  custom_title: z
    .string()
    .nullable()
    .describe("the title the person set in the panel (what a continued session inherits)"),
  archived: z.boolean(),
  unseen: z.boolean(),
  finished_at: IsoTime.nullable().describe("ISO time of the last reply"),
  note: z.string().nullable(),
  note_kind: NoteKind.nullable(),
  auto_accept: z.boolean(),
  edited_files: z.array(z.object({ file: z.string(), at: IsoTime.nullable() })),
  assets: z.array(Asset),
  work_items: z.array(z.object({ id: z.number(), url: z.string() })),
  prs: z.array(PrRef),
  context_pct: z.number().nullable(),
  context_tokens: z
    .number()
    .nullable()
    .describe("what the conversation occupies in the context window at its last call"),
  todos: z.array(z.object({ text: z.string().nullable(), status: z.string().optional() })),
  last_action: z
    .object({ tool: z.string().optional(), label: z.string().nullable(), at: IsoTime.nullable() })
    .nullable(),
  conflicts: z.array(Conflict),
  workspace: z.string().nullable().describe("repo or folder name of the working directory"),
  cwd: z.string().nullable(),
  repos: z.array(z.string()),
  git_branch: z.string().nullable(),
  first_prompt: z.string().nullable(),
  last_prompt: z.string().nullable(),
  last_response: z.string().nullable(),
  needs_input_detail: z.string().nullable(),
  asks_question: z.boolean(),
  open_url: OpenUrl,
  turn_started_at: IsoTime.nullable(),
  last_turn_secs: z.number().nullable(),
  last_activity: IsoTime.nullable(),
  started_at: IsoTime.nullable(),
  pid: z.number().nullable().optional().describe("the process id while alive"),
  entrypoint: z.string().nullable(),
  model: z.string().nullable(),
  transcript_mb: z.number().nullable(),
  transcript_path: z.string().nullable(),
  hooks_active: z.boolean(),
  incognito: z
    .boolean()
    .describe('the first message starts with "[incognito]": kept out of projects and the scribe, deleted once closed'),
  repo_choques: z.array(RepoClash).optional(),
  motor: Engine.nullable().optional(),
  panel: EnginePanel.optional(),
  dos_duenos: z.boolean().optional().describe("a VS Code tab is also open on a panel-owned session"),
  cache: CacheState.nullable().optional(),
  provider: z.string().optional().describe('added in the suite: "claude" for every existing row'),
  capabilities: JsonRecord.optional().describe("added in the suite: the Capability map of the provider adapter"),
});
export type SessionRow = z.infer<typeof SessionRow>;

/** `GET /api/sesiones` (src/sessions/collect.mjs collectSessions). */
export const SessionsPayload = z.object({
  generated_at: IsoTime,
  hours: z.number(),
  archived_count: z.number(),
  unread_source: z.boolean().describe("whether VS Code unread marks were available"),
  unseen_count: z.number(),
  sessions: z.array(SessionRow),
});
export type SessionsPayload = z.infer<typeof SessionsPayload>;

/** `GET /api/sesiones/<id>/fila`: the row of any session (even an old one), or 404 `{ error }`. */
export const SessionRowReply = SessionRow;
export const SessionNotFound = z.object({ error: z.string() });

/** One exchange of a session (src/sessions/detail.mjs). */
export const SessionTurn = z.object({
  prompt: z.string(),
  at: IsoTime.nullable(),
  reply: z.string().nullable(),
  end_at: IsoTime.nullable().optional(),
  tools: z.array(z.object({ tool: z.string().optional(), label: z.string().nullable() })).describe("the last 25"),
  tool_count: z.number(),
});
export type SessionTurn = z.infer<typeof SessionTurn>;

/** `GET /api/sesiones/<id>/detalle`; without a transcript only `turns: []`. */
export const SessionDetail = z.object({
  session_id: SessionId,
  hay_mas: z.boolean().optional(),
  turns: z.array(SessionTurn),
});
export type SessionDetail = z.infer<typeof SessionDetail>;

/**
 * `POST /api/sesiones/<id>/meta` body (src/sessions/db.mjs SessionMetaPatch): only what changes. The answer is the
 * stored row (`MetaRow`) as SQLite holds it: booleans are 0 and 1.
 */
export const SessionMetaPatch = z.object({
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  note: z.string().nullable().optional(),
  note_kind: z.string().nullable().optional(),
  custom_title: z.string().nullable().optional(),
  seen: z.boolean().optional(),
  auto_accept: z.boolean().optional(),
});
export type SessionMetaPatch = z.infer<typeof SessionMetaPatch>;

/** A row of agent_session_meta (src/sessions/db.mjs MetaRow), the success answer of `/meta`. */
export const MetaRow = z.object({
  session_id: SessionId,
  pinned: z.number(),
  archived_at: IsoTime.nullable(),
  note: z.string().nullable(),
  note_kind: z.string().nullable(),
  auto_accept: z.number(),
  custom_title: z.string().nullable(),
  seen_at: IsoTime.nullable(),
  updated_at: IsoTime.nullable(),
});
export type MetaRow = z.infer<typeof MetaRow>;

/**
 * The outcome of an action on a VS Code chat (send, answer, open, reveal; src/automation/actions.mjs, reveal.mjs,
 * open-chat.mjs). The routes answer 200 with this. The UI worker adds fields by operation (`id`, `ms`, `op`, `detail`,
 * window and button names), so the object is open: unknown fields pass through.
 */
export const ActionResult = z.looseObject({
  ok: z.boolean().optional(),
  reason: z.string().optional().describe("why it did not happen (the page words it)"),
  error: z.string().optional(),
  detail: z.string().optional(),
  id: z.number().optional(),
  ms: z.number().optional(),
  op: z.string().optional(),
  focused: z.boolean().optional().describe("false: the window did not come to the front"),
  sent: z.boolean().optional().describe("POST /api/abrir with send: the message was submitted"),
  send_reason: z.string().nullable().optional(),
  started: z.boolean().optional().describe("POST /api/abrir: VS Code had to be started"),
  dir: z.string().optional().describe("folder opened by POST /api/revelar and /api/sesiones/<id>/revelar"),
  path: z.string().optional().describe("file revealed by POST /api/revelar"),
  now: z
    .string()
    .nullable()
    .optional()
    .describe('POST /responder, reason "changed": the request the session moved on to'),
});
export type ActionResult = z.infer<typeof ActionResult>;

/** `POST /api/sesiones/<id>/adjunto` (src/sessions/attachments.mjs saveAttachment). */
export const AttachmentResult = z.union([
  z.object({ ok: z.literal(true), path: z.string(), name: z.string(), size: z.number() }),
  Failure,
]);
export type AttachmentResult = z.infer<typeof AttachmentResult>;
