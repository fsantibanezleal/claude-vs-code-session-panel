/**
 * «Terminar sesion»: la persona da por terminada una conversacion desde el panel.
 * Orden (decidido por el usuario el 2026-11-27): PRIMERO se cierra, despues se guarda.
 *   1. cerrar — cierra la pestaña en VS Code (cerrar_pestana.ps1, UI Automation) y archiva la sesion en el panel, pero
 *               solo si el cierre se confirmo o no habia pestaña viva (hallazgo L6). Lo que sigue sale de la
 *               transcripcion, que queda en disco. A panel-owned session (panel-cli/manager.mjs) has no tab: its
 *               process is closed and the panel lets it go, which counts as a confirmed close.
 *   2. guardar, segun la sesion:
 *        modo "hilo"   (tiene proyecto + hilo): el escribano resume lo pendiente en hilos/<hilo>.md y luego integra
 *                      ese hilo en ficha.md.
 *        modo "ficha"  (proyecto sin hilo, la sesion principal): el escribano integra lo reciente de la conversacion
 *                      directamente en ficha.md.
 *        In both modes, last, one learnings pass (learnings.mjs): the rules the user said go to instrucciones.md and,
 *                      in the main session, its errors go to "No repetir". Not fatal.
 *        modo "cerrar" (sin proyecto): solo se cierra y archiva; no hay donde guardar.
 *        modo "incognito" (primer mensaje «[incognito]»): se cierra y se borra su rastro local (sessions/incognito.mjs);
 *                      no se archiva (la sesion desaparece) ni se guarda nada.
 * Si el guardado falla, la sesion ya quedo cerrada: el error se muestra y «Terminar» se puede repetir (solo guarda;
 * el escribano recuerda lo avanzado). Corre en el servidor; estado en memoria: GET /api/flujos/sesion/<id>/terminar.
 */

import { closeSession } from "../automation/actions.mjs";
import { errorMessage } from "../errors.mjs";
import { isPanelSession } from "../panel-cli/engine.mjs";
import { manager } from "../panel-cli/manager.mjs";
import { deleteTrace } from "../sessions/incognito.mjs";
import { collectSessions, setSessionMeta } from "../sessions/index.mjs";
import { listProjects } from "./model.mjs";
import { consolidateCard, forceSession, learnSession, refresh, sessionScribeStatus } from "./scribe.mjs";
import { suggestAssignments } from "./suggest.mjs";

/**
 * The state of one close-out (GET /api/flujos/sesion/<id>/terminar): where it is, what each step returned.
 * modo: "hilo" (project and thread), "ficha" (project, no thread), "cerrar" (no project) or "incognito" (close and delete the trace).
 * @typedef {{ sid: string, modo: "hilo" | "ficha" | "cerrar" | "incognito", project: string | null, hilo: string | null, hiloFile: string | null,
 *   transcript: string | null, live: boolean, panel?: boolean, cerrar: boolean, paso: string, detalle: string | null, inicio: string,
 *   fin: string | null, error: string | null, hilo_result?: string | null, ficha_result?: import("./scribe.mjs").CardResult,
 *   aprendizajes_result?: import("./scribe.mjs").LearnResult,
 *   cerrar_result?: unknown, archivada?: boolean, borrar_result?: import("../sessions/incognito.mjs").TraceResult }} FinishJob
 */
/** @typedef {import("./model.mjs").SessionRow} SessionRow */
/** @typedef {{ ok: false, error: string } | { ok: true, modo: FinishJob["modo"], live: boolean, panel: boolean, transcript: string | null, project: string | null, hilo: string | null, hiloFile: string | null }} Resolved */

/** @type {Map<string, FinishJob>} */
const jobs = new Map(); // sid -> estado
const HILO_MAX_MS = 8 * 60_000;
const sleep = (/** @type {number} */ ms) => new Promise((ok) => setTimeout(ok, ms));

/**
 * @param {string} sid
 * @returns {Resolved}
 */
function resolver(sid) {
  const sessions = collectSessions({ hours: 168, includeArchived: true }).sessions;
  const s = sessions.find((x) => x.session_id === sid);
  if (!s) return { ok: false, error: "not_found" };
  const live = !!s.pid && s.entrypoint === "claude-vscode";
  const base = {
    ok: /** @type {const} */ (true),
    live,
    panel: isPanelSession(sid),
    transcript: s.transcript_path ?? null,
  };
  // An incognito chat never reaches a project: it is closed and its trace deleted. The mark is the row's own
  // `incognito` (the first prompt), the same field deleteTrace checks, so finish and deletion always agree.
  if (s.incognito) return { ...base, modo: "incognito", project: null, hilo: null, hiloFile: null };
  const flujos = listProjects(sessions);
  const a = suggestAssignments(sessions, flujos)[sid];
  if (!a?.project) return { ...base, modo: "cerrar", project: null, hilo: null, hiloFile: null };
  const p = flujos.projects.find((x) => x.slug === a.project);
  const h = a.hilo ? p?.hilos.find((x) => x.name === a.hilo) : null;
  if (h?.file) return { ...base, modo: "hilo", project: a.project, hilo: a.hilo, hiloFile: h.file };
  return { ...base, modo: "ficha", project: a.project, hilo: null, hiloFile: null };
}

/** @param {FinishJob} job */
async function pasoHilo(job) {
  const t0 = Date.now();
  let pasadas = 0;
  while (Date.now() - t0 < HILO_MAX_MS) {
    await refresh(); // relee el tamaño de la transcripcion
    const st = sessionScribeStatus(job.sid);
    if (!st.on) throw new Error("el escribano está apagado (scribe.enabled = false)");
    if (st.conocida) {
      // Una pasada que forzamos termino en error (processOne deja status al final de cada pasada).
      if (st.status === "error" && !st.corriendo && !st.en_cola && pasadas > 0)
        throw new Error(st.error ?? "error del escribano");
      if (st.al_dia && !st.corriendo && !st.en_cola) {
        job.hilo_result = st.result;
        return;
      }
      if (!st.corriendo && !st.en_cola) {
        const f = forceSession(job.sid);
        if (f.ok && !f.nada) pasadas++;
      }
      job.detalle = st.corriendo
        ? `resumiendo (${st.pendiente_kb} KB pendientes)`
        : `en cola (${st.pendiente_kb} KB pendientes)`;
    } else job.detalle = "esperando que el escribano registre la sesión";
    await sleep(3000);
  }
  throw new Error("el escribano tardó más de 8 min en el hilo");
}

/**
 * The last step: close the tab, then archive the session only when the close was confirmed or there was no live tab.
 * A failed close still ends the job (thread and card are saved): the result stays in `cerrar_result` and the session
 * stays unarchived, so the panel shows its warning.
 * @param {FinishJob} job
 * @param {{ closeSession: (sid: string) => Promise<{ ok: boolean }>, setSessionMeta: (sid: string, meta: { archived: boolean }) => unknown,
 *   releasePanelSession?: (sid: string) => { ok: boolean } }} [deps] releasePanelSession closes and lets go of a panel-owned session (default: the panel's manager)
 */
export async function closeAndArchive(job, deps = { closeSession, setSessionMeta }) {
  if (!job.cerrar) return;
  let closed = true;
  if (job.panel) {
    // A panel-owned session has no tab: its process is closed and the panel lets it go (the transcript stays on disk).
    job.paso = "cerrar";
    job.detalle = "cerrando la sesión del panel";
    job.cerrar_result = (deps.releasePanelSession ?? ((sid) => manager.release(sid)))(job.sid);
  } else if (job.live) {
    job.paso = "cerrar";
    job.detalle = "cerrando la pestaña en VS Code";
    const r = await deps.closeSession(job.sid);
    job.cerrar_result = r;
    closed = !!r?.ok;
  }
  job.archivada = false;
  // An incognito chat is not archived: its trace is deleted next and the session disappears.
  if (!closed || job.modo === "incognito") return;
  try {
    deps.setSessionMeta(job.sid, { archived: true });
    job.archivada = true;
  } catch {}
}

/** @param {{ reason: string, error?: string, falta?: string[] }} f */
const fallaFicha = (f) =>
  `la ficha no se actualizó (${f.reason}${f.error ? `: ${f.error}` : ""}${f.falta ? `: ${f.falta.join(", ")}` : ""})`;

/**
 * @typedef {{ closeSession: (sid: string) => Promise<{ ok: boolean }>, setSessionMeta: (sid: string, meta: { archived: boolean }) => unknown,
 *   releasePanelSession?: (sid: string) => { ok: boolean },
 *   deleteTrace?: (sid: string, transcript: string | null) => import("../sessions/incognito.mjs").TraceResult,
 *   pause?: (ms: number) => Promise<void>,
 *   saveThread: (job: FinishJob) => Promise<void>,
 *   consolidateCard: (project: string, hiloFile: string | null, opts: { sid: string, transcript?: string | null }) => Promise<import("./scribe.mjs").CardResult>,
 *   learnSession?: (sid: string, opts: { project: string, hilo: string | null, transcript: string }) => Promise<import("./scribe.mjs").LearnResult> }} FinishDeps
 */

/** @type {FinishDeps} */
const realDeps = {
  closeSession,
  setSessionMeta,
  saveThread: pasoHilo,
  consolidateCard,
  learnSession,
  deleteTrace: (sid, transcript) => deleteTrace(sid, { transcript, isPanelOwned: (s) => isPanelSession(s) }),
  pause: sleep,
};

/**
 * Deletes the local trace of a closed incognito chat, with nothing saved. VS Code lets go of the file a few seconds
 * after the tab closes, so it is retried; if it stays in use the job ends in an error and the minute sweep of
 * sessions/incognito.mjs deletes it as soon as it is free.
 * @param {FinishJob} job
 * @param {FinishDeps} deps
 */
async function deleteIncognitoTrace(job, deps) {
  const del = deps.deleteTrace ?? realDeps.deleteTrace;
  const pause = deps.pause ?? sleep;
  job.paso = "borrar";
  job.detalle = "borrando la transcripción y el rastro local";
  /** @type {import("../sessions/incognito.mjs").TraceResult | undefined} */
  let r;
  for (let i = 0; i < 10; i++) {
    await pause(i ? 3000 : 1500);
    r = del?.(job.sid, job.transcript);
    if (r?.ok) break;
  }
  job.borrar_result = r;
  if (!r?.ok) throw new Error("no se pudo borrar la transcripción (sigue en uso); se reintenta sola al cerrarse");
}

/**
 * Runs one close-out: close first, then save. A failed close does not stop the save (the tab can be closed by hand);
 * a failed save leaves the session closed and the error on the job.
 * @param {FinishJob} job
 * @param {FinishDeps} [deps]
 */
export async function runFinish(job, deps = realDeps) {
  try {
    await closeAndArchive(job, deps);
    if (job.modo === "incognito") {
      if (job.cerrar) await deleteIncognitoTrace(job, deps);
    } else if (job.modo === "hilo" && job.project && job.hiloFile) {
      job.paso = "hilo";
      job.detalle = null;
      await deps.saveThread(job);
      job.paso = "ficha";
      job.detalle = "actualizando la ficha con el hilo";
      job.ficha_result = await deps.consolidateCard(job.project, job.hiloFile, { sid: job.sid });
      if (!job.ficha_result.ok) throw new Error(`${fallaFicha(job.ficha_result)}; el hilo sí quedó guardado`);
    } else if (job.modo === "ficha" && job.project) {
      if (!job.transcript) throw new Error("la sesión no tiene transcripción");
      job.paso = "ficha";
      job.detalle = "actualizando la ficha con la conversación";
      job.ficha_result = await deps.consolidateCard(job.project, null, { sid: job.sid, transcript: job.transcript });
      if (!job.ficha_result.ok) throw new Error(fallaFicha(job.ficha_result));
    }
    if ((job.modo === "hilo" || job.modo === "ficha") && job.project && job.transcript && deps.learnSession) {
      // Rules the user said go to instrucciones.md; in the main session its errors also go to "No repetir". Not fatal.
      job.paso = "aprendizajes";
      job.detalle = "reglas y errores para los próximos chats";
      try {
        job.aprendizajes_result = await deps.learnSession(job.sid, {
          project: job.project,
          hilo: job.hilo,
          transcript: job.transcript,
        });
      } catch (e) {
        job.aprendizajes_result = { ok: false, reason: errorMessage(e) };
      }
    }
    job.paso = "listo";
    job.detalle = null;
  } catch (e) {
    job.error = errorMessage(e);
    job.paso = "error";
  } finally {
    job.fin = new Date().toISOString();
  }
}

/**
 * Inicia (o devuelve el que ya corre) el cierre de una sesion. cerrar=false: solo guarda (hilo y/o ficha).
 * @param {unknown} sessionId
 * @param {{ cerrar?: boolean }} [opts]
 */
export function finishSession(sessionId, { cerrar = true } = {}) {
  const sid = String(sessionId ?? "").toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(sid)) return { ok: false, reason: "session_invalida" };
  const prev = jobs.get(sid);
  if (prev && !prev.fin) return { ok: true, ya: true, ...prev };
  const r = resolver(sid);
  if (!r.ok) return { ok: false, reason: r.error };
  if ((r.modo === "cerrar" || r.modo === "incognito") && !cerrar)
    return { ok: false, reason: r.modo === "incognito" ? "incognito" : "sin_proyecto" };
  /** @type {FinishJob} */
  const job = {
    sid,
    modo: r.modo,
    project: r.project,
    hilo: r.hilo,
    hiloFile: r.hiloFile,
    transcript: r.transcript,
    live: r.live,
    panel: r.panel,
    cerrar: !!cerrar,
    paso: "inicio",
    detalle: null,
    inicio: new Date().toISOString(),
    fin: null,
    error: null,
  };
  jobs.set(sid, job);
  runFinish(job);
  return { ok: true, ...job };
}

/** @param {unknown} sid */
export function finishStatus(sid) {
  const j = jobs.get(String(sid ?? "").toLowerCase());
  return j ? { ok: true, ...j } : { ok: false, reason: "sin_proceso" };
}
