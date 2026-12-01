/**
 * «Terminar sesion»: cuando la persona da por terminada una conversacion, desde el panel:
 *   1. hilo   — el escribano resume en hilos/<hilo>.md todo lo que falte de la transcripcion (pasadas forzadas).
 *   2. ficha  — el escribano integra ese hilo en ficha.md (consolidateCard: reservas intactas, sin perder hilos).
 *   3. cerrar — cierra la pestaña en VS Code (cerrar_pestana.ps1, UI Automation) y archiva la sesion en el panel.
 * Corre en el servidor (sigue aunque se recargue el panel). Si el paso 1 o 2 falla, NO se cierra nada.
 * Estado por sesion en memoria: GET /api/flujos/sesion/<id>/terminar.
 */

import { closeSession } from "../automation/actions.mjs";
import { errorMessage } from "../errors.mjs";
import { collectSessions, setSessionMeta } from "../sessions/index.mjs";
import { listProjects } from "./model.mjs";
import { consolidateCard, forceSession, refresh, sessionScribeStatus } from "./scribe.mjs";
import { suggestAssignments } from "./suggest.mjs";

/**
 * The state of one close-out (GET /api/flujos/sesion/<id>/terminar): where it is, what each step returned.
 * @typedef {{ sid: string, project: string, hilo: string, hiloFile: string, live: boolean, cerrar: boolean, paso: string,
 *   detalle: string | null, inicio: string, fin: string | null, error: string | null, hilo_result?: string | null,
 *   ficha_result?: import("./scribe.mjs").CardResult, cerrar_result?: unknown, archivada?: boolean }} FinishJob
 */
/** @typedef {import("./model.mjs").SessionRow} SessionRow */
/** @typedef {{ ok: false, error: string, project?: string, s?: SessionRow } | { ok: true, s: SessionRow, project: string, hilo: string, hiloFile: string, live: boolean }} Resolved */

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
  const flujos = listProjects(sessions);
  const a = suggestAssignments(sessions, flujos)[sid];
  if (!a?.project) return { ok: false, error: "sin_proyecto", s };
  if (!a.hilo) return { ok: false, error: "sin_hilo", s, project: a.project };
  const p = flujos.projects.find((x) => x.slug === a.project);
  const h = p?.hilos.find((x) => x.name === a.hilo);
  if (!h?.file) return { ok: false, error: "hilo_no_existe", s, project: a.project };
  return {
    ok: true,
    s,
    project: a.project,
    hilo: a.hilo,
    hiloFile: h.file,
    live: !!s.pid && s.entrypoint === "claude-vscode",
  };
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
  throw new Error("el escribano tardó más de 8 min; no se cerró nada");
}

/**
 * The last step: close the tab, then archive the session only when the close was confirmed or there was no live tab.
 * A failed close still ends the job (thread and card are saved): the result stays in `cerrar_result` and the session
 * stays unarchived, so the panel shows its warning.
 * @param {FinishJob} job
 * @param {{ closeSession: (sid: string) => Promise<{ ok: boolean }>, setSessionMeta: (sid: string, meta: { archived: boolean }) => unknown }} [deps]
 */
export async function closeAndArchive(job, deps = { closeSession, setSessionMeta }) {
  if (!job.cerrar) return;
  let closed = true;
  if (job.live) {
    job.paso = "cerrar";
    job.detalle = "cerrando la pestaña en VS Code";
    const r = await deps.closeSession(job.sid);
    job.cerrar_result = r;
    closed = !!r?.ok;
  }
  job.archivada = false;
  if (!closed) return;
  try {
    deps.setSessionMeta(job.sid, { archived: true });
    job.archivada = true;
  } catch {}
}

/** @param {FinishJob} job */
async function correr(job) {
  try {
    job.paso = "hilo";
    await pasoHilo(job);
    job.paso = "ficha";
    job.detalle = "actualizando la ficha";
    const f = await consolidateCard(job.project, job.hiloFile, { sid: job.sid });
    job.ficha_result = f;
    if (!f.ok)
      throw new Error(
        `la ficha no se actualizó (${f.reason}${f.error ? `: ${f.error}` : ""}${f.falta ? `: ${f.falta.join(", ")}` : ""}); el hilo sí quedó guardado`,
      );
    await closeAndArchive(job);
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
 * Inicia (o devuelve el que ya corre) el cierre de una sesion. cerrar=false: solo guarda hilo y ficha.
 * @param {unknown} sessionId
 * @param {{ cerrar?: boolean }} [opts]
 */
export function finishSession(sessionId, { cerrar = true } = {}) {
  const sid = String(sessionId ?? "").toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(sid)) return { ok: false, reason: "session_invalida" };
  const prev = jobs.get(sid);
  if (prev && !prev.fin) return { ok: true, ya: true, ...prev };
  const r = resolver(sid);
  if (!r.ok) return { ok: false, reason: r.error, project: r.project ?? null };
  /** @type {FinishJob} */
  const job = {
    sid,
    project: r.project,
    hilo: r.hilo,
    hiloFile: r.hiloFile,
    live: r.live,
    cerrar: !!cerrar,
    paso: "inicio",
    detalle: null,
    inicio: new Date().toISOString(),
    fin: null,
    error: null,
  };
  jobs.set(sid, job);
  correr(job);
  return { ok: true, ...job };
}

/** @param {unknown} sid */
export function finishStatus(sid) {
  const j = jobs.get(String(sid ?? "").toLowerCase());
  return j ? { ok: true, ...j } : { ok: false, reason: "sin_proceso" };
}
