/**
 * Session detail for the inbox view: the last exchanges (request, reply, tools used) taken
 * from the transcript tail. Read only.
 */
import fs from "node:fs";
import { LOCALE } from "../config.mjs";
import { readLiveRegistry } from "./registry.mjs";
import { actionLabel, clip, humanPrompt } from "./text.mjs";
import { findTranscript, parseLines, readSlice, TAIL_BYTES } from "./transcript.mjs";

// Tope por respuesta en la conversación. Antes era 4.000 caracteres y cortaba sin aviso las respuestas largas
// (tablas a medio dibujar, 2026-11-25). 60.000 cubre cualquier respuesta normal; si se pasa, se avisa.
const MAX_REPLY = 60000;

/** @typedef {{ prompt: string | null, at: string | null, replies: string[], tools: { tool: string | undefined, label: string | null }[], end_at?: string | null }} Turn */

/** @param {string} t */
const clipReply = (t) =>
  t.length > MAX_REPLY
    ? `${t.slice(0, MAX_REPLY)}\n\n*… (respuesta recortada en el panel: ${t.length.toLocaleString(LOCALE)} caracteres; ábrela completa en VS Code)*`
    : t;

/**
 * One exchange of the detail view: the request, the last reply and the tools used in between.
 * @typedef {object} DetailTurn
 * @property {string | null} prompt
 * @property {string | null} at
 * @property {string | null} reply
 * @property {{ tool: string | undefined, label: string | null }[]} tools the last 25
 * @property {number} tool_count
 * @property {string | null} [end_at]
 * @property {undefined} [replies] dropped from the payload
 */

/**
 * Detalle de una sesion para la vista bandeja: los ultimos intercambios (tu pedido,
 * texto de Claude y herramientas usadas en medio), sacados de la cola del transcript.
 * @param {string} sessionId
 * @param {{ maxTurns?: number }} [opts]
 * @returns {{ session_id: string, hay_mas?: boolean, turns: DetailTurn[] }}
 */
export function sessionDetail(sessionId, { maxTurns = 8 } = {}) {
  maxTurns = Math.max(1, Math.min(400, Number(maxTurns) || 8));
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error("session_id inválido");
  const live = readLiveRegistry().get(sessionId);
  const file = findTranscript(sessionId, live?.cwd ?? null, null);
  if (!file) return { session_id: sessionId, turns: [] };
  const size = fs.statSync(file).size;
  // Las salidas de herramientas pueden ocupar megas: se amplia la ventana (hasta 16 MB)
  // hasta encontrar al menos 3 pedidos tuyos.
  /** @type {import("./text.mjs").TranscriptRecord[]} */
  let recs = [],
    recsStart = 0;
  for (let win = TAIL_BYTES; ; win *= 2) {
    const start = Math.max(0, size - win);
    recsStart = start;
    recs = parseLines(readSlice(file, start, size - start), { dropFirst: start > 0 });
    const prompts = recs.filter((r) => r.type === "user" && !r.isSidechain && humanPrompt(r)).length;
    if (prompts >= Math.max(3, maxTurns) || start === 0 || win >= (maxTurns > 8 ? 64 : 16) * 1048576) break;
  }
  /** @type {Turn[]} */
  const turns = [];
  /** @type {Turn | null} */
  let cur = null;
  for (const r of recs) {
    if (r.isSidechain) continue;
    if (r.type === "user") {
      const p = humanPrompt(r);
      if (!p) continue;
      cur = { prompt: clip(p, 1500), at: r.timestamp ?? null, replies: [], tools: [] };
      turns.push(cur);
    } else if (r.type === "assistant" && cur) {
      for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
        if (c?.type === "text" && c.text?.trim()) cur.replies.push(clipReply(c.text.trim()));
        if (c?.type === "tool_use") cur.tools.push({ tool: c.name, label: actionLabel(c) });
      }
      cur.end_at = r.timestamp ?? cur.end_at;
    }
  }
  return {
    session_id: sessionId,
    // hay_mas: quedan intercambios anteriores sin mostrar (en el archivo o fuera de la ventana leida).
    hay_mas: turns.length > maxTurns || (recs.length > 0 && recsStart > 0),
    turns: turns.slice(-maxTurns).map((t) => ({
      ...t,
      reply: t.replies.at(-1) ?? null,
      tools: t.tools.slice(-25),
      tool_count: t.tools.length,
      replies: undefined,
    })),
  };
}
