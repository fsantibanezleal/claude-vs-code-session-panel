/**
 * Who drives each session: VS Code (a tab + UI Automation) or the panel (claude -p, manager.mjs).
 * Translates the panel's state into the format of /api/sesiones and /pendiente, so the front end uses the same
 * components with both engines. With CLI_SESSIONS.on = false everything stays as before (VS Code only).
 */
import { CLI_SESSIONS, STALE_HOURS } from "../config.mjs";
import { classifyRequest, processesOfSession } from "../sessions/index.mjs";
import { createEscalation } from "./escalation.mjs";
import { manager as realManager } from "./manager.mjs";

/** @typedef {import("./manager.mjs").PanelManager} PanelManager */
/** @typedef {import("../sessions/pending.mjs").PendingRequest} PendingRequest */
/** @typedef {import("./escalation.mjs").Escalation} EscalationApi */

/**
 * The pending request of a panel session: the format of pendingRequest plus the request id and whether "do not ask
 * again" is possible; or { pending: false } when nothing waits.
 * @typedef {{ pending: false, motor: "panel" } | (PendingRequest & { motor: "panel", request_id: string, recordable: boolean, en_cola: number })} PanelPending
 */

/**
 * What the row says about a panel session (row.panel of GET /api/sesiones).
 * @typedef {object} EnginePanel
 * @property {boolean} vivo
 * @property {string} estado
 * @property {string | null} model
 * @property {string} modo
 * @property {string | null} effort
 * @property {number} costo
 * @property {number} pendientes
 * @property {string | null} ultimo_error
 * @property {import("./escalation.mjs").TaskState | null} tarea
 */

/**
 * The fields of a session row that markEngine reads and sets (an item of GET /api/sesiones).
 * @typedef {object} EngineRow
 * @property {string} session_id
 * @property {string} state necesita_input | trabajando | esperando | en_pausa | vacia | cerrada
 * @property {number | null} [pid]
 * @property {string | null} [entrypoint]
 * @property {string | null} [last_activity]
 * @property {string | null} [needs_input_detail]
 * @property {string | null} [motor] vscode | panel | otro (alive in another process) | null
 * @property {EnginePanel} [panel] only on panel sessions
 * @property {boolean} [dos_duenos] a VS Code tab is also open on a panel session
 */

/** Verifiable tasks with escalation over the panel's sessions (escalation.mjs). */
export const escalation = createEscalation({ manager: realManager });

/**
 * The CLI's alias from a full model id (claude-opus-5-5 -> opus).
 * @param {string | null | undefined} m
 */
export const modelAlias = (m) =>
  String(m ?? "")
    .match(/opus|sonnet|haiku|fable/i)?.[0]
    ?.toLowerCase() ?? null;

/**
 * Whether the panel owns the session (and panel sessions are switched on).
 * @param {string} sid
 * @param {{ manager?: PanelManager, on?: boolean }} [opts]
 */
export const isPanelSession = (sid, { manager = realManager, on = CLI_SESSIONS.on } = {}) => on && manager.owns(sid);

/**
 * Pending request of a panel session, in the format of pendingRequest (+ request_id and recordable).
 * @param {string} sid
 * @param {PanelManager} [manager]
 * @returns {PanelPending}
 */
export function panelPending(sid, manager = realManager) {
  const st = manager.state(sid);
  const p = st?.pendientes?.[0];
  if (!st || !p) return { pending: false, motor: "panel" };
  const c = classifyRequest({ id: p.request_id, name: p.herramienta, input: p.input }, p.at);
  return {
    ...c,
    motor: "panel",
    request_id: p.request_id,
    recordable: !p.decision && p.sugerencias.length > 0,
    en_cola: st.pendientes.length,
  };
}

/**
 * Marks the rows with their engine and, on the panel's, replaces the state (which Claude's registry does not know well
 * for a sleeping process) with the manager's. Mutates and returns rows.
 * @param {EngineRow[]} rows
 * @param {{ manager?: PanelManager, on?: boolean, processes?: (sid: string) => { pid: number, entrypoint: string | null }[],
 *   staleHours?: number, tasks?: { state: (sid: string) => import("./escalation.mjs").TaskState | null } }} [opts]
 * @returns {EngineRow[]}
 */
export function markEngine(
  rows,
  {
    manager = realManager,
    on = CLI_SESSIONS.on,
    processes = processesOfSession,
    staleHours = STALE_HOURS,
    tasks = escalation,
  } = {},
) {
  for (const r of rows) {
    r.motor = r.pid && r.entrypoint === "claude-vscode" ? "vscode" : null;
    const st = on ? manager.state(r.session_id) : null;
    // Alive in another process that is neither VS Code nor this panel (a terminal, another panel instance): there is no
    // tab to open. Opening its vscode:// link leaves an empty tab when its folder is not in the workspace.
    if (!st && r.pid && r.entrypoint !== "claude-vscode") {
      r.motor = "otro";
      continue;
    }
    if (!st) continue;
    r.motor = "panel";
    r.panel = {
      vivo: st.vivo,
      estado: st.estado,
      model: st.model,
      modo: st.modo,
      effort: st.effort,
      costo: st.costo,
      pendientes: st.pendientes.length,
      ultimo_error: st.ultimo_error,
      tarea: tasks?.state(r.session_id) ?? null,
    };
    r.pid = st.pid;
    if (st.vivo) {
      if (st.estado === "permiso") {
        r.state = "necesita_input";
        const p = panelPending(r.session_id, manager);
        r.needs_input_detail =
          "kind" in p
            ? p.kind === "choice"
              ? `Pregunta: ${p.summary}`
              : (p.summary ?? "Pide permiso")
            : "Pide permiso";
      } else if (st.estado === "trabajando") r.state = "trabajando";
      else r.state = r.state === "en_pausa" ? "en_pausa" : "esperando";
    } else {
      const stale = Date.now() - Date.parse(r.last_activity ?? "0") > staleHours * 3600e3;
      r.state = stale ? "en_pausa" : "esperando";
      r.needs_input_detail = null;
    }
    // One owner: if a VS Code tab is also alive on the same session, the transcript splits in two.
    r.dos_duenos = processes(r.session_id).some((p) => p.entrypoint === "claude-vscode");
  }
  return rows;
}
