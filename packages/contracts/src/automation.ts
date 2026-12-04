/**
 * VS Code automation: auto-accept, the VS Code rescue, and the read-only window snapshot and chat location. Source:
 * src/automation/auto-accept.mjs (autoAcceptStatus), vscode-rescue.mjs, actions.mjs and the UI worker replies
 * (src/automation/powershell/VsCodeUi.psm1), which are open objects.
 */
import { z } from "zod";
import { Failure, IsoTime, SessionId } from "./common.ts";

/** One outcome of the server's auto-accept (auto-accept.mjs `record`, panel sessions add `tool` and `request_id`). */
export const AutoAcceptEvent = z.looseObject({
  at: IsoTime,
  session_id: SessionId,
  status: z.string().describe('"approved", "failed", "skipped", "resolved" or "retrying"'),
  reason: z.string().optional(),
  attempt: z.number(),
  window: z.string().nullable().optional(),
  button: z.string().nullable().optional(),
  detail: z.string().nullable().optional(),
  tool: z.string().optional(),
  request_id: z.string().optional(),
});
export type AutoAcceptEvent = z.infer<typeof AutoAcceptEvent>;

/** An open permission prompt the server is working on (auto-accept.mjs `open`). */
export const AutoAcceptOpen = z.object({
  session_id: SessionId,
  status: z.string(),
  reason: z.string().optional(),
  attempts: z.number(),
  since: IsoTime,
  updated_at: IsoTime.nullable(),
});
export type AutoAcceptOpen = z.infer<typeof AutoAcceptOpen>;

/** `GET /api/autoaccept` and the answer of `POST /api/autoaccept` (auto-accept.mjs autoAcceptStatus). */
export const AutoAcceptStatus = z.object({
  available: z.boolean().describe("the global switch acts on something (VS Code tabs or the panel's own sessions)"),
  keyboard: z.boolean().describe("VS Code tabs are covered (Windows and keyboard on)"),
  running: z.boolean(),
  all: z.boolean(),
  sessions: z.array(SessionId),
  open: z.array(AutoAcceptOpen),
  events: z.array(AutoAcceptEvent).describe("newest first"),
});
export type AutoAcceptStatus = z.infer<typeof AutoAcceptStatus>;

/** One VS Code window with its verdict (vscode-rescue.mjs VsWindow). */
export const VsWindowState = z.object({
  titulo: z.string(),
  pid: z.number(),
  visible: z.boolean(),
  minimizada: z.boolean(),
  fuera_pantalla: z.boolean(),
  cloaked: z.boolean().describe("on another virtual desktop"),
  sana: z.boolean().describe("visible, on screen and not minimized"),
});
export type VsWindowState = z.infer<typeof VsWindowState>;

/**
 * `GET /api/vscode`: the VS Code state with its diagnosis, plus the sessions a restart would cut (page.mjs). A script
 * that could not run answers `{ ok: false, reason: "script_error" | "solo_windows", detail? }`. `pantalla` is the
 * virtual screen the script measured; api-types.js does not list it.
 */
export const VsState = z.object({
  ok: z.boolean().optional(),
  reason: z.string().optional(),
  detail: z.string().optional(),
  pantalla: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
  diagnostico: z.enum(["sin_vscode", "ok", "minimizada", "oculta", "otro_escritorio", "fantasma"]).optional(),
  texto: z.string().optional(),
  procesos: z.number().optional().describe("Code.exe processes"),
  ventanas: z.array(VsWindowState).optional(),
  sugerencia: z.enum(["mostrar", "reiniciar"]).nullable().optional().describe("what to try first"),
  sesiones: z.object({
    vivas: z.number(),
    trabajando: z.array(z.object({ id: SessionId, title: z.string().nullable() })),
  }),
});
export type VsState = z.infer<typeof VsState>;

/**
 * `POST /api/vscode/mostrar` and `/reiniciar`: the state after the action. `reason`: ya_visible, sin_ventanas,
 * otro_escritorio, sigue_oculta, sana (restart refused), no_cerro, sin_ventana_tras_abrir, sin_exe, confirmar (400),
 * keyboard_disabled, solo_windows, script_error.
 */
export const VsActionReply = z.object({
  ok: z.boolean().optional(),
  reason: z.string().optional(),
  detail: z.string().optional(),
  pantalla: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
  diagnostico: z.enum(["sin_vscode", "ok", "minimizada", "oculta", "otro_escritorio", "fantasma"]).optional(),
  procesos: z.number().optional(),
  ventanas: z.array(VsWindowState).optional(),
  sugerencia: z.enum(["mostrar", "reiniciar"]).nullable().optional(),
  hechos: z.array(z.string()).optional().describe('what "Traer al frente" did'),
  cerrados: z.number().optional().describe("processes closed by a restart"),
  quedan: z.number().optional().describe("processes left after a failed close"),
  abierto: z.boolean().optional(),
  elevado: z.boolean().optional(),
  abierto_sin_elevar: z.boolean().optional(),
  texto: z.string().optional().describe("the diagnosis in words, after the action"),
});
export type VsActionReply = z.infer<typeof VsActionReply>;

/**
 * The reply of a UI Automation worker operation (src/automation/ui-worker.mjs WorkerReply): `ok` and, when it is false,
 * a `reason`; every operation adds its own fields, so the object is open. `GET /api/automation/snapshot` answers it
 * with `windows` (every VS Code window, its editor tabs, visible permission dialogs); `GET /api/sesiones/<id>/ubicacion`
 * adds `owner_label` and `titles`. Both answer `{ ok: false, reason: "keyboard_disabled" }` while the keyboard is off.
 */
export const WorkerReply = z.looseObject({
  ok: z.boolean(),
  reason: z.string().optional(),
  detail: z.string().optional(),
  id: z.number().optional(),
  ms: z.number().optional(),
  op: z.string().optional(),
});
export type WorkerReply = z.infer<typeof WorkerReply>;

export const SnapshotReply = WorkerReply.extend({
  windows: z.array(z.looseObject({})).optional().describe("every VS Code window with its tabs and dialogs"),
});
export type SnapshotReply = z.infer<typeof SnapshotReply>;

export const LocateReply = z.union([
  WorkerReply.extend({
    owner_label: z.string().nullable().optional(),
    titles: z.array(z.string()).optional(),
  }),
  Failure,
]);
export type LocateReply = z.infer<typeof LocateReply>;

/** `POST /api/abrir` body: open a Claude Code chat link in VS Code, optionally sending the prompt in it. */
export const OpenChatBody = z.object({ url: z.string(), send: z.boolean().optional() });
export type OpenChatBody = z.infer<typeof OpenChatBody>;
