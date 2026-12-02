// "Jefe": shared by the desktop panel (jefe-dialog.js), the phone (mobile.js) and the CLI (src/cli/actions.mjs).
// The server decides project and thread (/api/jefe); here the first message is built with the texts of always
// (prompts-core.js) so the scribe follows the chat, and the session is launched (/api/jefe/lanzar).
//
// PURE: it imports nothing browser-specific (no DOM, no config.js), so the CLI loads it in Node and a test imports it
// there (test/web/jefe.test.mjs). The suite moves it to a shared package (plan v2): keep it free of the DOM.
import { profile, suggestProfile } from "./profiles.js";
import { corePrompts } from "./prompts-core.js";

/**
 * One destination as /api/jefe sends it (the wire format of src/projects/router.mjs RouteOption, plus `info`).
 * @typedef {object} JefeOption
 * @property {string} accion enviar_chat | seguir_hilo | hilo_nuevo | retomar | proyecto_nuevo | suelto
 * @property {string} [motivo]
 * @property {string} [chat]
 * @property {string} [chat_titulo]
 * @property {string} [chat_estado]
 * @property {string | null} [proyecto]
 * @property {string | null} [hilo]
 * @property {string} [hilo_file]
 * @property {string} [hilo_nuevo]
 * @property {string} [proyecto_nuevo]
 * @property {string} [titulo]
 * @property {string} [cwd]
 * @property {number} [confianza]
 * @property {import("./project-types.js").Project | null} [info] what the first message needs (null for a loose chat)
 */
/** @typedef {{ texto: string, decision: JefeOption }} JefeTask One of several tasks of a message. */
/** What a POST answers, as far as the Jefe reads it. @typedef {{ ok?: boolean, reason?: string, error?: string, session_id?: string, enviado?: boolean, opcion?: JefeOption }} JefeReply */
/** @typedef {(url: string, body: Record<string, unknown>) => Promise<JefeReply>} JefePost A POST of JSON that answers the parsed reply. */

export const ACTION = {
  enviar_chat: "Enviar a chat abierto",
  seguir_hilo: "Seguir hilo",
  hilo_nuevo: "Hilo nuevo",
  retomar: "Retomar proyecto",
  proyecto_nuevo: "Proyecto nuevo",
  suelto: "Chat suelto",
};

/**
 * { titulo, detalle } to show an option.
 * @param {JefeOption} o
 */
export function describe(o) {
  const p = o.info?.slug ?? o.proyecto ?? o.proyecto_nuevo;
  if (o.accion === "suelto") return { titulo: "Chat suelto", detalle: "Sin proyecto" };
  if (o.accion === "enviar_chat")
    return {
      titulo: `Chat abierto · ${o.chat_titulo ?? String(o.chat ?? "").slice(0, 8)}`,
      detalle: `${o.proyecto ? `${o.proyecto}${o.hilo ? ` · ${o.hilo}` : ""} · ` : ""}le escribo ahí${o.chat_estado === "trabajando" ? " (está trabajando: queda en cola)" : ""}`,
    };
  if (o.accion === "proyecto_nuevo") return { titulo: `Proyecto nuevo · ${p}`, detalle: o.titulo ?? "" };
  if (o.accion === "seguir_hilo") return { titulo: `${p} · ${o.hilo}`, detalle: "Seguir este hilo" };
  if (o.accion === "hilo_nuevo") return { titulo: `${p} · ${o.hilo_nuevo}`, detalle: "Hilo nuevo" };
  return { titulo: String(p), detalle: "Retomar el proyecto" };
}

/**
 * First message of the session: the panel's text for that action plus what you wrote.
 * @param {unknown} message
 * @param {JefeOption} o
 */
export function promptFor(message, o) {
  const t = String(message ?? "").trim();
  const p = o.info;
  if (o.accion === "suelto" || o.accion === "enviar_chat" || !p) return t;
  if (o.accion === "seguir_hilo")
    return `${corePrompts.hilo(p, /** @type {import("./project-types.js").Hilo} */ ({ name: o.hilo ?? "", file: o.hilo_file ?? `${o.hilo}.md` }))}\n\n${t}`;
  if (o.accion === "hilo_nuevo") return corePrompts.nuevo(p, o.hilo_nuevo ?? "", t);
  if (o.accion === "proyecto_nuevo")
    return `Proyecto ${p.slug} (nuevo). Lee la ficha (${p.ficha_path}), complétala con el objetivo y propón los primeros pasos. Objetivo: ${t}`;
  return `${corePrompts.retomar(p)}\n\n${t}`;
}

/**
 * Model and effort: the project's profile wins; without one, the one suggested by the words of the message.
 * @param {unknown} message
 * @param {JefeOption} o
 */
export function engineFor(message, o) {
  const pf = profile(o.info?.perfil || suggestProfile(String(message ?? "")).id);
  return { model: pf.model, effort: pf.effort, perfil: pf };
}

/**
 * Launches the session of the chosen option. `post(url, body)` answers the JSON.
 * @param {JefePost} post
 * @param {unknown} message
 * @param {JefeOption} o
 * @param {Record<string, unknown>} [extra]
 */
export function launchOption(post, message, o, extra = {}) {
  const m = engineFor(message, o);
  const { info, confianza, ...opcion } = o;
  return post("/api/jefe/lanzar", {
    texto: message,
    opcion,
    prompt: promptFor(message, o),
    model: m.model,
    effort: m.effort,
    cwd: o.cwd,
    ...extra,
  });
}

/**
 * Several tasks, one after another.
 * @param {JefePost} post
 * @param {JefeTask[]} tasks
 * @returns {Promise<{ tarea: JefeTask, r: JefeReply }[]>}
 */
export async function launchTasks(post, tasks) {
  /** @type {{ tarea: JefeTask, r: JefeReply }[]} */
  const out = [];
  for (const t of tasks) out.push({ tarea: t, r: await launchOption(post, t.texto, t.decision) });
  return out;
}

/** Short explanation of a failure (words for the `reason` codes of the Jefe and Jarvis routes). */
export const JEFE_REASON = /** @type {Record<string, string>} */ ({
  no_text: "escribe un poco más",
  cli_desactivado: "las sesiones con el CLI están desactivadas en el PC",
  jefe_desactivado: "el Jefe está apagado en el PC (config jefe.enabled)",
  jarvis_desactivado: "Jarvis está apagado en el PC (config jarvis.enabled)",
  opcion_invalida: "esa opción ya no existe",
  parametros: "nombre no válido",
  ya_existe: "ese proyecto ya existe",
  no_existe: "el proyecto no existe",
  cwd: "la carpeta no existe",
  red: "sin conexión con el PC",
  title_mismatch: "VS Code mostraba otra pestaña",
  no_vscode: "VS Code no quedó al frente en el PC",
  not_open: "ese chat ya no está abierto",
});
/** @param {JefeReply | null | undefined} r */
export const jefeReason = (r) => JEFE_REASON[r?.reason ?? ""] ?? r?.error ?? r?.reason ?? "error";
