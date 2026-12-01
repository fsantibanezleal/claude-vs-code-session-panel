// Boton «VS Code» de la barra: diagnostica un VS Code oculto o «fantasma» y lo rescata (server/routes/page.mjs →
// automation/vscode-rescue.mjs). Primero «Traer al frente» (no corta nada); «Reiniciar» cierra todos los Code.exe y
// corta los turnos en curso.
import { icon } from "./icons.js";
import { TOKEN } from "./permissions.js";
import { $, esc, toast } from "./ui.js";

/** @typedef {import("./api-types.js").VsState} VsState */
/** @typedef {import("./api-types.js").VsWindowState} VsWindowState */
/** @typedef {import("./api-types.js").VsActionReply} VsActionReply */

/** @type {Record<string, string>} */
const DOT = {
  ok: "green",
  sin_vscode: "muted",
  minimizada: "amber",
  oculta: "amber",
  otro_escritorio: "amber",
  fantasma: "red",
};
/** @type {VsState | null} */
let ultimo = null;
let ocupado = false;

/**
 * @param {string} url
 * @param {Record<string, unknown>} [body]
 * @returns {Promise<VsActionReply>}
 */
async function post(url, body = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
    body: JSON.stringify(body),
  });
  return res.json();
}

/** @param {VsWindowState} w */
function flags(w) {
  const f = [];
  if (!w.visible) f.push("oculta");
  if (w.minimizada) f.push("minimizada");
  if (w.fuera_pantalla) f.push("fuera de pantalla");
  if (w.cloaked) f.push("otro escritorio");
  return f.length ? f.join(" · ") : "visible";
}

/** @param {VsState | null} st @param {string} [nota] */
function render(st, nota = "") {
  const body = $("#vs-body");
  if (!st || st.reason === "solo_windows") {
    body.innerHTML = `<p class="muted">Solo funciona en Windows.</p>`;
    return;
  }
  if (st.reason === "script_error") {
    body.innerHTML = `<p>No se pudo leer el estado de VS Code.</p><pre>${esc(st.detail ?? "")}</pre>`;
    return;
  }
  const ses = st.sesiones ?? { vivas: 0, trabajando: [] };
  const ventanas = st.ventanas ?? [];
  const win = ventanas
    .map(
      (w) =>
        `<li class="${w.sana ? "" : "bad"}"><span>${esc(w.titulo)}</span><span class="muted">${flags(w)}</span></li>`,
    )
    .join("");
  const trabajando = ses.trabajando.length
    ? `<p class="vs-warn">${icon("alert", { size: 14 })} Trabajando ahora (reiniciar corta su turno): ${ses.trabajando.map((s) => `<b>${esc(s.title)}</b>`).join(", ")}</p>`
    : "";
  const sug =
    st.sugerencia === "reiniciar"
      ? "No hay ventana que rescatar: reinicia VS Code."
      : st.sugerencia === "mostrar"
        ? "Prueba primero «Traer al frente»: no corta nada."
        : "";
  body.innerHTML = `
    <p class="vs-diag"><span class="dot ${DOT[st.diagnostico ?? ""] ?? "muted"}"></span><b>${esc(st.texto ?? "")}</b></p>
    ${nota ? `<p>${esc(nota)}</p>` : ""}
    ${sug ? `<p class="muted">${sug}</p>` : ""}
    <p class="muted">${st.procesos ?? 0} procesos Code.exe · ${ventanas.length} ventanas · ${ses.vivas} sesiones de Claude abiertas en VS Code</p>
    ${win ? `<ul class="vs-wins">${win}</ul>` : ""}
    ${trabajando}`;
  // Con una ventana sana no se ofrece: activar un VS Code que ya esta al frente lo dejo «fantasma» (2026-11-29).
  const mostrar = $("#vs-mostrar", document);
  const reiniciar = $("#vs-reiniciar", document);
  /** @type {HTMLButtonElement} */ (mostrar).disabled = ocupado || !ventanas.length || st.diagnostico === "ok";
  /** @type {HTMLButtonElement} */ (reiniciar).disabled = ocupado || st.diagnostico === "sin_vscode";
  mostrar.classList.toggle("primary", st.sugerencia === "mostrar");
  reiniciar.classList.toggle("primary", st.sugerencia === "reiniciar");
}

/** @param {string} [nota] */
async function cargar(nota = "") {
  $("#vs-body").innerHTML = `<p class="muted">Revisando VS Code…</p>`;
  try {
    ultimo = await (await fetch("/api/vscode", { cache: "no-store" })).json();
  } catch (e) {
    ultimo = { reason: "script_error", detail: e instanceof Error ? e.message : String(e) };
  }
  render(ultimo, nota);
}

/**
 * @param {string} nombre
 * @param {() => Promise<VsActionReply>} run
 * @returns {Promise<VsActionReply | undefined>}
 */
async function accion(nombre, run) {
  if (ocupado) return undefined;
  ocupado = true;
  /** @type {HTMLButtonElement} */ ($("#vs-mostrar")).disabled = true;
  /** @type {HTMLButtonElement} */ ($("#vs-reiniciar")).disabled = true;
  $("#vs-body").insertAdjacentHTML("afterbegin", `<p class="muted">${nombre}…</p>`);
  /** @type {VsActionReply} */
  let r;
  try {
    r = await run();
  } catch (e) {
    r = { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  ocupado = false;
  return r;
}

async function mostrar() {
  const r = await accion("Trayendo VS Code al frente", () => post("/api/vscode/mostrar"));
  if (!r) return;
  const hechos = (r.hechos ?? []).join(", ");
  const nota =
    r.reason === "ya_visible"
      ? "VS Code ya está visible: no se tocó."
      : r.ok
        ? `Listo${hechos ? ` (${hechos})` : ""}.`
        : r.reason === "otro_escritorio"
          ? "La ventana está en otro escritorio virtual: búscala con Win+Tab."
          : r.reason === "sin_ventanas"
            ? "No hay ventanas que mostrar: hay que reiniciar."
            : r.reason === "keyboard_disabled"
              ? "El teclado está desactivado en este perfil: el panel no toca las ventanas."
              : `No se pudo (${r.reason}).`;
  toast(nota, r.ok ? "check" : "alert");
  await cargar(nota);
}

async function reiniciar() {
  const st = ultimo ?? {};
  const ses = st.sesiones ?? { vivas: 0, trabajando: [] };
  const force = st.diagnostico === "ok";
  const lineas = [
    force
      ? "VS Code se ve bien (hay una ventana visible). ¿Reiniciarlo igual?"
      : "Se cerrarán todos los procesos de VS Code y se abrirá de nuevo.",
    `Las ${ses.vivas} conversaciones de Claude abiertas se retoman desde su historial.`,
  ];
  if (ses.trabajando.length)
    lineas.push(`Se cortará el turno en curso de: ${ses.trabajando.map((s) => s.title).join(", ")}.`);
  if (!confirm(lineas.join("\n\n"))) return;
  const r = await accion("Reiniciando VS Code (hasta 30 s)", () =>
    post("/api/vscode/reiniciar", { confirmar: true, force }),
  );
  if (!r) return;
  const nota = r.ok
    ? `VS Code reiniciado (${r.cerrados ?? 0} procesos cerrados).`
    : r.reason === "sana"
      ? "VS Code tiene una ventana visible: no se reinició."
      : r.reason === "no_cerro"
        ? `Quedaron ${r.quedan} procesos: ciérralos desde el Administrador de tareas.`
        : r.reason === "sin_ventana_tras_abrir"
          ? "Se cerró, pero la ventana nueva no apareció en 20 s. Ábrelo a mano."
          : r.reason === "keyboard_disabled"
            ? "El teclado está desactivado en este perfil: el panel no toca las ventanas."
            : `No se pudo (${r.reason}).`;
  toast(nota, r.ok ? "check" : "alert");
  await cargar(nota);
}

export function initVscode() {
  $("#btn-vscode").addEventListener("click", () => {
    /** @type {HTMLDialogElement} */ ($("#dlg-vscode")).showModal();
    cargar();
  });
  $("#vs-refrescar").addEventListener("click", () => cargar());
  $("#vs-mostrar").addEventListener("click", mostrar);
  $("#vs-reiniciar").addEventListener("click", reiniciar);
}
