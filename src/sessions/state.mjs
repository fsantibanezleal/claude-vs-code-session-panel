/**
 * Session state: derives the state label (necesita_input, trabajando, esperando, ...),
 * its sort order and the "waiting for" text. Pure functions over live, hook and transcript data.
 */
import { STALE_HOURS } from "../config.mjs";
import { ms } from "./text.mjs";

/**
 * Estado final de una sesion:
 *   necesita_input  pidio permiso o una respuesta (hook Notification) y nada pasó despues
 *   trabajando      el registro vivo dice busy
 *   esperando       viva, idle y ya respondio: es tu turno
 *   vacia           viva pero sin ningun pedido todavia
 *   cerrada         el proceso ya no existe
 */
/**
 * @param {import("./registry.mjs").LiveEntry | null | undefined} live
 * @param {import("./db.mjs").HookRow | null | undefined} hook
 * @param {import("./transcript.mjs").TranscriptSummary | null | undefined} tr
 * @param {string | null | undefined} lastActivity
 * @param {number} [staleHours]
 * @returns {string}
 */
export function deriveState(live, hook, tr, lastActivity, staleHours = STALE_HOURS) {
  if (!live?.alive) return "cerrada";
  if (live.status === "waiting" || live.waiting_for) return "necesita_input";
  const hookAt = ms(hook?.last_event_at);
  if (hook?.state === "necesita_input" && hookAt >= ms(live.status_at) - 2000) return "necesita_input";
  if (live.status === "busy") return "trabajando";
  if (!tr?.first_prompt && !tr?.last_prompt && !hook?.first_prompt) return "vacia";
  // Nadie le contesta hace horas: probablemente quedo abierta por olvido.
  if (Date.now() - ms(lastActivity) > staleHours * 3600e3) return "en_pausa";
  return "esperando";
}

/** @type {Record<string, number>} */
const ORDER = { necesita_input: 0, trabajando: 2, esperando: 3, en_pausa: 4, vacia: 5, cerrada: 6 };
// Igual que el panel: sin ver (terminadas) → trabajando → tu turno; dentro, la que termino mas reciente primero.
/** @param {{ state: string, unseen?: boolean }} r */
export const rank = (r) =>
  r.state === "necesita_input" ? 0 : r.unseen && r.state !== "trabajando" ? 1 : ORDER[r.state];

/**
 * @param {import("./registry.mjs").LiveEntry | null | undefined} live
 * @param {import("./db.mjs").HookRow | null | undefined} hook
 * @param {import("./transcript.mjs").TranscriptSummary | null | undefined} tr
 * @returns {string}
 */
export function waitingText(live, hook, tr) {
  if (tr?.pending_question) return `Pregunta: ${tr.pending_question}`;
  const w = live?.waiting_for ?? "";
  if (/permission|tool|approv/i.test(w)) return "Pide permiso para ejecutar una herramienta";
  if (w) return `Esperando: ${w}`;
  return hook?.state_detail ?? "Pidió permiso o una respuesta";
}
