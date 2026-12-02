// Auto-accept in the panel: the top-bar switch for EVERY VS Code chat, and the latest automatic approvals.
// The per-session switch is the zap button of each session (POST /api/sesiones/<id>/meta { auto_accept }).
// The server approves on its own (src/automation/auto-accept.mjs): nothing here asks for confirmation, and only
// failures raise a notice (an approval is silent; its outcome shows on the session's "auto" pill).

import { LOCALE } from "./config.js";
import { errorMessage } from "./errors.js";
import { icon } from "./icons.js";
import { $, esc, toast } from "./ui.js";

const TOKEN =
  /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="monitor-token"]'))?.content ?? "";
/** @type {Record<string, string>} */
const STATUS = {
  approved: "aprobado solo",
  failed: "no se pudo aprobar",
  skipped: "pregunta: elígela tú",
  resolved: "respondido aparte",
  retrying: "reintentando",
};
/** @type {Record<string, string>} */
const REASON = {
  window_unknown: "ninguna ventana abierta contiene su carpeta",
  no_dialog: "no vi el diálogo",
  ambiguous: "dos pestañas con ese título",
  focus_refused: "Windows no dejó traer su ventana",
  timeout: "tardó demasiado",
  question: "pregunta con opciones",
  not_verified: "el diálogo no se cerró",
};

/** @type {AutoAcceptStatus} */
let state = { available: false, keyboard: false, running: false, all: false, sessions: [], events: [], open: [] };
/** @type {(id: string) => string} */
let titleOf = (id) => id.slice(0, 8);
let primed = false;
const announced = new Set();

/** Latest outcome per session (newest wins), for the session pill. */
/** @type {Map<string, AutoAcceptEvent>} */
export const lastBySession = new Map();

/** Text of one outcome, for tooltips and notices. @param {AutoAcceptEvent | null | undefined} e */
export function outcomeText(e) {
  if (!e) return "";
  const when = new Date(e.at).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const why =
    e.status === "approved"
      ? ""
      : e.reason && REASON[e.reason]
        ? ` (${REASON[e.reason]})`
        : e.reason && e.status !== "resolved"
          ? ` (${e.reason})`
          : "";
  return `${when} ${STATUS[e.status] ?? e.status}${why}`;
}

function paint() {
  const btn = $("#btn-autoall");
  if (!btn) return;
  /** @type {HTMLButtonElement} */ (btn).disabled = !state.available;
  btn.classList.toggle("on", !!state.all);
  const n = state.sessions.length;
  btn.innerHTML = `${icon("zap")}${state.all ? "Auto: todas" : n ? `Auto: ${n}` : "Auto"}`;
  const recent = state.events
    .slice(0, 6)
    .map((e) => `${titleOf(e.session_id)}: ${outcomeText(e)}`)
    .join("\n");
  // Which sessions the switch reaches: VS Code tabs need Windows and the keyboard on; the panel's own sessions do not.
  const scope = state.keyboard
    ? "todas las sesiones"
    : "las sesiones del panel (las de VS Code necesitan keyboard: true)";
  btn.title = !state.available
    ? "La aceptación automática necesita Windows y keyboard: true en config.json, o las sesiones del panel (cliSessions)."
    : `${state.all ? `Aceptación automática ACTIVA para ${scope} (clic para apagar).` : `Aceptar automáticamente los permisos de ${scope} (clic para activar).`}` +
      `\nPor sesión: el botón del rayo en cada una. Las preguntas con opciones nunca se responden solas.` +
      (recent ? `\n\nÚltimos:\n${recent}` : "");
}

function announce() {
  for (const e of [...state.events].reverse()) {
    const key = `${e.session_id}|${e.at}|${e.status}`;
    if (announced.has(key)) continue;
    announced.add(key);
    if (primed && e.status === "failed")
      toast(`Auto-aceptar: ${titleOf(e.session_id)}: ${outcomeText(e)}. Apruébalo aquí o en VS Code.`, "alert");
  }
  primed = true;
}

export async function loadAutoAccept() {
  try {
    state = await (await fetch("/api/autoaccept", { cache: "no-store" })).json();
  } catch {
    return;
  }
  lastBySession.clear();
  for (const e of [...(state.events ?? [])].reverse()) lastBySession.set(e.session_id, e);
  announce();
  paint();
}

export function initAutoAccept({ title } = /** @type {{ title?: (id: string) => string | undefined }} */ ({})) {
  if (title) titleOf = (id) => title(id) ?? id.slice(0, 8);
  document.addEventListener("click", async (e) => {
    if (!(/** @type {Tgt} */ (e.target).closest("#btn-autoall"))) return;
    const on = !state.all;
    try {
      const res = await fetch("/api/autoaccept", {
        method: "POST",
        headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
        body: JSON.stringify({ all: on }),
      });
      state = { ...state, ...(await res.json()) };
      paint();
      toast(
        on
          ? "Aceptación automática ACTIVA para todas las sesiones de VS Code (menos preguntas con opciones)"
          : "Aceptación automática global apagada (siguen las activadas por sesión)",
        "zap",
      );
    } catch (err) {
      toast(`No se pudo cambiar: ${esc(errorMessage(err))}`, "alert");
    }
  });
  paint();
}

/** @typedef {import("./ui.js").Tgt} Tgt */
/** @typedef {import("./api-types.js").AutoAcceptStatus} AutoAcceptStatus */
/** @typedef {import("./api-types.js").AutoAcceptEvent} AutoAcceptEvent */
