// Configuracion publica del servidor (va en <meta name="panel-config"> del HTML; ver config.mjs → publicConfig).
const raw = /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="panel-config"]'))?.content ?? "";
/** @type {{ tags?: object }} */
let cfg = {};
try {
  cfg = JSON.parse(raw);
} catch {}
/**
 * @typedef {object} PanelConfig
 * @property {string} perfil
 * @property {string} vscode_label
 * @property {string} flujos_dir
 * @property {{ ficha: number, hilo: number, instrucciones: number }} limits
 * @property {string} brief_migracion
 * @property {string} extractor
 * @property {boolean} historial
 * @property {boolean} escriba
 * @property {boolean} teclado
 * @property {boolean} links_via_server
 * @property {boolean} ado
 * @property {{ types: string[], groups: string[], groupsLabel?: string }} tags
 * @property {string} locale
 * @property {boolean} sesiones_cli panel-owned sessions (claude -p without VS Code) are on (config cliSessions.enabled)
 * @property {string[]} roots the workspace roots of the config, offered as folders of a new session
 * @property {boolean} jefe the "Jefe" (one message picks project and thread) is on (config jefe.enabled)
 * @property {boolean} jarvis Jarvis (a panel session that runs the panel) is on (config jarvis.enabled)
 * @property {boolean} voz voice with Jarvis is on (config voice.enabled, needs Jarvis)
 * @property {boolean} voz_permisos answering permissions and questions by voice is on (config voice.approvals)
 */
export const CFG = /** @type {PanelConfig} */ ({
  perfil: "default",
  vscode_label: "VS Code",
  flujos_dir: "",
  limits: { ficha: 4500, hilo: 5500, instrucciones: 16000 },
  brief_migracion: "",
  extractor: "",
  historial: false,
  escriba: false,
  teclado: true,
  links_via_server: false,
  ado: false,
  locale: "es-CL",
  sesiones_cli: false,
  roots: [],
  jefe: false,
  jarvis: false,
  voz: false,
  voz_permisos: false,
  ...cfg,
});
CFG.tags = { types: ["proyectos-de-mejora", "entregas", "soporte", "gestion"], groups: [], ...(cfg.tags ?? {}) };
/**
 * Locale for every number and date the page formats (config `locale`, validated by the server). Times are shown in
 * the browser's own time zone.
 */
export const LOCALE = CFG.locale;
/** Perfil distinto del normal (p. ej. un sandbox con su propio CLAUDE_CONFIG_DIR). */
export const IS_ALT_PROFILE = CFG.perfil !== "default";

// En un perfil alternativo, una marca visible junto al nombre del panel (para no confundirlo con el normal).
if (IS_ALT_PROFILE) {
  const b = document.querySelector(".topbar .brand");
  const label = String(CFG.perfil)
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 12);
  if (b && !b.querySelector(".lab-badge"))
    b.insertAdjacentHTML(
      "beforeend",
      ` <span class="pill necesita_input lab-badge" title="Perfil ${label}">${label}</span>`,
    );
}
