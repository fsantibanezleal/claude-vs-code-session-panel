/**
 * The event streams of the server. Today there is one: `GET /api/sesiones/<id>/vivo`, Server-Sent Events for a
 * panel-owned session (src/server/routes/sessions.mjs), one `data: <JSON>` message per event of the process and a
 * `: ping` comment every 25 seconds. The page only reloads on a message and does not read the fields. The in-memory
 * event the manager keeps (src/panel-cli/manager.mjs PanelEvent) carries more fields than the wire notice; both are
 * declared so a later transport (WebSocket, ACP bridge) reuses them.
 */
import { z } from "zod";

/** Every `tipo` the manager emits (the `emit` calls of src/panel-cli/manager.mjs). */
export const LiveEventType = z.enum([
  "inicio",
  "texto",
  "herramienta",
  "fin_turno",
  "permiso",
  "permiso_resuelto",
  "usuario",
  "aviso",
  "error",
  "proceso",
  "cerrada",
]);
export type LiveEventType = z.infer<typeof LiveEventType>;

/** One SSE message of `GET /api/sesiones/<id>/vivo` (routes/sessions.mjs LiveNotice). */
export const LiveNotice = z.object({
  seq: z.number().describe("per-session counter, 1-based"),
  tipo: LiveEventType,
  texto: z.string().nullable(),
});
export type LiveNotice = z.infer<typeof LiveNotice>;

/** One event of a panel session in memory (the last MAX_EVENTS), before it is cut down to a `LiveNotice`. */
export const PanelEvent = z.object({
  seq: z.number(),
  t: z.number().describe("epoch milliseconds"),
  tipo: LiveEventType,
  texto: z.string().optional(),
  session_id: z.string().optional(),
  model: z.string().optional(),
  modo: z.string().optional(),
  id: z.string().optional(),
  nombre: z.string().optional(),
  ok: z.boolean().optional(),
  subtipo: z.string().optional(),
  costo: z.number().optional(),
  request_id: z.string().optional(),
  herramienta: z.string().optional(),
  decision: z.string().optional(),
  auto: z.boolean().optional(),
  recordar: z.boolean().optional(),
  codigo: z.number().nullable().optional(),
  stderr: z.string().optional(),
  pid: z.number().optional(),
  nueva: z.boolean().optional(),
});
export type PanelEvent = z.infer<typeof PanelEvent>;

/** Parses the `data:` payload of one SSE message; the comment lines (`: ok`, `: ping`) carry no data and are skipped. */
export function parseLiveMessage(message: string): LiveNotice | null {
  const data = message
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .join("\n");
  if (!data) return null;
  return LiveNotice.parse(JSON.parse(data));
}
