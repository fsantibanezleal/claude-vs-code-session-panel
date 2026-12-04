/**
 * What a session waits for the person to approve: `GET /api/sesiones/<id>/pendiente` (src/sessions/pending.mjs
 * classifyRequest, src/panel-cli/engine.mjs panelPending) and `GET /api/pendientes` (src/server/routes/sessions.mjs).
 * The server types make `id`, `tool` optional and `summary` nullable; the front-end typedef (api-types.js) says they are
 * always strings. The schemas follow the server.
 */
import { z } from "zod";
import { IsoTime, OpenUrl, SessionId } from "./common.ts";

/** Detail of a request by kind: `command` for a command, `file_path` + `old` + `new` for an edit, `plan`, or `input`. */
export const PendingDetail = z.object({
  command: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  file_path: z.string().nullable().optional(),
  old: z.string().nullable().optional(),
  new: z.string().nullable().optional(),
  plan: z.string().nullable().optional(),
  input: z.string().nullable().optional(),
});
export type PendingDetail = z.infer<typeof PendingDetail>;

/** A question of an AskUserQuestion call, kind "choice". */
export const PendingQuestion = z.object({
  question: z.string().nullable(),
  header: z.string().nullable(),
  multiSelect: z.boolean(),
  options: z.array(z.object({ label: z.string().nullable(), description: z.string().nullable() })),
});
export type PendingQuestion = z.infer<typeof PendingQuestion>;

export const PendingKind = z.enum(["command", "edit", "plan", "tool", "choice"]);
export type PendingKind = z.infer<typeof PendingKind>;

/** What a session waits for, classified (a VS Code session's `GET /api/sesiones/<id>/pendiente`). */
export const PendingRequest = z.object({
  id: z.string().optional().describe("the tool_use id"),
  tool: z.string().optional(),
  at: IsoTime.nullable(),
  label: z.string().nullable(),
  kind: PendingKind,
  manual: z.boolean().describe("only the person can answer (not one key)"),
  summary: z.string().nullable(),
  detail: PendingDetail.optional().describe('every kind but "choice"'),
  questions: z.array(PendingQuestion).optional().describe('kind "choice"'),
});
export type PendingRequest = z.infer<typeof PendingRequest>;

/** Nothing pending, or not readable: the route answers `{ pending: false }`. */
export const PendingNone = z.object({ pending: z.literal(false) });
export type PendingNone = z.infer<typeof PendingNone>;

/** The pending request of a panel-owned session (panelPending): the same format plus the request id and the queue. */
export const PanelPending = z.union([
  z.object({ pending: z.literal(false), motor: z.literal("panel") }),
  PendingRequest.extend({
    motor: z.literal("panel"),
    request_id: z.string(),
    recordable: z.boolean().describe('"do not ask again" is possible'),
    en_cola: z.number(),
  }),
]);
export type PanelPending = z.infer<typeof PanelPending>;

/** The answer of `GET /api/sesiones/<id>/pendiente`: a request, a panel session's request, or `{ pending: false }`. */
export const PendingReply = z.union([PanelPending, PendingRequest, PendingNone]);
export type PendingReply = z.infer<typeof PendingReply>;

/** One row of `GET /api/pendientes`: live VS Code sessions and panel sessions in state necesita_input. */
export const PendingItem = z.object({
  id: z.string().nullable(),
  session_id: SessionId,
  title: z.string(),
  open_url: OpenUrl,
  workspace: z.string().nullable(),
  auto_accept: z.boolean(),
  kind: PendingKind,
  manual: z.boolean(),
  tool: z.string().optional(),
  summary: z.string().nullable(),
  detail: PendingDetail.nullable(),
  questions: z.array(PendingQuestion).nullable(),
  risky: z.boolean(),
  risk_reason: z.string().nullable(),
  motor: z
    .string()
    .nullable()
    .describe('"panel" for a panel-owned session (then `id` is the request id of its prompt)'),
});
export type PendingItem = z.infer<typeof PendingItem>;

export const PendingPayload = z.object({ pendientes: z.array(PendingItem), generated_at: IsoTime });
export type PendingPayload = z.infer<typeof PendingPayload>;
