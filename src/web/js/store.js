// Ajustes del panel (localStorage). Todo lo personalizable vive aqui.
const KEY = "monitor-sesiones:v2";

/** @type {import("./api-types.js").SessionState[]} */
export const STATES = ["necesita_input", "esperando", "trabajando", "en_pausa", "vacia", "cerrada"];
/** @type {Record<import("./api-types.js").SessionState, string>} */
export const STATE_LABEL = {
  necesita_input: "Te necesita",
  esperando: "Tu turno",
  trabajando: "Trabajando",
  en_pausa: "En pausa",
  vacia: "Sin uso",
  cerrada: "Cerrada",
};

/** @type {Record<string, string>} */
export const FIELDS = {
  proyecto: "Proyecto (repos)",
  accion: "Qué está haciendo ahora",
  pedido: "Tu último pedido",
  respuesta: "Última respuesta de Claude",
  ab: "Work items (AB#)",
  prs: "Pull requests",
  contexto: "Uso de contexto",
  archivos: "Archivos editados",
  rama: "Rama git",
  git: "Git y PRs (cambios sin commit, estado de los PR)",
  nota: "Notas",
};

// Vistas que vienen de fabrica; las del usuario se agregan a continuacion.
/** @type {PanelView[]} */
export const BUILTIN_VIEWS = [
  { id: "todo", name: "Todo", icon: "◎", filter: {} },
  { id: "pendientes", name: "Pendientes", icon: "⚑", filter: { pending: true } },
  { id: "sinver", name: "Sin ver", icon: "●", filter: { onlyUnseen: true } },
  { id: "trabajando", name: "Trabajando", icon: "⟳", filter: { states: ["trabajando"] } },
  { id: "hoy", name: "Hoy", icon: "☀", filter: { today: true } },
];

/**
 * A filter of a view: the built-in views, the ones the person saves, and the ad hoc filters of the top bar.
 * @typedef {object} ViewFilter
 * @property {boolean} [pending]
 * @property {boolean} [onlyUnseen]
 * @property {boolean} [onlyPinned]
 * @property {boolean} [today]
 * @property {string[]} [states]
 * @property {string[]} [repos]
 * @property {string[]} [noteKinds]
 * @property {string} [text]
 */
/** @typedef {{ id: string, name: string, icon: string, filter: ViewFilter }} PanelView */
/**
 * The panel settings kept in localStorage.
 * @typedef {object} Settings
 * @property {string} layout bandeja | tabla | tablero | archivos
 * @property {string} assetType
 * @property {string} theme
 * @property {string} density
 * @property {Record<string, boolean>} fields
 * @property {string[]} quickReplies
 * @property {PanelView[]} views
 * @property {string} activeView
 * @property {string[]} hiddenViews
 * @property {Record<string, string>} projectColors
 * @property {Record<string, string>} autoColors
 * @property {{ groupBy: string, focus: boolean, order: Record<string, string[]> }} kanban
 * @property {{ sort: string, dir: number }} table
 * @property {Record<string, boolean>} collapsed
 * @property {Record<string, boolean>} notify
 * @property {Record<string, number>} thresholds
 * @property {boolean} showArchived
 * @property {boolean} chatsEnPanel new chats of Projects open as a panel-owned session (claude -p) instead of a VS Code tab
 */

/** @type {Settings} */
const DEFAULTS = {
  layout: "bandeja", // bandeja | tabla | tablero | archivos
  assetType: "todos", // filtro de la vista Archivos
  theme: "dark", // system | light | dark (oscuro por defecto: recomendacion del sistema de diseño)
  density: "comoda", // comoda | compacta
  fields: {
    proyecto: true,
    accion: true,
    pedido: true,
    respuesta: true,
    ab: true,
    prs: true,
    contexto: true,
    archivos: true,
    rama: false,
    nota: true,
    git: true,
  },
  quickReplies: ["dale", "sí, continúa", "súbelo", "explícamelo más corto", "¿qué falta para terminar?", "no, espera"],
  views: [], // vistas guardadas por el usuario: { id, name, icon, filter }
  activeView: "todo",
  hiddenViews: [], // vistas de fabrica ocultas
  projectColors: {}, // repo -> #rrggbb elegido por la persona
  autoColors: {}, // repo -> color asignado automaticamente (estable, sin repetir mientras alcance la paleta)
  kanban: { groupBy: "estado", focus: false, order: {} },
  table: { sort: "prioridad", dir: 1 },
  collapsed: { cerrada: true },
  notify: {
    enabled: false,
    sound: true,
    onlyHidden: false,
    necesita: true,
    termino: true,
    pregunta: true,
    sinver: false,
  },
  thresholds: { pausaH: 3, conflictoH: 24, contextoPct: 85, cerradasH: 12 },
  showArchived: false,
  chatsEnPanel: false, // new chats of Projects: a panel-owned session (claude -p) instead of VS Code
};

/** Overlays the stored value on the defaults, key by key; arrays and scalars are replaced whole. @param {unknown} base @param {unknown} over @returns {unknown} */
function merge(base, over) {
  if (Array.isArray(base) || typeof base !== "object" || base === null) return over ?? base;
  const b = /** @type {Record<string, unknown>} */ (base);
  const o = /** @type {Record<string, unknown>} */ (over ?? {});
  /** @type {Record<string, unknown>} */
  const out = { ...b };
  for (const k of Object.keys(o)) out[k] = merge(b[k], o[k]);
  return out;
}

export const settings = /** @type {Settings} */ (merge(DEFAULTS, JSON.parse(localStorage.getItem(KEY) || "{}")));
/** @type {Set<() => void>} */
const listeners = new Set();
/** @param {() => void} fn */
export const onChange = (fn) => listeners.add(fn);
/** @param {((s: Settings) => void) | undefined} [patchFn] */
export function save(patchFn) {
  if (patchFn) patchFn(settings);
  localStorage.setItem(KEY, JSON.stringify(settings));
  for (const fn of listeners) fn();
}
export const resetSettings = () => {
  localStorage.removeItem(KEY);
  location.reload();
};
export const exportSettings = () => JSON.stringify(settings, null, 2);
/** @param {string} text */
export function importSettings(text) {
  localStorage.setItem(KEY, JSON.stringify(cleanImported(JSON.parse(text))));
  location.reload();
}

const COLOR = /^#[0-9a-f]{6}$/i;
/** @param {unknown} c */
const validColor = (c) => typeof c === "string" && COLOR.test(c);

/** Imported settings merged over the defaults, with only #rrggbb project colors kept (they reach style attributes). @param {unknown} obj @returns {Settings} */
export function cleanImported(obj) {
  const out = /** @type {Settings} */ (merge(DEFAULTS, obj));
  const colors = out.projectColors && typeof out.projectColors === "object" ? out.projectColors : {};
  out.projectColors = Object.fromEntries(Object.entries(colors).filter(([, c]) => validColor(c)));
  return out;
}

export const allViews = () => [...BUILTIN_VIEWS.filter((v) => !settings.hiddenViews.includes(v.id)), ...settings.views];

// Paleta pensada para distinguirse en claro y oscuro.
const PALETTE = [
  "#4f7cff",
  "#e5484d",
  "#30a46c",
  "#f5a524",
  "#8e4ec6",
  "#12a5b0",
  "#a3e635",
  "#7c8b2c",
  "#d9730d",
  "#5b6b85",
];
/** @param {string | null | undefined} repo */
export function projectColor(repo) {
  if (!repo) return "transparent";
  const own = settings.projectColors[repo];
  if (validColor(own)) return own;
  if (!settings.autoColors[repo]) {
    // El primer color de la paleta que nadie use; si se acaban, el menos usado.
    const used = Object.values(settings.autoColors);
    const free =
      PALETTE.find((c) => !used.includes(c)) ??
      PALETTE.reduce((a, b) => (used.filter((x) => x === a).length <= used.filter((x) => x === b).length ? a : b));
    settings.autoColors[repo] = free;
    localStorage.setItem(KEY, JSON.stringify(settings));
  }
  return settings.autoColors[repo];
}

export function applyTheme() {
  let t = settings.theme;
  if (t === "system") t = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  if (!["light", "dark", "alto-contraste"].includes(t)) t = "dark";
  document.documentElement.dataset.theme = t;
  document.documentElement.dataset.density = settings.density;
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
