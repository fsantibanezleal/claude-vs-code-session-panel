/**
 * Routes for Claude Code sessions, activity, permissions and the VS Code actions.
 *   GET  /api/sesiones                 todas las sesiones (?hours=12&archivadas=1&pausa_h=&conflicto_h=)
 *   GET  /api/hoy                      resumen del dia agrupado por repo (Markdown)
 *   GET  /api/actividad?dia=           linea de tiempo del dia, tokens y costo estimado por sesion
 *   GET  /api/costos?mes=AAAA-MM       en que se va el costo del mes: categorias, re-cache tras pausas, contexto, top (activity/costs.mjs)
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
 * Panel-owned sessions (panel-cli/engine.mjs + manager.mjs; off with config.cliSessions.enabled = false):
 *   send / answer / close / pending branch to the manager when the session is the panel's (no UI Automation).
 *   POST /api/sesiones/nueva           { cwd, prompt, model?, modo?, effort?, verificacion?: { cmd, max_intentos? } } -> { session_id }
 *   POST /api/sesiones/<id>/tarea      { accion: detener | reanudar }   verifiable task with escalation (panel-cli/escalation.mjs)
 *   POST /api/sesiones/<id>/permiso    { request_id?, decision: allow|deny, respuestas?, mensaje?, recordar? }
 *   POST /api/sesiones/<id>/interrumpir
 *   POST /api/sesiones/<id>/motor      { model?, modo?, effort? }   model/mode at once; effort relaunches the process
 *   POST /api/sesiones/<id>/al-panel   closes the VS Code tab and leaves the session to the panel
 *   POST /api/sesiones/<id>/a-vscode   the panel lets it go (closes its process); the page opens it in VS Code
 *   GET  /api/sesiones/<id>/vivo       SSE: notices of the process (to refresh at once)
 * The Jarvis session (projects/jarvis.mjs) is never auto-accepted: /meta refuses auto_accept for it, /permiso refuses "do not
 * ask again", /motor refuses the modes that approve on their own, and an answer given by voice (por_voz: true) only works
 * with config voice.approvals on, for the Jarvis session, from the PC and bound to the request id it was spoken for.
 * Send, answer, close, open and auto-accept go through src/automation (one UI worker, one queue); all are off with
 * config.keyboard = false.
 */

import { dayActivity } from "../../activity/activity.mjs";
import { detectClashes, markRepos, whoEdits } from "../../activity/clashes.mjs";
import { analyzeMonth, markCache } from "../../activity/costs.mjs";
import { dailyMarkdown } from "../../activity/daily.mjs";
import { searchTranscripts } from "../../activity/search.mjs";
import {
  automationSnapshot,
  closeSession,
  decisionOf,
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
import { ATTACHMENTS, CLI_SESSIONS, VOICE } from "../../config.mjs";
import { errorField, errorMessage } from "../../errors.mjs";
import { gitInfo } from "../../integrations/git.mjs";
import {
  isPanelSession,
  markEngine,
  modelAlias,
  panelPending,
  escalation as realEscalation,
} from "../../panel-cli/engine.mjs";
import { manager as realManager } from "../../panel-cli/manager.mjs";
import { isJarvisSession } from "../../projects/jarvis-state.mjs";
import { saveAttachment } from "../../sessions/attachments.mjs";
import {
  collectSessions,
  openUrl,
  pendingRequest,
  processesOfSession,
  sessionDetail,
  sessionRow,
  setSessionMeta,
} from "../../sessions/index.mjs";
import { localMonth } from "../../sessions/text.mjs";
import { num } from "../http.mjs";
import { isNetworkRequest } from "../lan.mjs";

/** @typedef {import("../http.mjs").Router} Router */
/** @typedef {import("../http.mjs").Ctx} Ctx */
/** @typedef {import("../../sessions/collect.mjs").SessionRow & { motor?: string | null }} MarkedRow a row after markEngine */
/** @typedef {import("../../sessions/pending.mjs").PendingRequest} PendingRequest */
/**
 * What the routes of the panel-owned sessions need besides the config; the tests inject a manager over a fake CLI.
 * @typedef {{ manager?: import("../../panel-cli/manager.mjs").PanelManager, escalation?: import("../../panel-cli/engine.mjs").EscalationApi }} PanelDeps
 */
/**
 * What GET /api/sesiones/<id>/vivo pushes for each event of the process (Server-Sent Events, one JSON per message).
 * @typedef {{ seq: number, tipo: string, texto: string | null }} LiveNotice
 */
/**
 * The answer of the panel-session actions that fail: the page words `reason` (see its RAZON table).
 * @typedef {{ ok: false, reason: string, error?: string }} PanelFailure
 */
/**
 * What the new routes answer on success (the failures are PanelFailure; "cli_desactivado" is a 404).
 * POST /api/sesiones/nueva; with `verificacion` the first state of the task comes back in `tarea`.
 * @typedef {{ ok: true, session_id: string, tarea?: import("../../panel-cli/escalation.mjs").TaskState }} NewSessionReply
 * POST /api/sesiones/<id>/a-vscode: the panel let the session go; the page opens `open_url`.
 * @typedef {{ ok: true, open_url: string }} ToVscodeReply
 * POST /api/sesiones/<id>/al-panel: adopted (or `ya`, already the panel's); `sigue_abierta` lists the processes left.
 * @typedef {{ ok: true, ya?: true } | { ok: false, reason: string, error?: string, procesos?: { pid: number, entrypoint: string | null }[] }} ToPanelReply
 * POST /api/sesiones/<id>/tarea: { ok: true } or { ok: false, reason: "sin_tarea" }.
 * POST /api/sesiones/<id>/permiso and /interrumpir: { ok: true } (or PanelFailure; interrupt on a sleeping one is
 * { ok: false, reason: "dormida" }). POST /api/sesiones/<id>/responder on a panel session: { ok: true } or
 * { ok: false, reason: "no_dialog" | "no_keys" | "changed" (with `now`) }.
 * POST /api/sesiones/<id>/motor: the panel state, see PanelState in panel-cli/manager.mjs.
 * The extra fields of a row of GET /api/sesiones and /fila: `motor`, `panel`, `dos_duenos` (panel-cli/engine.mjs
 * EngineRow), `cache` (activity/costs.mjs CacheState) and `context_tokens`.
 * @typedef {{ motor?: string | null, panel?: import("../../panel-cli/engine.mjs").EnginePanel, dos_duenos?: boolean,
 *   cache?: import("../../activity/costs.mjs").CacheState | null }} PanelRowFields
 */

const SID = "([0-9a-f-]{36})";
/** @param {string} suffix */
const sid = (suffix) => new RegExp(`^\\/api\\/sesiones\\/${SID}\\/${suffix}$`, "i");

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/**
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** @param {unknown} v @returns {string | undefined} */
const optString = (v) => (typeof v === "string" && v ? v : undefined);

/**
 * @param {Router} router
 * @param {PanelDeps} [deps]
 */
export function register(router, { manager = realManager, escalation = realEscalation } = {}) {
  /** @param {string} id */
  const ofPanel = (id) => isPanelSession(id, { manager });
  /**
   * Runs an action of the manager and answers its result, or { ok: false, reason } with the error's own status. The
   * panel sessions need no UI Automation, so this never looks at config.keyboard.
   * @param {Ctx} c
   * @param {() => object} fn
   */
  const withManager = (c, fn) => {
    if (!CLI_SESSIONS.on) {
      c.json(404, { ok: false, reason: "cli_desactivado" });
      return;
    }
    try {
      c.json(200, fn());
    } catch (e) {
      c.json(Number(errorField(e, "status") ?? 400), {
        ok: false,
        reason: errorField(e, "reason") ?? "error",
        error: errorMessage(e),
      });
    }
  };

  router.get("/api/sesiones", (c) => {
    const data = collectSessions({
      hours: num(c.query.get("hours"), 12, 1, 168),
      includeArchived: c.query.get("archivadas") === "1",
      staleHours: num(c.query.get("pausa_h"), undefined, 0.25, 168),
      conflictHours: num(c.query.get("conflicto_h"), undefined, 1, 168),
    });
    markRepos(data.sessions, detectClashes(data.sessions));
    markEngine(data.sessions, { manager });
    markCache(data.sessions);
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
  router.get("/api/costos", (c) => {
    const mes = c.query.get("mes") ?? localMonth();
    try {
      c.json(200, analyzeMonth(mes, { force: c.query.get("forzar") === "1" }));
    } catch (e) {
      c.json(400, { ok: false, reason: errorMessage(e) });
    }
  });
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

  // Live VS Code sessions and panel-owned sessions that wait for your decision (necesita_input). NOT from the hook (the
  // policy blocks it).
  router.get("/api/pendientes", (c) => {
    const out = [];
    const sessions = collectSessions({ hours: 24 }).sessions;
    markEngine(sessions, { manager });
    for (const s of /** @type {MarkedRow[]} */ (sessions)) {
      if (s.state !== "necesita_input") continue;
      const panel = s.motor === "panel";
      if (!panel && (!s.pid || s.entrypoint !== "claude-vscode")) continue;
      /** @type {PendingRequest | null} */
      let p = null;
      try {
        if (panel) {
          const pp = panelPending(s.session_id, manager);
          p = "kind" in pp ? pp : null;
        } else p = pendingRequest(s.session_id);
      } catch {}
      if (!p) continue; // nothing is pending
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
        motor: s.motor ?? null,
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
    if (row) {
      markRepos([row], []);
      markEngine([row], { manager });
      markCache([row]);
    }
    c.json(row ? 200 : 404, row ?? { error: "Sesión no encontrada" });
  });
  router.get(sid("pendiente"), (c) => {
    const id = c.params[0] ?? "";
    /** @type {ReturnType<typeof panelPending> | PendingRequest | null} */
    let p = null;
    try {
      p = ofPanel(id) ? panelPending(id, manager) : pendingRequest(id);
    } catch {}
    c.json(200, p ?? { pending: false });
  });
  router.post(sid("meta"), (c) => {
    const id = c.params[0] ?? "";
    // The Jarvis session is never auto-accepted: the page cannot turn it on (auto-accept.mjs ignores the flag anyway).
    if (c.body.auto_accept && isJarvisSession(id)) {
      c.json(200, { ok: false, reason: "jarvis_sin_autoaceptar" });
      return;
    }
    c.json(200, setSessionMeta(id, c.body));
  });
  router.post(
    sid("enviar"),
    async (c) => {
      const id = c.params[0] ?? "";
      const text = String(c.body.text ?? "");
      if (!ofPanel(id)) {
        c.json(200, await sendToSession(id, text));
        return;
      }
      try {
        c.json(200, manager.message(id, text));
      } catch (e) {
        c.json(200, { ok: false, reason: errorField(e, "reason") ?? "error", error: errorMessage(e) });
      }
    },
    { limit: 128 * 1024 },
  );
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
  // "Close" on a panel-owned session puts its process to sleep (it stays the panel's and resumes on the next message).
  router.post(sid("cerrar"), async (c) => {
    const id = c.params[0] ?? "";
    c.json(200, ofPanel(id) ? manager.sleep(id) : await closeSession(id));
  });
  router.post(sid("responder"), async (c) => {
    const id = c.params[0] ?? "";
    const answer = {
      decision: typeof c.body.decision === "string" ? c.body.decision : undefined,
      keys: Array.isArray(c.body.keys) ? c.body.keys : undefined,
      options: Array.isArray(c.body.options) ? c.body.options : undefined,
      expect: typeof c.body.expect === "string" ? c.body.expect : null,
    };
    // An answer by voice (por_voz): only with voice.approvals on, for the Jarvis session, from the PC, and bound to the
    // request id the spoken question was about (expect). The page asks the same way with the button: this only fences
    // the voice path.
    if (c.body.por_voz === true) {
      const refusal = !VOICE.approvals
        ? "voz_permisos_apagado"
        : isNetworkRequest(c.req)
          ? "voz_solo_pc"
          : !isJarvisSession(id) || !ofPanel(id)
            ? "voz_solo_jarvis"
            : answer.expect
              ? null
              : "falta_expect";
      if (refusal) {
        c.json(200, { ok: false, reason: refusal });
        return;
      }
    }
    if (!ofPanel(id)) {
      c.json(200, await respondToSession(id, answer));
      return;
    }
    // A panel session answers over the protocol, bound to the request the person reviewed (expect = its request id):
    // when the prompt in line is another one nothing is answered and the reason is "changed", as for VS Code.
    const options = (answer.options ?? [])
      .map((o) => String(o))
      .filter((o) => o.trim())
      .slice(0, 8);
    const d = decisionOf(answer);
    if (!d && !options.length) {
      c.json(200, { ok: false, reason: "no_keys" });
      return;
    }
    c.json(
      200,
      manager.answerAsKeys(id, { keys: d ? [d === "yes" ? "1" : "2"] : undefined, options, expect: answer.expect }),
    );
  });

  // ---------- panel-owned sessions ----------
  router.post(
    "/api/sesiones/nueva",
    (c) =>
      withManager(c, () => {
        const cwd = String(c.body.cwd ?? "").trim();
        const v = isRecord(c.body.verificacion) ? c.body.verificacion : null;
        if (v?.cmd && !String(v.cmd).trim())
          throw Object.assign(new Error("Falta el comando de verificación"), { reason: "verificacion" });
        // Before the session exists: a command the panel cannot run (shell syntax with no escalation.shellCommands).
        const problem = v?.cmd ? escalation.check(String(v.cmd)) : null;
        if (problem) throw Object.assign(new Error(problem), { reason: "verificacion" });
        const model = optString(c.body.model);
        const effort = optString(c.body.effort);
        const r = manager.create({ cwd, prompt: c.body.prompt, model, modo: optString(c.body.modo), effort });
        if (!v?.cmd) return r;
        return {
          ...r,
          tarea: escalation.watch(r.session_id, { cmd: v.cmd, cwd, model, effort, maxIntentos: v.max_intentos }),
        };
      }),
    { limit: 128 * 1024 },
  );
  router.post(sid("tarea"), (c) =>
    withManager(c, () => {
      const id = c.params[0] ?? "";
      return c.body.accion === "reanudar" ? escalation.resume(id) : escalation.stop(id);
    }),
  );
  router.post(
    sid("permiso"),
    (c) =>
      withManager(c, () => {
        // "Do not ask again" would auto-approve what Jarvis does next: its actions always ask.
        if (c.body.recordar === true && isJarvisSession(c.params[0] ?? ""))
          throw Object.assign(new Error("Jarvis siempre pregunta: no se puede recordar el permiso"), {
            reason: "jarvis_sin_autoaceptar",
          });
        return manager.decide(c.params[0] ?? "", c.body.request_id ? String(c.body.request_id) : null, {
          decision: c.body.decision,
          respuestas: isRecord(c.body.respuestas) ? c.body.respuestas : undefined,
          mensaje: c.body.mensaje,
          recordar: c.body.recordar === true,
        });
      }),
    { limit: 64 * 1024 },
  );
  router.post(sid("interrumpir"), (c) => withManager(c, () => manager.interrupt(c.params[0] ?? "")));
  router.post(sid("motor"), (c) =>
    withManager(c, () => {
      const id = c.params[0] ?? "";
      const modo = optString(c.body.modo);
      // The modes that approve on their own would be an auto-accept by another name.
      if ((modo === "acceptEdits" || modo === "bypassPermissions") && isJarvisSession(id))
        throw Object.assign(new Error("Jarvis no se acepta solo"), { reason: "jarvis_sin_autoaceptar" });
      return (
        manager.configure(id, { model: optString(c.body.model), modo, effort: optString(c.body.effort) }) ?? {
          ok: false,
          reason: "no_es_del_panel",
        }
      );
    }),
  );
  router.post(sid("a-vscode"), (c) =>
    withManager(c, () => {
      const id = c.params[0] ?? "";
      return { ...manager.release(id), open_url: openUrl(id) };
    }),
  );
  // To the panel: closes the VS Code tab (UI Automation), waits for its process to end and registers the session.
  router.post(sid("al-panel"), async (c) => {
    const id = c.params[0] ?? "";
    if (!CLI_SESSIONS.on) {
      c.json(404, { ok: false, reason: "cli_desactivado" });
      return;
    }
    if (manager.owns(id)) {
      c.json(200, { ok: true, ya: true });
      return;
    }
    const row = sessionRow(id);
    if (!row?.cwd) {
      c.json(404, { ok: false, reason: "not_found" });
      return;
    }
    const others = () => processesOfSession(id);
    if (others().some((p) => p.entrypoint === "claude-vscode")) {
      const r = await closeSession(id);
      if (!r?.ok) {
        c.json(200, { ok: false, reason: `cerrar_pestana:${"reason" in r ? r.reason : "error"}` });
        return;
      }
      for (let i = 0; i < 20 && others().length; i++) await sleep(500);
    }
    const left = others();
    if (left.length) {
      c.json(200, { ok: false, reason: "sigue_abierta", procesos: left });
      return;
    }
    try {
      c.json(200, manager.adopt(id, { cwd: row.cwd, model: modelAlias(row.model) }));
    } catch (e) {
      c.json(200, { ok: false, reason: errorField(e, "reason") ?? "error", error: errorMessage(e) });
    }
  });
  router.get(sid("vivo"), (c) => {
    const id = c.params[0] ?? "";
    if (!ofPanel(id)) {
      c.json(404, { ok: false, reason: "no_es_del_panel" });
      return;
    }
    c.res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    /** @param {string} chunk */
    const push = (chunk) => {
      try {
        c.res.write(chunk);
      } catch {
        /* the page went away: its close event unsubscribes */
      }
    };
    push(": ok\n\n");
    const off = manager.subscribe(id, (e) => {
      /** @type {LiveNotice} */
      const notice = { seq: e.seq, tipo: e.tipo, texto: e.texto ?? null };
      push(`data: ${JSON.stringify(notice)}\n\n`);
    });
    const ping = setInterval(() => push(": ping\n\n"), 25000);
    ping.unref();
    c.req.on("close", () => {
      off();
      clearInterval(ping);
    });
  });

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
