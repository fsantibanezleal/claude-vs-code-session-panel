/**
 * Pending permission or decision of a session, deduced from the transcript tail (the last
 * assistant tool_use without its tool_result) and classified. Read only.
 */
import fs from "node:fs";
import { readLiveRegistry } from "./registry.mjs";
import { actionLabel, clip } from "./text.mjs";
import { findTranscript, parseLines, readSlice, TAIL_BYTES } from "./transcript.mjs";

// ---------- Pedido de permiso/decisión pendiente ----------
// Los hooks pueden estar bloqueados por política (allowManagedHooksOnly), así que NO sabemos del permiso
// por un hook: lo deducimos del transcript. El último mensaje del asistente trae uno o más `tool_use`;
// si ninguno tiene su `tool_result` todavía, la sesión está esperando que apruebes esa(s) herramienta(s).
const EDIT_DIFF_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * What the permission dialog of an edit tool shows.
 * @typedef {object} PendingDiff
 * @property {string | undefined} file_path
 * @property {string | null} old
 * @property {string | null} new
 */

/**
 * A question of an AskUserQuestion call, clipped for the panel.
 * @typedef {object} PendingQuestion
 * @property {string | null} question
 * @property {string | null} header
 * @property {boolean} multiSelect
 * @property {{ label: string | null, description: string | null }[]} options
 */

/**
 * What a session waits for the person to approve (see pendingRequest).
 * @typedef {object} PendingRequest
 * @property {string | undefined} id the tool call id
 * @property {string | undefined} tool
 * @property {string | null} at ISO time of the request
 * @property {string | null} label
 * @property {"choice" | "plan" | "command" | "edit" | "tool"} kind
 * @property {boolean} manual true when only the person can answer (not one key)
 * @property {string | null} summary
 * @property {PendingQuestion[]} [questions] kind choice
 * @property {{ plan: string | null } | { command: string | null, description: string | null } | PendingDiff
 *   | { input: string | null }} [detail] by kind: plan, command, edit, tool
 */

/**
 * @param {import("./text.mjs").ContentBlock} c an Edit, Write, MultiEdit or NotebookEdit call
 * @returns {PendingDiff}
 */
function diffOf(c) {
  const i = c.input ?? {};
  if (c.name === "Write") return { file_path: i.file_path, old: "", new: clip(i.content, 1200) };
  if (c.name === "NotebookEdit") return { file_path: i.notebook_path, old: "", new: clip(i.new_source, 1200) };
  if (c.name === "MultiEdit" && Array.isArray(i.edits)) {
    return {
      file_path: i.file_path,
      old: clip(i.edits.map((e) => e.old_string ?? "").join("\n⋯\n"), 1200),
      new: clip(i.edits.map((e) => e.new_string ?? "").join("\n⋯\n"), 1200),
    };
  }
  return { file_path: i.file_path, old: clip(i.old_string, 1200), new: clip(i.new_string, 1200) };
}

/**
 * Qué está esperando aprobar una sesión, con su clasificación. Devuelve null si no hay nada pendiente.
 *  - kind "command"|"edit"|"plan"|"tool": binario (Aprobar = tecla "1", Rechazar = Esc).
 *  - kind "choice": pregunta de preferencias; la decide la persona. Si es una sola pregunta de
 *    selección única, cada opción trae la tecla que la elige; si es múltiple, manual: true.
 */
/**
 * @param {string} sessionId
 * @returns {PendingRequest | null}
 */
export function pendingRequest(sessionId) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error("session_id inválido");
  const live = readLiveRegistry().get(sessionId);
  const file = findTranscript(sessionId, live?.cwd ?? null, null);
  if (!file) return null;
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return null;
  }
  const start = Math.max(0, size - TAIL_BYTES);
  const recs = parseLines(readSlice(file, start, size - start), { dropFirst: start > 0 });

  // Último mensaje del asistente con tool_use, y todos los tool_result que vinieron después.
  /** @type {{ uses: import("./text.mjs").ContentBlock[], at: string | null } | null} */
  let lastUse = null;
  /** @type {Set<string>} */
  const resolved = new Set();
  for (const r of recs) {
    if (r.isSidechain) continue;
    const content = r.message?.content;
    if (!Array.isArray(content)) continue;
    if (r.type === "assistant") {
      const uses = content.filter((c) => c?.type === "tool_use");
      if (uses.length) {
        lastUse = { uses, at: r.timestamp ?? null };
        resolved.clear();
      }
    } else if (r.type === "user") {
      for (const c of content) if (c?.type === "tool_result" && c.tool_use_id) resolved.add(c.tool_use_id);
    }
  }
  if (!lastUse) return null;
  const pend = lastUse.uses.filter((c) => !(c.id && resolved.has(c.id)));
  if (!pend.length) return null; // ya respondidas: no hay permiso en espera

  // The dialog asks about one tool at a time.
  return classifyRequest(/** @type {import("./text.mjs").ContentBlock} */ (pend[0]), lastUse.at);
}

/**
 * Classifies a tool call that waits for a decision (command | edit | plan | choice | tool), in the format of
 * pendingRequest. Panel-owned sessions use it too (panel-cli/engine.mjs): their request arrives over the protocol.
 * @param {import("./text.mjs").ContentBlock} c a `tool_use` block
 * @param {string | null} [at] ISO time of the request
 * @returns {PendingRequest}
 */
export function classifyRequest(c, at = null) {
  const base = { id: c.id, tool: c.name, at, label: actionLabel(c) };

  if (c.name === "AskUserQuestion") {
    const questions = (c.input?.questions ?? []).map((q) => ({
      question: clip(q.question, 400),
      header: clip(q.header, 40),
      multiSelect: !!q.multiSelect,
      options: (q.options ?? []).map((o) => ({ label: clip(o.label, 120), description: clip(o.description, 240) })),
    }));
    // Las preferencias (AskUserQuestion) se responden en VS Code: elegir una opción no es una sola tecla
    // (son radios/checkboxes que luego se confirman), así que no se automatiza. La persona decide.
    return {
      ...base,
      kind: "choice",
      manual: true,
      summary: questions[0]?.question ?? "Elige una opción",
      questions,
    };
  }
  if (c.name === "ExitPlanMode") {
    return {
      ...base,
      kind: "plan",
      manual: false,
      summary: "Aprobar el plan para empezar a ejecutarlo",
      detail: { plan: clip(c.input?.plan, 1500) },
    };
  }
  if (c.name === "Bash") {
    return {
      ...base,
      kind: "command",
      manual: false,
      summary: c.input?.description ? clip(c.input.description, 120) : "Ejecutar un comando",
      detail: { command: clip(c.input?.command, 1500), description: clip(c.input?.description, 200) },
    };
  }
  if (c.name && EDIT_DIFF_TOOLS.has(c.name)) {
    const d = diffOf(c);
    return {
      ...base,
      kind: "edit",
      manual: false,
      summary: `Editar ${
        String(d.file_path ?? "")
          .split(/[\\/]/)
          .pop() || "un archivo"
      }`,
      detail: d,
    };
  }
  return {
    ...base,
    kind: "tool",
    manual: false,
    summary: `Permitir ${c.name}${base.label ? ` · ${base.label}` : ""}`,
    detail: { input: clip(JSON.stringify(c.input ?? {}), 800) },
  };
}
