// Panel de ajustes: apariencia, datos visibles, colores, vistas, avisos y umbrales.

import { icon, VIEW_ICON } from "./icons.js";
import {
  BUILTIN_VIEWS,
  exportSettings,
  FIELDS,
  importSettings,
  projectColor,
  resetSettings,
  save,
  settings,
} from "./store.js";
import { CLI_ON, esc, toast } from "./ui.js";

const TABS = [
  ["apariencia", "Apariencia"],
  ["datos", "Datos"],
  ["colores", "Colores"],
  ["vistas", "Vistas"],
  ["avisos", "Avisos"],
  ["umbrales", "Umbrales"],
];
let tab = "apariencia";
const NL = String.fromCharCode(10);

/** @param {string} path @param {boolean} on */
const sw = (path, on) =>
  `<label class="switch"><input type="checkbox" data-path="${path}" ${on ? "checked" : ""}><i></i></label>`;
/** @param {string} title @param {string} hint @param {string} control */
const field = (title, hint, control) =>
  `<div class="field"><div class="lbl"><b>${title}</b>${hint ? `<span>${hint}</span>` : ""}</div>${control}</div>`;
/** @param {string} path @param {string} value @param {string[][]} opts */
const select = (path, value, opts) =>
  `<select class="input" data-path="${path}">${opts.map(([v, l]) => `<option value="${v}" ${v === value ? "selected" : ""}>${l}</option>`).join("")}</select>`;
/** @param {string} path @param {number} value @param {number} min @param {number} max @param {number} [step] */
const number = (path, value, min, max, step = 1) =>
  `<input class="input num" type="number" data-path="${path}" value="${value}" min="${min}" max="${max}" step="${step}">`;

/** @param {string[]} knownRepos */
function pane(knownRepos) {
  const s = settings;
  switch (tab) {
    case "apariencia":
      return [
        field(
          "Vista",
          "Cómo se organizan las sesiones (también con <kbd>g</kbd>)",
          select("layout", s.layout, [
            ["bandeja", "Bandeja + detalle"],
            ["tabla", "Tabla"],
            ["tablero", "Tablero"],
            ["archivos", "Archivos generados"],
            ["proyectos", "Proyectos (ficha + hilos)"],
          ]),
        ),
        field(
          "Tema",
          "Oscuro es el recomendado para uso prolongado",
          select("theme", s.theme, [
            ["dark", "Oscuro"],
            ["light", "Claro"],
            ["alto-contraste", "Alto contraste (VS Code)"],
            ["system", "Según el sistema"],
          ]),
        ),
        field(
          "Densidad",
          "Compacta muestra más sesiones por pantalla",
          select("density", s.density, [
            ["comoda", "Cómoda"],
            ["compacta", "Compacta"],
          ]),
        ),
        field(
          "Tablero: agrupar por",
          "",
          select("kanban.groupBy", s.kanban.groupBy, [
            ["estado", "Estado"],
            ["proyecto", "Proyecto"],
          ]),
        ),
        field("Tablero: modo foco", "Oculta lo que está en pausa o cerrado", sw("kanban.focus", s.kanban.focus)),
        field("Mostrar archivadas", "", sw("showArchived", s.showArchived)),
        CLI_ON
          ? field(
              "Abrir los chats de Proyectos con el CLI",
              "Retomar proyecto, nuevo hilo, consolidar…: abren una sesión con el CLI de Claude (claude -p) en vez de una pestaña de VS Code. Las dos se ven aquí. Shift+clic sigue copiando.",
              sw("chatsEnPanel", s.chatsEnPanel),
            )
          : "",
        field(
          "Orden manual del tablero",
          "Olvida lo que reordenaste arrastrando",
          `<button class="btn" data-do="reset-order">Restablecer</button>`,
        ),
      ].join("");
    case "datos":
      return (
        `<p class="muted">Qué información aparece en la lista, la tabla, el tablero y el detalle.</p>` +
        Object.entries(FIELDS)
          .map(([k, label]) => field(label, "", sw(`fields.${k}`, s.fields[k] !== false)))
          .join("") +
        `<h4>Respuestas rápidas</h4><p class="muted">Una por línea. Aparecen como botones en «Responder».</p>
      <textarea class="input" rows="6" style="width:100%" data-quickreplies>${esc((s.quickReplies ?? []).join(NL))}</textarea>`
      );
    case "colores":
      return (
        `<p class="muted">Cada proyecto recibe un color automático; aquí puedes fijar el tuyo.</p>` +
        (knownRepos.length
          ? knownRepos
              .map((repo) =>
                field(
                  esc(repo),
                  s.projectColors[repo] ? "personalizado" : "automático",
                  `<span style="display:flex;gap:6px;align-items:center"><input type="color" class="color" data-color="${esc(repo)}" value="${projectColor(repo)}">
        ${s.projectColors[repo] ? `<button class="btn icon" data-uncolor="${esc(repo)}" title="Volver al automático">${icon("rotate")}</button>` : ""}</span>`,
                ),
              )
              .join("")
          : `<div class="empty">Todavía no hay proyectos detectados.</div>`)
      );
    case "vistas":
      return `<p class="muted">Cambia de vista con <kbd>1</kbd>…<kbd>9</kbd>. Para crear una, filtra arriba y pulsa <b>Guardar vista</b>.</p>
      <h4>De fábrica</h4>${BUILTIN_VIEWS.map((v) => `<div class="viewrow">${icon(VIEW_ICON[v.id] ?? "star")}<span class="name">${esc(v.name)}</span>${sw(`hide:${v.id}`, !s.hiddenViews.includes(v.id))}</div>`).join("")}
      <h4>Tuyas</h4>${
        s.views.length
          ? s.views
              .map(
                (v) => `<div class="viewrow">${icon("star")}
        <input class="input name" data-vname="${esc(v.id)}" value="${esc(v.name)}"><button class="btn danger" data-vdel="${esc(v.id)}">Borrar</button></div>`,
              )
              .join("")
          : `<div class="muted">Aún no guardas ninguna.</div>`
      }`;
    case "avisos":
      return [
        field(
          "Avisos del navegador",
          "Notificación de Windows desde esta pestaña (debe quedar abierta)",
          sw("notify.enabled", s.notify.enabled),
        ),
        field("Sonido", "", sw("notify.sound", s.notify.sound)),
        field("Solo si la pestaña no está a la vista", "", sw("notify.onlyHidden", s.notify.onlyHidden)),
        `<h4>Avisar cuando…</h4>`,
        field("Pide permiso o una respuesta", "", sw("notify.necesita", s.notify.necesita)),
        field("Termina un turno", "", sw("notify.termino", s.notify.termino)),
        field("Termina con una pregunta para ti", "", sw("notify.pregunta", s.notify.pregunta)),
        field("Queda una sesión sin ver", "Marca de la extensión de VS Code", sw("notify.sinver", s.notify.sinver)),
        field("Probar", "", `<button class="btn" data-do="test-notify">Enviar aviso de prueba</button>`),
      ].join("");
    case "umbrales":
      return [
        field(
          "Pasa a «en pausa» tras",
          "horas sin respuesta tuya",
          number("thresholds.pausaH", s.thresholds.pausaH, 0.25, 168, 0.25),
        ),
        field(
          "Conflicto si editan lo mismo en",
          "horas",
          number("thresholds.conflictoH", s.thresholds.conflictoH, 1, 168),
        ),
        field(
          "Avisar contexto desde",
          "% de la ventana",
          number("thresholds.contextoPct", s.thresholds.contextoPct, 30, 100, 5),
        ),
        field(
          "Mostrar cerradas de las últimas",
          "horas",
          number("thresholds.cerradasH", s.thresholds.cerradasH, 1, 168),
        ),
        `<h4>Respaldo</h4>`,
        field(
          "Exportar ajustes",
          "Copia un JSON con todo (vistas, colores…)",
          `<button class="btn" data-do="export">Copiar</button>`,
        ),
        field("Importar ajustes", "Pega un JSON exportado", `<button class="btn" data-do="import">Importar</button>`),
        field("Restablecer todo", "", `<button class="btn danger" data-do="reset">Restablecer</button>`),
      ].join("");
    default:
      return "";
  }
}

/** @param {string} path dotted path into the settings, for example "notify.sound" @param {unknown} value */
function setPath(path, value) {
  save((s) => {
    const parts = path.split(".");
    let o = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (s));
    for (const p of parts.slice(0, -1)) o = /** @type {Record<string, unknown>} */ (o[p]);
    o[parts.at(-1) ?? ""] = value;
  });
}

/** @param {() => string[]} knownRepos @param {() => void} onTestNotify */
export function openSettings(knownRepos, onTestNotify) {
  const el = /** @type {HTMLElement} */ (document.getElementById("settings")); // static in index.html
  const stabs = /** @type {HTMLElement} */ (el.querySelector(".stabs")); // static in index.html
  const spane = /** @type {HTMLElement} */ (el.querySelector(".spane")); // static in index.html
  const render = () => {
    stabs.innerHTML = TABS.map(
      ([k, l]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${l}</button>`,
    ).join("");
    spane.innerHTML = pane(knownRepos());
  };
  el.classList.add("open");
  /** @type {HTMLElement} */ (document.getElementById("scrim")).classList.remove("hidden"); // static in index.html
  render();
  el.onclick = async (e) => {
    const t = /** @type {Tgt} */ (e.target).closest("[data-tab]");
    if (t) {
      tab = t.dataset.tab ?? tab;
      render();
      return;
    }
    if (/** @type {Tgt} */ (e.target).closest("[data-close]")) {
      closeSettings();
      return;
    }
    const un = /** @type {Tgt} */ (e.target).closest("[data-uncolor]");
    if (un) {
      save((s) => {
        delete s.projectColors[un.dataset.uncolor ?? ""];
      });
      render();
      return;
    }
    const del = /** @type {Tgt} */ (e.target).closest("[data-vdel]");
    if (del) {
      save((s) => {
        s.views = s.views.filter((v) => v.id !== del.dataset.vdel);
        if (s.activeView === del.dataset.vdel) s.activeView = "todo";
      });
      render();
      return;
    }
    const d = /** @type {Tgt} */ (e.target).closest("[data-do]")?.dataset.do;
    if (d === "reset-order") {
      save((s) => {
        s.kanban.order = {};
      });
      toast("Orden restablecido");
    }
    if (d === "test-notify") onTestNotify();
    if (d === "export") {
      await navigator.clipboard?.writeText(exportSettings());
      toast("Ajustes copiados");
    }
    if (d === "import") {
      const t = prompt("Pega aquí el JSON de ajustes:");
      if (t) {
        try {
          importSettings(t);
        } catch {
          toast("JSON inválido");
        }
      }
    }
    if (d === "reset" && confirm("¿Restablecer todos los ajustes del panel?")) resetSettings();
  };
  el.onchange = (e) => {
    const x = /** @type {HTMLInputElement} */ (e.target);
    const color = x.dataset.color;
    if (color) {
      save((s) => {
        s.projectColors[color] = x.value;
      });
      render();
      return;
    }
    if (x.dataset.quickreplies !== undefined) {
      save((s) => {
        s.quickReplies = x.value
          .split(NL)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 12);
      });
      return;
    }
    if (x.dataset.vname) {
      save((s) => {
        const v = s.views.find((w) => w.id === x.dataset.vname);
        if (v) v.name = x.value || "Vista";
      });
      return;
    }
    if (x.dataset.vicon) {
      save((s) => {
        const v = s.views.find((w) => w.id === x.dataset.vicon);
        if (v) v.icon = x.value.slice(0, 2) || "★";
      });
      return;
    }
    const p = x.dataset.path;
    if (!p) return;
    if (p.startsWith("hide:")) {
      const id = p.slice(5);
      save((s) => {
        s.hiddenViews = x.checked ? s.hiddenViews.filter((v) => v !== id) : [...s.hiddenViews, id];
      });
      return;
    }
    const value = x.type === "checkbox" ? x.checked : x.type === "number" ? Number(x.value) : x.value;
    setPath(p, value);
    if (p === "notify.enabled" && value && "Notification" in window && Notification.permission === "default")
      Notification.requestPermission();
  };
}

export function closeSettings() {
  document.getElementById("settings")?.classList.remove("open");
  if (!document.querySelector(".drawer.open")) document.getElementById("scrim")?.classList.add("hidden");
}

/** @typedef {import("./ui.js").Tgt} Tgt */
