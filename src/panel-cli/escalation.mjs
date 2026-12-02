/**
 * Verifiable task with escalation (cascade): a CLI session starts at a cheap level and, when each turn ends, the panel
 * runs a verification command (tests, linter, `databricks bundle validate`...). If it passes, the task is done; if it
 * fails, it goes up a rung and sends Claude the failure output so it fixes it.
 *
 * Ladder: first the EFFORT goes up within the same model (on Opus 5.5 and Sonnet 5.5 it does not invalidate the cache)
 * and only then the MODEL changes (that does rewrite the cache: it is the last resort). Basis: Anthropic measured that
 * retrying only the failures with more effort keeps the success rate at a little over half the cost, as long as there is
 * an automatic verifier (FrugalGPT / cascades, applied to agents).
 *
 * The command is typed by the person in the panel (POST with token) and runs in the session's folder, with the system
 * shell (cmd on Windows), as if they typed it. The state lives in memory: if the panel restarts the session goes on but
 * it is no longer verified by itself.
 *
 * The task fields (estado, detalle, intento, historial...) and the text sent to Claude are what the page reads and what
 * the model is told: they stay as upstream wrote them.
 */
import { exec } from "node:child_process";
import { errorMessage } from "../errors.mjs";

/** One rung of the ladder. @typedef {{ model: string, effort: string }} Rung */
/** The outcome of one verification run. @typedef {{ ok: boolean, codigo: number | string, salida: string, ms: number }} VerifyResult */
/** @typedef {import("./manager.mjs").PanelManager} PanelManager */
/** @typedef {import("./manager.mjs").PanelEvent} PanelEvent */

/**
 * The state of a verifiable task (what the page shows in the session detail).
 * @typedef {object} TaskState
 * @property {string} cmd
 * @property {string} estado trabajando | pausada | ok | fallo | detenida
 * @property {string} detalle
 * @property {number} intento
 * @property {number} max_intentos
 * @property {Rung | undefined} nivel
 * @property {boolean} verificando
 * @property {{ intento: number, model: string, effort: string, ok: boolean, codigo: number | string, ms: number, at: string }[]} historial
 * @property {{ ok: boolean, codigo: number | string, salida: string } | null} ultima
 */

/** Rungs in order of cost. @type {Rung[]} */
export const LADDER = [
  { model: "sonnet", effort: "low" },
  { model: "sonnet", effort: "medium" },
  { model: "sonnet", effort: "high" },
  { model: "opus", effort: "medium" },
  { model: "opus", effort: "high" },
  { model: "opus", effort: "xhigh" },
];
const OUTPUT_MAX = 3500;

/**
 * Index of the starting rung (or the nearest one above).
 * @param {string | null | undefined} model
 * @param {string | null | undefined} effort
 */
export function startRung(model, effort) {
  const order = ["low", "medium", "high", "xhigh", "max"];
  const m = /opus|fable/.test(model ?? "") ? "opus" : "sonnet";
  const e = order.indexOf(effort ?? "medium");
  const i = LADDER.findIndex((p) => p.model === m && order.indexOf(p.effort) >= e);
  return i >= 0 ? i : LADDER.findIndex((p) => p.model === m);
}

/** @param {unknown} s */
const clipEnd = (s) => {
  const t = String(s ?? "");
  return t.length > OUTPUT_MAX ? `…${t.slice(-OUTPUT_MAX)}` : t;
};

/**
 * Runs the verification command in the folder.
 * @param {string} cmd
 * @param {string} cwd
 * @param {number} [timeoutMs]
 * @returns {Promise<VerifyResult>}
 */
export function runVerification(cmd, cwd, timeoutMs = 10 * 60_000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    exec(cmd, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 20 * 1048576 }, (e, stdout, stderr) => {
      const code = e ? (e.killed ? "timeout" : (e.code ?? 1)) : 0;
      resolve({
        ok: !e,
        codigo: code,
        salida: clipEnd(`${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`.trim()),
        ms: Date.now() - t0,
      });
    });
  });
}

/**
 * The message sent to Claude after a failed verification.
 * @param {string} cmd
 * @param {VerifyResult} r
 * @param {number} attempt
 * @param {Rung} rung
 */
export function failureMessage(cmd, r, attempt, rung) {
  return `La verificación automática falló (intento ${attempt}). Comando: \`${cmd}\` · código de salida ${r.codigo}.
Últimas líneas de la salida:
\`\`\`
${r.salida || "(sin salida)"}
\`\`\`
Corrige la causa y deja la tarea lista para que esa verificación pase. Ahora trabajas con ${rung.model} y esfuerzo ${rung.effort}.`;
}

/**
 * @typedef {object} Task
 * @property {string} sid
 * @property {string} cmd
 * @property {string} cwd
 * @property {number} rung index into LADDER
 * @property {number} intento
 * @property {number} maxIntentos
 * @property {string} estado
 * @property {string} detalle
 * @property {TaskState["historial"]} historial
 * @property {TaskState["ultima"]} ultima
 * @property {boolean} verificando
 * @property {(() => void) | null} off unsubscribes from the session's events
 */

/**
 * Creates the watcher. manager: the panel's manager (or a test one). verify: injectable for the tests.
 * @param {{ manager: PanelManager, verify?: (cmd: string, cwd: string) => Promise<VerifyResult> }} deps
 */
export function createEscalation({ manager, verify = runVerification }) {
  /** @type {Map<string, Task>} */
  const tasks = new Map(); // sid -> state

  /**
   * @param {Task} t
   * @param {PanelEvent} ev
   */
  async function onTurnEnd(t, ev) {
    if (t.estado !== "trabajando" || t.verificando) return;
    if (!ev.ok) {
      t.estado = "pausada";
      t.detalle = `El turno terminó sin completarse (${ev.subtipo}); responde en la sesión o reintenta.`;
      return;
    }
    t.verificando = true;
    /** @type {VerifyResult} */
    let r;
    try {
      r = await verify(t.cmd, t.cwd);
    } finally {
      t.verificando = false;
    }
    const at = LADDER[t.rung] ?? /** @type {Rung} */ (LADDER[0]);
    t.historial.push({
      intento: t.intento,
      ...at,
      ok: r.ok,
      codigo: r.codigo,
      ms: r.ms,
      at: new Date().toISOString(),
    });
    t.ultima = { ok: r.ok, codigo: r.codigo, salida: r.salida };
    if (t.estado !== "trabajando") return; // it was stopped while verifying
    if (r.ok) {
      t.estado = "ok";
      t.detalle = `La verificación pasó en el intento ${t.intento} (${at.model} · ${at.effort}).`;
      return;
    }
    if (t.intento >= t.maxIntentos || t.rung >= LADDER.length - 1) {
      t.estado = "fallo";
      t.detalle = `Sigue fallando tras ${t.intento} intento(s). Necesita tu revisión.`;
      return;
    }
    // Up a rung: first effort (same cache), model last (new cache).
    t.rung++;
    t.intento++;
    const p = /** @type {Rung} */ (LADDER[t.rung]);
    try {
      manager.configure(t.sid, { model: p.model, effort: p.effort });
      manager.message(t.sid, failureMessage(t.cmd, r, t.intento - 1, p));
      t.detalle = `Falló; intento ${t.intento} con ${p.model} · ${p.effort}.`;
    } catch (e) {
      t.estado = "fallo";
      t.detalle = `No se pudo escalar: ${errorMessage(e)}`;
    }
  }

  /**
   * @param {Task} t
   * @returns {() => void}
   */
  const listen = (t) =>
    manager.subscribe(t.sid, (ev) => {
      if (ev.tipo !== "fin_turno") return;
      onTurnEnd(t, ev).catch((e) => {
        t.estado = "fallo";
        t.detalle = errorMessage(e);
      });
    });

  /**
   * Starts watching a panel session that was just created.
   * @param {string} sid
   * @param {{ cmd?: unknown, cwd: string, model?: string | null, effort?: string | null, maxIntentos?: unknown }} opts
   * @returns {TaskState}
   */
  function watch(sid, { cmd, cwd, model, effort, maxIntentos = 4 }) {
    if (!String(cmd ?? "").trim())
      throw Object.assign(new Error("Falta el comando de verificación"), { reason: "verificacion" });
    tasks.get(sid)?.off?.();
    /** @type {Task} */
    const t = {
      sid,
      cmd: String(cmd).trim(),
      cwd,
      rung: startRung(model, effort),
      intento: 1,
      maxIntentos: Math.max(1, Math.min(6, Number(maxIntentos) || 4)),
      estado: "trabajando",
      detalle: "Trabajando en el primer intento.",
      historial: [],
      ultima: null,
      verificando: false,
      off: null,
    };
    t.off = listen(t);
    tasks.set(sid, t);
    return summary(t);
  }

  /** @param {string} sid */
  function stop(sid) {
    const t = tasks.get(sid);
    if (!t) return { ok: false, reason: "sin_tarea" };
    t.off?.();
    t.estado = "detenida";
    t.detalle = "Verificación detenida desde el panel.";
    return { ok: true };
  }

  /**
   * Retries (after a pause or a failure): verifies again when the next turn ends.
   * @param {string} sid
   */
  function resume(sid) {
    const t = tasks.get(sid);
    if (!t) return { ok: false, reason: "sin_tarea" };
    if (t.estado === "detenida") t.off = listen(t);
    t.estado = "trabajando";
    t.detalle = "Se verificará al terminar el próximo turno.";
    t.maxIntentos = Math.max(t.maxIntentos, t.intento + 1);
    return { ok: true };
  }

  /**
   * @param {Task} t
   * @returns {TaskState}
   */
  const summary = (t) => ({
    cmd: t.cmd,
    estado: t.estado,
    detalle: t.detalle,
    intento: t.intento,
    max_intentos: t.maxIntentos,
    nivel: LADDER[t.rung],
    verificando: t.verificando,
    historial: t.historial,
    ultima: t.ultima,
  });

  return {
    watch,
    stop,
    resume,
    /**
     * @param {string} sid
     * @returns {TaskState | null}
     */
    state: (sid) => {
      const t = tasks.get(sid);
      return t ? summary(t) : null;
    },
  };
}
/** @typedef {ReturnType<typeof createEscalation>} Escalation */
