/**
 * Panel-owned sessions (claude -p driven without VS Code; src/panel-cli/*, routes of sessions.mjs): the state of a
 * session, its permission prompts, verifiable tasks with escalation, and the live notices of the event stream.
 */
import { z } from "zod";
import { Failure, IsoTime, JsonRecord, OkOnly, SessionId } from "./common.ts";

/** The state of a verifiable task (row.panel.tarea; escalation.mjs TaskState). */
export const TaskState = z.object({
  cmd: z.string(),
  estado: z.enum(["trabajando", "pausada", "ok", "fallo", "detenida"]),
  detalle: z.string(),
  intento: z.number(),
  max_intentos: z.number(),
  nivel: z.object({ model: z.string(), effort: z.string() }).optional(),
  verificando: z.boolean(),
  historial: z.array(
    z.object({
      intento: z.number(),
      model: z.string(),
      effort: z.string(),
      ok: z.boolean(),
      codigo: z.union([z.number(), z.string()]),
      ms: z.number(),
      at: IsoTime,
    }),
  ),
  ultima: z.object({ ok: z.boolean(), codigo: z.union([z.number(), z.string()]), salida: z.string() }).nullable(),
});
export type TaskState = z.infer<typeof TaskState>;

/** The state of a panel process: `trabajando`, `esperando`, `permiso` (waiting for a decision) or `dormida`. */
export const PanelStatus = z.enum(["trabajando", "esperando", "permiso", "dormida"]);

/** What the row says about a panel-owned session (row.panel; engine.mjs EnginePanel). */
export const EnginePanel = z.object({
  vivo: z.boolean().describe("the process runs"),
  estado: PanelStatus,
  model: z.string().nullable(),
  modo: z.string(),
  effort: z.string().nullable(),
  costo: z.number(),
  pendientes: z.number(),
  ultimo_error: z.string().nullable(),
  tarea: TaskState.nullable(),
});
export type EnginePanel = z.infer<typeof EnginePanel>;

/** A tool permission the CLI asked for (manager.mjs PermissionPrompt). */
export const PermissionPrompt = z.object({
  request_id: z.string(),
  herramienta: z.string().describe("the tool that asks"),
  input: JsonRecord.describe("the tool's input"),
  descripcion: z.string(),
  sugerencias: z.array(JsonRecord).describe("the rules or modes the CLI suggests"),
  decision: z
    .boolean()
    .describe("a decision of the person (AskUserQuestion, ExitPlanMode): auto-accept never answers it"),
  at: IsoTime,
});
export type PermissionPrompt = z.infer<typeof PermissionPrompt>;

/** The panel state of a session: the reply of `POST /api/sesiones/<id>/motor` (manager.mjs PanelState). */
export const PanelState = z.object({
  session_id: SessionId,
  cwd: z.string(),
  model: z.string().nullable(),
  modo: z.string(),
  effort: z.string().nullable(),
  vivo: z.boolean(),
  pid: z.number().nullable(),
  estado: PanelStatus,
  costo: z.number().describe("USD of the turns this panel ran"),
  pendientes: z.array(PermissionPrompt),
  reglas: z.array(z.string()).describe('"do not ask again" rules (for --allowedTools)'),
  ultimo_error: z.string().nullable(),
});
export type PanelState = z.infer<typeof PanelState>;

/** The failure of a panel-session action, with the optional text (404 `cli_desactivado` when the feature is off). */
export const PanelFailure = Failure;
export type PanelFailure = z.infer<typeof PanelFailure>;

/** What `POST /api/sesiones/<id>/enviar` answers for a panel session: ok, queued while relaunching, or a failure. */
export const PanelSendReply = z.union([
  z.object({ ok: z.literal(true), en_cola: z.boolean().optional() }),
  PanelFailure,
]);
export type PanelSendReply = z.infer<typeof PanelSendReply>;

/** `POST /api/sesiones/<id>/cerrar` on a panel session (manager.sleep): `ya` when the process was already asleep. */
export const PanelSleepReply = z.object({ ok: z.literal(true), ya: z.boolean().optional() });
export type PanelSleepReply = z.infer<typeof PanelSleepReply>;

/** The reply of `permiso`, `interrumpir` and `tarea`: `{ ok: true }` or a failure. */
export const PanelReply = z.union([OkOnly, PanelFailure]);
export type PanelReply = z.infer<typeof PanelReply>;

/** `POST /api/sesiones/<id>/responder` on a panel session: ok, or a refusal (`changed` carries `now`). */
export const PanelAnswerReply = z.union([
  OkOnly,
  Failure.extend({
    now: z.string().nullable().optional().describe('reason "changed": the request the session moved on to'),
  }),
]);
export type PanelAnswerReply = z.infer<typeof PanelAnswerReply>;

/** `POST /api/sesiones/nueva`; with `verificacion` the first state of the task comes back in `tarea`. */
export const NewSessionReply = z.union([
  z.object({ ok: z.literal(true), session_id: SessionId, tarea: TaskState.optional() }),
  PanelFailure,
]);
export type NewSessionReply = z.infer<typeof NewSessionReply>;

/** `POST /api/sesiones/<id>/a-vscode`: the panel let the session go; the page opens `open_url`. */
export const ToVscodeReply = z.union([z.object({ ok: z.literal(true), open_url: z.string() }), PanelFailure]);
export type ToVscodeReply = z.infer<typeof ToVscodeReply>;

/** `POST /api/sesiones/<id>/al-panel`: adopted (or `ya`); `procesos` lists what is still open for `sigue_abierta`. */
export const ToPanelReply = z.union([
  z.object({ ok: z.literal(true), ya: z.literal(true).optional() }),
  Failure.extend({ procesos: z.array(z.object({ pid: z.number(), entrypoint: z.string().nullable() })).optional() }),
]);
export type ToPanelReply = z.infer<typeof ToPanelReply>;

/** `POST /api/sesiones/<id>/motor`: the PanelState after the change, or a failure. */
export const MotorReply = z.union([PanelState, PanelFailure]);
export type MotorReply = z.infer<typeof MotorReply>;

/** `POST /api/sesiones/<id>/tarea` body action. */
export const TaskAction = z.enum(["detener", "reanudar"]);
