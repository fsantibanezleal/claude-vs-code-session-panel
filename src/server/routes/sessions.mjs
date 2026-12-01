/**
 * Routes for Claude Code sessions, activity, permissions and the VS Code actions.
 *   GET  /api/sesiones                 todas las sesiones (?hours=12&archivadas=1&pausa_h=&conflicto_h=)
 *   GET  /api/hoy                      resumen del dia agrupado por repo (Markdown)
 *   GET  /api/actividad?dia=           linea de tiempo del dia, tokens y costo estimado por sesion
 *   GET  /api/buscar?q=&dias=          busqueda en todas las conversaciones
 *   GET  /api/git                      estado git de los repos y PR de las sesiones
 *   GET  /api/pendientes               permisos/preguntas que esperan decision (deducidos del transcript)
 *   GET  /api/sesiones/<id>/detalle    ultimos intercambios
 *   GET  /api/sesiones/<id>/pendiente  que espera + clasificacion
 *   POST /api/sesiones/<id>/meta       { pinned?, archived?, note?, custom_title?, seen?, auto_accept? }
 *   POST /api/sesiones/<id>/enviar     { text }   paste and send it in the session's chat (automation/actions.mjs)
 *   POST /api/sesiones/<id>/adjunto?name=  (cuerpo binario, 25 MB) → { path } en ATTACHMENTS.dir (attachments.mjs)
 *   POST /api/sesiones/<id>/cerrar     close its editor tab (its Close button, through UI Automation)
 *   GET  /api/choques?ruta=&horas=&excluir=  choques + otras sesiones abiertas que ya editaron esa ruta o repo (clashes.mjs)
 *   POST /api/sesiones/<id>/responder { decision | keys | options, expect? }  answer its dialog (expect = reviewed request id)
 *   POST /api/sesiones/<id>/abrir     { prompt? }  bring its chat to the front in the window that holds it (never a blind link)
 *   GET  /api/sesiones/<id>/ubicacion  read only: where its chat is (window, tab) and what an action would do
 *   GET  /api/autoaccept               auto-accept switches, open prompts and latest outcomes
 *   POST /api/autoaccept               { all }  global switch: auto-accept every VS Code chat
 *   GET  /api/automation/snapshot      read only: every VS Code window, its editor tabs, visible permission dialogs
 *   GET  /api/permisos                 modo de aprobacion remota + pedidos
 *   POST /api/permisos/modo            { on, hours }
 *   POST /api/permisos/decidir         { ids, decision, skip_risky? }
 * Send, answer, close, open and auto-accept go through src/automation (one UI worker, one queue); all are off with
 * config.keyboard = false.
 */

import { dayActivity } from "../../activity/activity.mjs";
import { detectClashes, markRepos, whoEdits } from "../../activity/clashes.mjs";
import { dailyMarkdown } from "../../activity/daily.mjs";
import { searchTranscripts } from "../../activity/search.mjs";
import {
  automationSnapshot,
  closeSession,
  locateSession,
  respondToSession,
  revealSession,
  sendToSession,
} from "../../automation/actions.mjs";
import { autoAcceptStatus, setAutoAcceptAll } from "../../automation/auto-accept.mjs";
import {
  assessRisk,
  decide,
  getHookSeen,
  getMode,
  listRequests,
  setMode,
  WAIT_SECS,
} from "../../automation/permissions.mjs";
import { buscarArchivo, revelar } from "../../automation/reveal.mjs";
import { ATTACHMENTS } from "../../config.mjs";
import { gitInfo } from "../../integrations/git.mjs";
import { saveAttachment } from "../../sessions/attachments.mjs";
import { collectSessions, pendingRequest, sessionDetail, sessionRow, setSessionMeta } from "../../sessions/index.mjs";
import { num } from "../http.mjs";

/** @typedef {import("../http.mjs").Router} Router */

const SID = "([0-9a-f-]{36})";
/** @param {string} suffix */
const sid = (suffix) => new RegExp(`^\\/api\\/sesiones\\/${SID}\\/${suffix}$`, "i");

/** @param {Router} router */
export function register(router) {
  router.get("/api/sesiones", (c) => {
    const data = collectSessions({
      hours: num(c.query.get("hours"), 12, 1, 168),
      includeArchived: c.query.get("archivadas") === "1",
      staleHours: num(c.query.get("pausa_h"), undefined, 0.25, 168),
      conflictHours: num(c.query.get("conflicto_h"), undefined, 1, 168),
    });
    markRepos(data.sessions, detectClashes(data.sessions));
    c.json(200, data);
  });
  // Chequeo previo de un chat antes de editar (regla 2): ¿hay otra sesion abierta tocando ese repo o archivo?
  // otras: sesiones abiertas (menos ?excluir=<id>) que ya editaron esa ruta o repo, aunque aun no haya choque.
  router.get("/api/choques", (c) => {
    const sessions = collectSessions({ hours: 48 }).sessions;
    const ruta = c.query.get("ruta"),
      horas = num(c.query.get("horas"), undefined, 1, 72);
    c.json(200, {
      choques: detectClashes(sessions, { ruta, horas }),
      otras: ruta ? whoEdits(sessions, ruta, { horas, excluir: c.query.get("excluir") }) : [],
    });
  });
  router.get("/api/hoy", (c) => c.send(200, "text/markdown; charset=utf-8", dailyMarkdown()));
  router.get("/api/actividad", (c) => {
    const dia = c.query.get("dia");
    c.json(200, dayActivity(dia !== null && /^\d{4}-\d{2}-\d{2}$/.test(dia) ? dia : undefined));
  });
  router.get("/api/buscar", async (c) =>
    c.json(
      200,
      await searchTranscripts(String(c.query.get("q") ?? "").slice(0, 200), {
        days: num(c.query.get("dias"), 14, 1, 120),
      }),
    ),
  );
  router.get("/api/git", (c) => c.json(200, gitInfo(collectSessions({ hours: 24 }).sessions)));

  // Solo sesiones vivas de VS Code que esperan tu decision (necesita_input). NO viene del hook (la politica lo bloquea).
  router.get("/api/pendientes", (c) => {
    const out = [];
    for (const s of collectSessions({ hours: 24 }).sessions) {
      if (!s.pid || s.entrypoint !== "claude-vscode" || s.state !== "necesita_input") continue;
      /** @type {ReturnType<typeof pendingRequest>} */
      let p = null;
      try {
        p = pendingRequest(s.session_id);
      } catch {}
      if (!p) continue; // pendingRequest returns null when nothing is pending
      const detail = "detail" in p ? p.detail : null;
      const questions = "questions" in p ? p.questions : null;
      const risk =
        p.kind === "command"
          ? assessRisk(p.tool, { command: detail && "command" in detail ? (detail.command ?? undefined) : undefined })
          : null;
      out.push({
        id: p.id ?? null,
        session_id: s.session_id,
        title: s.title,
        open_url: s.open_url,
        workspace: s.workspace,
        auto_accept: !!s.auto_accept,
        kind: p.kind,
        manual: !!p.manual,
        tool: p.tool,
        summary: p.summary,
        detail: detail ?? null,
        questions: questions ?? null,
        risky: !!risk,
        risk_reason: risk,
      });
    }
    c.json(200, { pendientes: out, generated_at: new Date().toISOString() });
  });

  router.get(sid("detalle"), (c) =>
    c.json(200, sessionDetail(c.params[0], { maxTurns: num(c.query.get("turnos"), 8, 1, 400) })),
  );
  // Fila de cualquier sesion (aunque sea vieja): para abrir su conversacion en el panel desde Proyectos.
  router.get(sid("fila"), (c) => {
    const row = sessionRow(c.params[0]);
    if (row) markRepos([row], []);
    c.json(row ? 200 : 404, row ?? { error: "Sesión no encontrada" });
  });
  router.get(sid("pendiente"), (c) => {
    /** @type {ReturnType<typeof pendingRequest>} */
    let p = null;
    try {
      p = pendingRequest(c.params[0]);
    } catch {}
    c.json(200, p ?? { pending: false });
  });
  router.post(sid("meta"), (c) => c.json(200, setSessionMeta(c.params[0], c.body)));
  router.post(sid("enviar"), async (c) => c.json(200, await sendToSession(c.params[0], String(c.body.text ?? ""))), {
    limit: 64 * 1024,
  });
  router.post(sid("adjunto"), (c) => c.json(200, saveAttachment(c.params[0], c.query.get("name"), c.body)), {
    limit: ATTACHMENTS.maxBytes,
    raw: true,
  });
  // Abrir la carpeta de un archivo que la sesion menciona (lo ubica por nombre en sus documentos o su transcripcion).
  router.post(sid("revelar"), (c) => {
    const p = buscarArchivo(c.params[0], c.body.nombre);
    c.json(200, p ? revelar(p) : { ok: false, reason: "no_encontrado" });
  });
  router.post("/api/revelar", (c) => c.json(200, revelar(c.body.path)));
  router.post(sid("cerrar"), async (c) => c.json(200, await closeSession(c.params[0])));
  router.post(sid("responder"), async (c) =>
    c.json(
      200,
      await respondToSession(c.params[0], {
        decision: typeof c.body.decision === "string" ? c.body.decision : undefined,
        keys: Array.isArray(c.body.keys) ? c.body.keys : undefined,
        options: Array.isArray(c.body.options) ? c.body.options : undefined,
        expect: typeof c.body.expect === "string" ? c.body.expect : null,
      }),
    ),
  );
  router.post(
    sid("abrir"),
    async (c) => c.json(200, await revealSession(c.params[0], { prompt: String(c.body.prompt ?? "") })),
    {
      limit: 64 * 1024,
    },
  );
  router.get(sid("ubicacion"), async (c) => c.json(200, await locateSession(c.params[0])));

  router.get("/api/autoaccept", (c) => c.json(200, autoAcceptStatus({ limit: num(c.query.get("limit"), 50, 1, 200) })));
  router.post("/api/autoaccept", (c) => c.json(200, setAutoAcceptAll(!!c.body.all)));
  router.get("/api/automation/snapshot", async (c) => c.json(200, await automationSnapshot()));

  router.get("/api/permisos", (c) =>
    c.json(200, { mode: getMode(), wait_secs: WAIT_SECS, requests: listRequests(), hook: getHookSeen() }),
  );
  router.post("/api/permisos/modo", (c) => c.json(200, setMode(!!c.body.on, Number(c.body.hours) || 4)));
  router.post("/api/permisos/decidir", (c) => {
    const ids = Array.isArray(c.body.ids) ? c.body.ids.filter((x) => typeof x === "string").slice(0, 100) : [];
    c.json(200, {
      changed: decide(ids, typeof c.body.decision === "string" ? c.body.decision : "", {
        skipRisky: !!c.body.skip_risky,
      }),
    });
  });
}
