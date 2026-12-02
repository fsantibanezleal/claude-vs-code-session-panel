/**
 * "Jefe": you write what you want and the panel picks the project and the thread (projects/router.mjs), creates what is
 * missing and launches a panel session (claude -p) with the message. The text of the first message is built by the front
 * end with web/js/prompts.js (the same texts of Retomar / Seguir hilo / Nuevo hilo), so the scribe follows the chat as
 * always (upstream feat/jefe 0831575, 474a8da, 168db17). Every route is off by default (config jefe.enabled).
 *   POST /api/jefe          { texto }  -> { decision, alternativas[], auto, fuente, cost }  (each option carries `info`)
 *   POST /api/jefe/lanzar   { texto, opcion, prompt, model?, effort?, modo?, cwd? } -> { session_id, opcion }
 *                           opcion.accion = enviar_chat: nothing is launched, `prompt` is written to that chat (panel or VS Code)
 * Off (the default): the routes answer 404 { ok: false, reason: "jefe_desactivado" }. Jarvis has its own routes (jarvis.mjs).
 */
import fs from "node:fs";
import path from "node:path";
import { sendToSession } from "../../automation/actions.mjs";
import { CLI_SESSIONS, JEFE } from "../../config.mjs";
import { errorField, errorMessage } from "../../errors.mjs";
import { markEngine } from "../../panel-cli/engine.mjs";
import { manager as realManager } from "../../panel-cli/manager.mjs";
import { createProject, createThread } from "../../projects/changes.mjs";
import { jarvisSessionId } from "../../projects/jarvis-state.mjs";
import { INSTRUCTIONS_FILE, listProjects, PROJECTS_DIR } from "../../projects/model.mjs";
import { folderOf, normalize, openChats, route } from "../../projects/router.mjs";
import { queryModel } from "../../projects/scribe.mjs";
import { collectSessions } from "../../sessions/index.mjs";

/** @typedef {import("../http.mjs").Router} Router */
/** @typedef {import("../http.mjs").Ctx} Ctx */
/** @typedef {import("../../projects/router.mjs").RouteOption} RouteOption */
/** @typedef {import("../../projects/router.mjs").RouterSession} RouterSession */
/** @typedef {import("../../projects/router.mjs").ModelFn} ModelFn */

/**
 * Sessions of the last week, marked with their engine (panel, VS Code, another process).
 * @param {import("../../panel-cli/manager.mjs").PanelManager} manager
 * @returns {RouterSession[]}
 */
function sessionRows(manager) {
  const rows = collectSessions({ hours: 168, includeArchived: true }).sessions;
  markEngine(rows, { manager });
  return /** @type {RouterSession[]} */ (/** @type {unknown} */ (rows));
}
/**
 * The Jefe does not hand work to Jarvis (it is the one that commands, not a work chat).
 * @param {RouterSession[]} ss
 */
const withoutJarvis = (ss) => {
  const j = jarvisSessionId();
  return j ? ss.filter((s) => s.session_id.toLowerCase() !== j) : ss;
};
/**
 * @param {unknown} s
 * @param {number} n
 */
const oneLine = (s, n) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
/** @param {unknown} v */
const optString = (v) => (typeof v === "string" && v ? v : undefined);

/**
 * What the front end needs to build the first message with prompts.js.
 * @param {RouteOption} o
 * @param {import("../../projects/model.mjs").ProjectsList} flujos
 */
function info(o, flujos) {
  if (o.accion === "suelto" || o.accion === "enviar_chat") return null;
  if (o.accion === "proyecto_nuevo") {
    const base = path.join(PROJECTS_DIR, String(o.proyecto_nuevo));
    return {
      slug: o.proyecto_nuevo,
      title: o.titulo,
      ficha_path: path.join(base, "ficha.md"),
      instrucciones: { exists: false },
      historias: [],
      perfil: null,
      nuevo: true,
    };
  }
  const p = flujos.projects.find((x) => x.slug === o.proyecto);
  if (!p) return null;
  return {
    slug: p.slug,
    title: p.title,
    ficha_path: p.ficha_path,
    perfil: p.perfil ?? null,
    instrucciones: {
      exists: !!p.instrucciones?.exists,
      path: p.instrucciones?.path ?? path.join(p.path, INSTRUCTIONS_FILE),
    },
    historias: (p.historias ?? []).map((h) => ({ id: h.id })),
  };
}

/**
 * @param {Router} router
 * @param {{ manager?: import("../../panel-cli/manager.mjs").PanelManager, model?: ModelFn }} [deps] the tests inject a manager over the fake CLI
 */
export function register(router, { manager = realManager, model = (p, s) => queryModel(p, s) } = {}) {
  router.post(
    "/api/jefe",
    async (c) => {
      if (!JEFE.on) {
        c.json(404, { ok: false, reason: "jefe_desactivado" });
        return;
      }
      const ss = sessionRows(manager);
      const flujos = listProjects(/** @type {never} */ (ss));
      const r = await route(c.body.texto, { flujos, sessions: withoutJarvis(ss), model });
      if (r.ok)
        for (const o of [r.decision, ...r.alternativas, ...r.tareas.map((t) => t.decision)]) o.info = info(o, flujos);
      c.json(200, { ...r, cli: CLI_SESSIONS.on });
    },
    { limit: 64 * 1024 },
  );

  router.post(
    "/api/jefe/lanzar",
    async (c) => {
      if (!JEFE.on) {
        c.json(404, { ok: false, reason: "jefe_desactivado" });
        return;
      }
      const text = String(c.body.texto ?? "").trim();
      const prompt = String(c.body.prompt ?? "").trim();
      if (!prompt) {
        c.json(200, { ok: false, reason: "prompt" });
        return;
      }
      const ss = sessionRows(manager);
      const flujos = listProjects(/** @type {never} */ (ss));
      const o = normalize(c.body.opcion, flujos, openChats(withoutJarvis(ss), flujos));
      if (!o) {
        c.json(200, { ok: false, reason: "opcion_invalida" });
        return;
      }
      // To an open chat: the same path as "Enviar" (the manager when it is the panel's; otherwise the keyboard in VS Code).
      if (o.accion === "enviar_chat") {
        const chat = String(o.chat);
        /** @type {object} */
        let r;
        if (CLI_SESSIONS.on && manager.owns(chat)) {
          try {
            r = manager.message(chat, prompt);
          } catch (e) {
            r = { ok: false, reason: errorField(e, "reason") ?? "error", error: errorMessage(e) };
          }
        } else r = await sendToSession(chat, prompt);
        c.json(200, { ...r, session_id: chat, opcion: o, enviado: true });
        return;
      }
      if (!CLI_SESSIONS.on) {
        c.json(404, { ok: false, reason: "cli_desactivado" });
        return;
      }
      if (o.accion === "proyecto_nuevo") {
        const r = createProject(o.proyecto_nuevo, o.titulo, oneLine(text, 400));
        if (!r.ok) {
          c.json(200, { ...r, paso: "crear_proyecto" });
          return;
        }
      }
      if (o.accion === "hilo_nuevo") {
        const r = createThread(o.proyecto, o.hilo_nuevo, oneLine(text, 400));
        if (!r.ok) {
          c.json(200, { ...r, paso: "crear_hilo" });
          return;
        }
      }
      const asked = String(c.body.cwd ?? "").trim();
      const cwd = asked && fs.existsSync(asked) ? asked : folderOf(o.proyecto ?? o.proyecto_nuevo ?? null, flujos, ss);
      try {
        const r = manager.create({
          cwd,
          prompt,
          model: optString(c.body.model),
          effort: optString(c.body.effort),
          modo: optString(c.body.modo),
        });
        c.json(200, { ...r, opcion: o, cwd });
      } catch (e) {
        c.json(Number(errorField(e, "status") ?? 400), {
          ok: false,
          reason: errorField(e, "reason") ?? "error",
          error: errorMessage(e),
        });
      }
    },
    { limit: 128 * 1024 },
  );
}
