// Panel de ajustes: apariencia, datos visibles, colores, vistas, avisos, umbrales, el acceso desde el celular y la voz.

import { CFG } from "./config.js";
import { icon, VIEW_ICON } from "./icons.js";
import { TOKEN } from "./permissions.js";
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
import { ago, CLI_ON, esc, toast } from "./ui.js";
import {
  handsFree,
  readAloud,
  setHandsFree,
  setReadAloud,
  setSpeed,
  speed,
  VOICE_OK,
  VOICE_PRIVACY,
} from "./voice-pc.js";

/** @typedef {import("./api-types.js").LanStatus} LanStatus */
/** @typedef {import("./api-types.js").LanPairing} LanPairing */

const TABS = [
  ["apariencia", "Apariencia"],
  ["datos", "Datos"],
  ["colores", "Colores"],
  ["vistas", "Vistas"],
  ["avisos", "Avisos"],
  ["umbrales", "Umbrales"],
  ["celular", "Celular"],
];
/** The tabs: the voice one only when the server has voice switched on (config voice.enabled with Jarvis). */
const tabs = () => (CFG.voz ? [...TABS, ["voz", "Voz"]] : TABS);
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
    case "celular":
      return `<div data-lan><div class="muted">Cargando…</div></div>`;
    case "voz":
      return voiceHtml();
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

// ---------- Celular: the panel on the home Wi-Fi (src/server/lan.mjs) ----------
const ON_PC = ["127.0.0.1", "localhost"].includes(location.hostname);
/**
 * GET (no body) or POST a /api/lan route; a network failure answers { ok: false, reason }.
 * @param {string} url
 * @param {Record<string, unknown>} [body]
 * @returns {Promise<unknown>}
 */
const lanApi = (url, body) =>
  fetch(
    url,
    body === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
          body: JSON.stringify(body),
        },
  )
    .then((x) => x.json())
    .catch((e) => ({ ok: false, reason: String(e) }));
/** The code of the last pairing, while it has not expired. @type {{ url: string, qr: string, vence: string } | null} */
let lanQr = null;

/** @param {LanStatus | { ok: false, reason?: string }} st */
function lanHtml(st) {
  if (!ON_PC)
    return `<p class="muted">Estás en el celular. Emparejar, revocar y prender o apagar se hace desde el PC.</p>`;
  if (!st.ok) return `<p class="muted">No se pudo leer el estado (${esc(st.reason ?? "error")}).</p>`;
  const ip = st.escuchando[0] ?? st.direccion;
  const options = st.direcciones
    .map(
      (d) =>
        `<option value="${esc(d.address)}" ${d.address === ip ? "selected" : ""}>${esc(d.address)} · ${esc(d.nombre)}${d.virtual ? " (virtual)" : ""}</option>`,
    )
    .join("");
  const live = lanQr && Date.parse(lanQr.vence) > Date.now() ? lanQr : null;
  return `<p class="muted">Abre el panel desde el navegador del celular cuando está en el <b>mismo Wi-Fi</b> que este PC. Solo entran los celulares
    que emparejes con el código QR; cualquier otro ve «no emparejado». Úsalo en la red de tu casa, no en redes de oficina ni públicas (va sin cifrar).</p>
    ${field("Acceso desde el celular", st.enabled ? (st.escuchando.length ? `Escuchando en <span class="mono">http://${esc(ip)}:${st.puerto}</span>` : "Prendido, pero no está escuchando") : "Apagado", `<label class="switch"><input type="checkbox" data-lan-on ${st.enabled ? "checked" : ""}><i></i></label>`)}
    ${st.direcciones.length > 1 ? field("Red", "Si el celular no carga, prueba otra dirección", `<select class="input" data-lan-ip>${options}</select>`) : ""}
    ${st.error ? `<div class="pjn-err">${esc(st.error)}</div>` : ""}
    ${
      st.enabled && st.escuchando.length
        ? `<h4>Emparejar</h4>
      ${
        live
          ? `<div class="lan-qr">${live.qr}<div><div>Escanéalo con la cámara del celular.</div>
        <div class="muted small mono" style="overflow-wrap:anywhere">${esc(live.url)}</div>
        <div class="muted small">Un solo uso · vence en ${Math.max(1, Math.round((Date.parse(live.vence) - Date.now()) / 60000))} min</div></div></div>`
          : `<button class="btn primary" data-lan-pair>Emparejar celular</button>`
      }
      <p class="muted small">Si el celular no abre la página: la red de Windows debe ser «Privada» y el firewall debe permitir el puerto ${st.puerto}
        (PowerShell como administrador: <span class="mono">New-NetFirewallRule -DisplayName "Claude Session Panel (Wi-Fi)" -Direction Inbound -Protocol TCP -LocalPort ${st.puerto} -Profile Private -Action Allow</span>).</p>`
        : ""
    }
    <h4>Dispositivos emparejados</h4>
    ${
      st.dispositivos.length
        ? st.dispositivos
            .map(
              (
                d,
              ) => `<div class="viewrow"><span class="name">${esc(d.nombre)} <span class="muted small">· emparejado ${esc(ago(d.creado))} · visto ${esc(ago(d.visto))}${d.vencido ? " · <b>vencido</b>" : ""}</span></span>
        <button class="btn danger" data-lan-revoke="${esc(d.id)}">Revocar</button></div>`,
            )
            .join("")
        : `<div class="muted">Ninguno.</div>`
    }`;
}

/** @param {HTMLElement} el the settings pane */
async function lanRender(el) {
  const box = el.querySelector("[data-lan]");
  if (!box) return;
  const st = ON_PC
    ? /** @type {LanStatus | { ok: false, reason?: string }} */ (await lanApi("/api/lan"))
    : { ok: true };
  box.innerHTML = lanHtml(/** @type {LanStatus} */ (st));
}

/** Pair and revoke buttons of the pane; true when the click was one of them. @param {Event} e @param {HTMLElement} el */
async function lanClick(e, el) {
  const target = /** @type {Tgt} */ (e.target);
  if (target.closest("[data-lan-pair]")) {
    const r = /** @type {LanPairing} */ (await lanApi("/api/lan/emparejar", {}));
    if (r.ok) {
      const code = r;
      lanQr = code;
      setTimeout(
        () => {
          if (lanQr === code) {
            lanQr = null;
            lanRender(el);
          }
        },
        Date.parse(code.vence) - Date.now() + 500,
      );
    } else toast(`No se pudo crear el código (${r.reason ?? "error"})`);
    await lanRender(el);
    return true;
  }
  const rv = target.closest("[data-lan-revoke]");
  if (rv) {
    if (!confirm("¿Revocar este dispositivo? Tendrá que emparejarse de nuevo.")) return true;
    const r = /** @type {{ ok: boolean, reason?: string }} */ (
      await lanApi("/api/lan/revocar", { id: rv.dataset.lanRevoke })
    );
    toast(r.ok ? "Dispositivo revocado" : `No se pudo revocar (${r.reason ?? "error"})`);
    await lanRender(el);
    return true;
  }
  return false;
}

/** The switch and the network picker of the pane; true when the change was one of them. @param {Event} e @param {HTMLElement} el */
async function lanChange(e, el) {
  const x = /** @type {HTMLInputElement} */ (e.target);
  const on = x.closest("[data-lan-on]");
  const ip = x.closest("[data-lan-ip]");
  if (!on && !ip) return false;
  const body = on ? { on: x.checked } : { on: true, address: x.value };
  const r = /** @type {LanStatus | { ok: false, reason?: string }} */ (await lanApi("/api/lan/activar", body));
  lanQr = null;
  if (r.ok && r.enabled && !r.escuchando.length) toast("No se pudo escuchar en la red: mira el detalle");
  await lanRender(el);
  return true;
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

/** The voice tab: the privacy of the dictation said plainly, the three controls and what the server allows. */
function voiceHtml() {
  const privacy = `<p class="voice-privacy"><b>Privacidad.</b> ${esc(VOICE_PRIVACY)}</p>`;
  if (!VOICE_OK)
    return `${privacy}<p class="muted">Este navegador no tiene dictado por voz o la página no está en un contexto seguro: usa Chrome o Edge en http://127.0.0.1. En el celular no hay voz.</p>`;
  return [
    privacy,
    field(
      "Leer las respuestas de Jarvis en voz alta",
      "",
      `<label class="switch"><input type="checkbox" data-voice="leer" ${readAloud() ? "checked" : ""}><i></i></label>`,
    ),
    field(
      "Manos libres («Jarvis, …»)",
      "Segundo interruptor: deja el micrófono abierto hasta que lo apagues; se ve una burbuja mientras escucha",
      `<label class="switch"><input type="checkbox" data-voice="manos" ${handsFree() ? "checked" : ""}><i></i></label>`,
    ),
    field(
      "Velocidad de la voz",
      "0,8× a 2×",
      `<input class="input num" type="number" data-voice="vel" value="${speed()}" min="0.8" max="2" step="0.1">`,
    ),
    field(
      "Permisos y preguntas por voz",
      "Los activa el PC en su configuración (voice.approvals); sin eso Jarvis solo avisa que el permiso está en la pantalla",
      `<b>${CFG.voz_permisos ? "Activado" : "Apagado"}</b>`,
    ),
  ].join("");
}
/** @param {Event} e @returns {boolean} whether it was a voice control */
function voiceChange(e) {
  const x = /** @type {HTMLInputElement} */ (e.target);
  const what = x.dataset.voice;
  if (!what) return false;
  if (what === "leer") setReadAloud(x.checked);
  if (what === "manos") setHandsFree(x.checked);
  if (what === "vel") setSpeed(Math.min(2, Math.max(0.8, Number(x.value) || 1.1)));
  return true;
}

/** @param {() => string[]} knownRepos @param {() => void} onTestNotify */
export function openSettings(knownRepos, onTestNotify) {
  const el = /** @type {HTMLElement} */ (document.getElementById("settings")); // static in index.html
  const stabs = /** @type {HTMLElement} */ (el.querySelector(".stabs")); // static in index.html
  const spane = /** @type {HTMLElement} */ (el.querySelector(".spane")); // static in index.html
  const render = () => {
    stabs.innerHTML = tabs()
      .map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${l}</button>`)
      .join("");
    spane.innerHTML = pane(knownRepos());
    if (tab === "celular") lanRender(spane);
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
    if (tab === "celular" && (await lanClick(e, spane))) return;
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
  el.onchange = async (e) => {
    if (tab === "celular" && (await lanChange(e, spane))) return;
    if (tab === "voz" && voiceChange(e)) return;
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
