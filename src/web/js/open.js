// Opening Claude Code links (vscode://anthropic.claude-code/open?...) in VS Code.
//   An existing session (?session=<id>): ALWAYS through the server (POST /api/sesiones/<id>/abrir). The browser would
//   hand the link to whichever VS Code window was active last, and a window that does not hold that session answers
//   with a new, empty chat. The server selects the session's tab in the window that holds it, or focuses its owner
//   window before sending the link once (src/automation).
//   A new chat with a prompt (?prompt= only): the browser opens it (the active window is right for a new chat); with
//   send, through the server (POST /api/abrir), which also presses Enter. With a separate VS Code instance
//   (links_via_server) every link goes through the server.

import { CFG } from "./config.js";
import { errorMessage } from "./errors.js";
import { toast } from "./ui.js";

const VIA_SERVER = !!CFG.links_via_server;
const TOKEN =
  /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="monitor-token"]'))?.content ?? "";
const L = CFG.vscode_label;
const SESSION_LINK = /^vscode:\/\/anthropic\.claude-code\/open\?(?:[^#]*&)?session=([0-9a-f-]{36})/i;

/** Why an action on a VS Code chat did not happen, in words (shared by open, reply, approve). @param {string | null | undefined} reason */
export function actionWhy(reason) {
  /** @type {Record<string, string>} */
  const why = {
    window_unknown: `ninguna ventana abierta de ${L} contiene la carpeta de esta sesión (abre su workspace)`,
    owner_ambiguous: `dos ventanas de ${L} contienen su carpeta`,
    ambiguous: "hay más de una pestaña con ese título",
    focus_refused: `Windows no dejó traer su ventana de ${L} al frente`,
    not_revealed: `${L} no mostró la sesión`,
    tab_not_selected: "no pude activar su pestaña",
    no_vscode: `${L} no está abierto`,
    not_open: "la sesión ya no está abierta",
    not_found: "sesión desconocida",
    no_dialog: "no vi el diálogo en su pestaña",
    no_button: "no encontré el botón",
    not_applied: "hice clic pero la pregunta sigue abierta",
    changed: "la sesión ya pasó a otro pedido: revísalo de nuevo",
    title_mismatch: `${L} mostró otra pestaña`,
    focus_lost: "otra ventana tomó el foco",
    not_confirmed: `${L} no registró el mensaje tras 3 intentos`,
    timeout: "la automatización tardó demasiado",
    worker_unavailable: "no arrancó la automatización de Windows",
    keyboard_disabled: "la automatización está apagada (keyboard: false)",
  };
  return why[reason ?? ""] ?? `no se pudo (${reason ?? "sin detalle"})`;
}

/** @param {string} url @param {unknown} body @returns {Promise<ActionResult>} */
async function post(url, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
    body: JSON.stringify(body),
  });
  return r.json().catch(() => ({ ok: false, reason: `http_${r.status}` }));
}

/** @param {string} id @param {string} url @param {string} okMsg */
async function revealSession(id, url, okMsg) {
  toast(`Abriendo en ${L}…`, "external");
  /** @type {ActionResult} */
  let j;
  try {
    j = await post(`/api/sesiones/${id}/abrir`, {
      prompt: new URLSearchParams(url.split("?")[1] ?? "").get("prompt") ?? "",
    });
  } catch (e) {
    toast(`No se pudo abrir en ${L}: ${errorMessage(e)}`, "alert");
    return;
  }
  if (j.reason === "keyboard_disabled") {
    location.href = url;
    return;
  }
  if (!j.ok) {
    toast(`No se pudo abrir en ${L}: ${actionWhy(j.reason)}`, "alert");
    return;
  }
  toast(j.focused === false ? `${okMsg} (su ventana no pasó al frente)` : okMsg, "external");
}

/** @param {string} url @param {string} [okMsg] @param {{ send?: boolean }} [opts] */
export async function openVs(url, okMsg = `Abierto en ${L}`, { send = false } = {}) {
  if (!String(url ?? "").startsWith("vscode://")) {
    location.href = url;
    return;
  }
  const m = String(url).match(SESSION_LINK);
  if (m) return revealSession(m[1].toLowerCase(), String(url), okMsg);
  if (!VIA_SERVER && !send) {
    location.href = url;
    return;
  }
  try {
    toast(`Abriendo en ${L}…`, "external");
    const j = await post("/api/abrir", { url, send });
    if (j.ok && send && !j.sent)
      toast(`Quedó cargado pero no se envió (${j.send_reason ?? "sin foco"}): envíalo con Enter en ${L}.`, "alert");
    else if (j.ok) toast(`${okMsg}${j.started ? ` (se abrió ${L})` : ""}`, "external");
    else toast(`No se pudo abrir en ${L}: ${actionWhy(j.reason ?? j.error)}`, "alert");
  } catch (e) {
    toast(`No se pudo abrir en ${L}: ${errorMessage(e)}`, "alert");
  }
}

// Every <a href="vscode://...session=..."> of the panel goes through openVs (and every vscode:// link with a separate
// instance). Project chats open inside the panel (their view handles it); Ctrl/Shift+click still goes to VS Code.
document.addEventListener(
  "click",
  (e) => {
    const a = /** @type {Tgt} */ (e.target).closest?.('a[href^="vscode:"]');
    if (!a || e.defaultPrevented) return;
    const href = a.getAttribute("href") ?? ""; // the selector above guarantees the attribute
    if (!VIA_SERVER && !SESSION_LINK.test(href)) return;
    if (a.closest("[data-chatpanel]") && !a.closest("[data-vsonly]") && !(e.ctrlKey || e.metaKey || e.shiftKey)) return;
    if (a.closest("[data-act]")) return; // handled by the action router (app.js)
    e.preventDefault();
    openVs(href);
  },
  true,
);

/** @typedef {import("./ui.js").Tgt} Tgt */
/** @typedef {import("./api-types.js").ActionResult} ActionResult */
