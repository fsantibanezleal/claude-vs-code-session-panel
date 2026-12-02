// "Jefe" in the desktop panel (upstream feat/jefe 0831575, 474a8da, 168db17, 0e4d190): you write what you want, the server
// picks project and thread (/api/jefe) and a panel session is launched and opens by itself. When in doubt it shows the
// options in the same dialog. Jarvis mode: the message goes to a panel session that stays alive and runs the panel
// (/api/jarvis). Each mode is its own server setting (jefe.enabled, jarvis.enabled): with both off the button stays hidden.
import { CFG } from "./config.js";
import { icon } from "./icons.js";
import { describe, engineFor, jefeReason, launchOption, launchTasks } from "./jefe.js";
import { newWithText } from "./panel-cli.js";
import { TOKEN } from "./permissions.js";
import { $, CLI_ON, esc, toast } from "./ui.js";
import {
  handsFree,
  listenOnce,
  readAloud,
  setHandsFree,
  setReadAloud,
  setSpeed,
  speed,
  VOICE_OK,
  VOICE_PRIVACY,
} from "./voice-pc.js";

/** @typedef {import("./jefe.js").JefeOption} JefeOption */
/** @typedef {import("./jefe.js").JefeTask} JefeTask */
/** @typedef {import("./jefe.js").JefeReply} JefeReply */
/** @typedef {JefeReply & { decision?: JefeOption, alternativas?: JefeOption[], tareas?: JefeTask[], auto?: boolean, fuente?: string, nueva?: boolean }} JefeAnswer */
/** @typedef {HTMLFormElement & { texto: HTMLTextAreaElement }} JefeForm The form of the dialog: the message box by name. */

/**
 * @param {string} url
 * @param {Record<string, unknown>} [body]
 * @returns {Promise<JefeAnswer>}
 */
const post = async (url, body = {}) => {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
      body: JSON.stringify(body),
    });
    return await r.json().catch(() => ({ ok: false, reason: `http_${r.status}` }));
  } catch {
    return { ok: false, reason: "red" };
  }
};

/** @type {{ load: () => Promise<void>, openChat: (id: string) => Promise<boolean> }} */
let deps = { load: async () => {}, openChat: async () => false };
/** @type {{ texto: string, ops: JefeOption[], tareas: JefeTask[] } | null} */
let last = null;
const MODES = {
  derivar: {
    ph: "Escribe lo que quieres hacer. El panel busca el proyecto, el hilo o el chat abierto, lanza y te lleva. (Ctrl+Enter)",
    help: "Corre con el CLI de Claude (sesión del panel). Si no está seguro del destino, te muestra las opciones.",
  },
  jarvis: {
    ph: "Pregúntale a Jarvis o pídele algo del panel: «¿qué me espera?», «aprueba el permiso de alertas», «archiva los chats de ayer»… (Ctrl+Enter)",
    help: "Jarvis es una sesión del panel (Sonnet) que sigue viva y usa la CLI del panel. Confirma antes de actuar.",
  },
};
/** The modes the server has switched on. @returns {("derivar" | "jarvis")[]} */
const available = () =>
  [...(CFG.jefe ? ["derivar"] : []), ...(CFG.jarvis ? ["jarvis"] : [])].map((m) =>
    m === "jarvis" ? "jarvis" : "derivar",
  );
/** @returns {"derivar" | "jarvis"} */
const mode = () => {
  const on = available();
  let saved = "";
  try {
    saved = localStorage.getItem("jefe:modo") ?? "";
  } catch {
    /* no storage */
  }
  if (saved === "jarvis" && on.includes("jarvis")) return "jarvis";
  return on.includes("derivar") ? "derivar" : "jarvis";
};
const form = () => /** @type {JefeForm} */ ($("#jefe-form"));
function paintMode() {
  const m = mode();
  const f = form();
  const on = available();
  for (const b of document.querySelectorAll("#dlg-jefe [data-modo]")) {
    const el = /** @type {HTMLElement} */ (b);
    el.classList.toggle("on", el.dataset.modo === m);
    el.hidden = !on.includes(el.dataset.modo === "jarvis" ? "jarvis" : "derivar");
  }
  /** @type {HTMLElement} */ ($("#dlg-jefe .seg")).hidden = on.length < 2;
  f.texto.placeholder = MODES[m].ph;
  $("#jefe-ayuda").textContent = MODES[m].help;
  /** @type {HTMLElement} */ ($("#jarvis-nuevo")).hidden = m !== "jarvis";
  const v = $("#jarvis-voice");
  v.hidden = m !== "jarvis" || !VOICE_OK;
  /** @type {HTMLInputElement} */ (v.querySelector("[name=leer]")).checked = readAloud();
  /** @type {HTMLInputElement} */ (v.querySelector("[name=manos]")).checked = handsFree();
  /** @type {HTMLInputElement} */ (v.querySelector("[name=vel]")).value = String(speed());
  /** @type {HTMLElement} */ (v.querySelector("[name=velv]")).textContent = `${speed().toFixed(1)}×`;
  /** @type {HTMLElement} */ ($("#jefe-ops")).hidden = true;
}

function dialog() {
  let d = /** @type {HTMLDialogElement | null} */ ($("#dlg-jefe"));
  if (!d) {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<dialog id="dlg-jefe" class="nueva jefe">
      <div class="dh"><h2>${icon("sparkles")}Jefe</h2><nav class="seg"><button type="button" data-modo="derivar">Derivar</button><button type="button" data-modo="jarvis">Jarvis</button></nav>
        <span class="spacer"></span><button type="button" class="btn ghost icon" data-dclose aria-label="Cerrar">${icon("x")}</button></div>
      <form class="nueva-form" id="jefe-form" autocomplete="off">
        <textarea class="input" name="texto" rows="4" required></textarea>
        <div id="jefe-ops" hidden></div>
        <p class="muted small" id="jefe-ayuda"></p>
        <div class="jarvis-voice" id="jarvis-voice" hidden>
          <button class="btn" type="button" data-hablar title="Alt+J, desde cualquier parte del panel">${icon("mic")}Hablarle</button>
          <label><input type="checkbox" name="leer"> Leer sus respuestas en voz alta</label>
          <label title="Es un segundo interruptor: deja el micrófono abierto y atiende lo que empieza con «Jarvis…»"><input type="checkbox" name="manos"> Manos libres («Jarvis, …»)</label>
          <label title="Qué tan rápido habla Jarvis">Velocidad <input type="range" name="vel" min="0.8" max="2" step="0.1"> <output name="velv"></output></label>
          <p class="muted small voice-privacy">${esc(VOICE_PRIVACY)}</p>
        </div>
        <div class="nueva-acc"><button type="button" class="btn ghost" id="jarvis-nuevo" hidden title="Archiva la conversación actual con Jarvis; el próximo mensaje empieza de cero">Conversación nueva</button><span class="spacer"></span><button type="button" class="btn" data-dclose>Cancelar</button><button type="submit" class="btn primary">${icon("send")}Ir</button></div>
      </form></dialog>`,
    );
    d = /** @type {HTMLDialogElement} */ ($("#dlg-jefe"));
    const dlg = d;
    for (const b of dlg.querySelectorAll("[data-dclose]")) b.addEventListener("click", () => dlg.close());
    const f = form();
    f.texto.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        f.requestSubmit();
      }
    });
    f.texto.addEventListener("input", () => {
      /** @type {HTMLElement} */ ($("#jefe-ops")).hidden = true;
    });
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      if (mode() === "jarvis") talkToJarvis(f);
      else ask(f);
    });
    for (const b of dlg.querySelectorAll("[data-modo]"))
      b.addEventListener("click", () => {
        try {
          localStorage.setItem("jefe:modo", /** @type {HTMLElement} */ (b).dataset.modo ?? "");
        } catch {
          /* no storage */
        }
        paintMode();
        f.texto.focus();
      });
    const v = $("#jarvis-voice");
    /** @param {string} name @returns {HTMLInputElement} */
    const input = (name) => /** @type {HTMLInputElement} */ (v.querySelector(`[name=${name}]`));
    /** @type {HTMLElement} */ (v.querySelector("[data-hablar]")).addEventListener("click", () => {
      dlg.close();
      listenOnce();
    });
    input("leer").addEventListener("change", (e) => setReadAloud(/** @type {HTMLInputElement} */ (e.target).checked));
    input("manos").addEventListener("change", (e) => setHandsFree(/** @type {HTMLInputElement} */ (e.target).checked));
    input("vel").addEventListener("input", (e) => {
      const n = Number(/** @type {HTMLInputElement} */ (e.target).value);
      setSpeed(n);
      /** @type {HTMLElement} */ (v.querySelector("[name=velv]")).textContent = `${n.toFixed(1)}×`;
    });
    $("#jarvis-nuevo").addEventListener("click", async () => {
      if (!confirm("¿Empezar una conversación nueva con Jarvis? La anterior queda archivada.")) return;
      const r = await post("/api/jarvis/nuevo");
      toast(
        r.ok ? "Listo: el próximo mensaje empieza de cero" : `No se pudo: ${jefeReason(r)}`,
        r.ok ? "check" : "alert",
      );
    });
    $("#jefe-ops").addEventListener("click", (e) => {
      const t = /** @type {HTMLElement} */ (e.target);
      if (t.closest("[data-todas]")) {
        launchAll();
        return;
      }
      const first = last?.ops[0];
      if (t.closest("[data-una]") && last && first) {
        options({ fuente: "modelo", decision: first });
        return;
      }
      const b = t.closest("[data-op]");
      if (b) {
        launch(Number(/** @type {HTMLElement} */ (b).dataset.op));
        return;
      }
      if (t.closest("[data-mano]") && last) {
        dlg.close();
        newWithText({ prompt: last.texto, cwd: last.ops[0]?.cwd ?? "" });
      }
    });
  }
  return d;
}

/** @param {JefeForm} f */
async function talkToJarvis(f) {
  const text = f.texto.value.trim();
  const btn = /** @type {HTMLButtonElement} */ (f.querySelector("[type=submit]"));
  if (text.length < 2) return;
  btn.disabled = true;
  const r = await post("/api/jarvis", { texto: text });
  btn.disabled = false;
  if (!r.ok || !r.session_id) {
    toast(`No se pudo: ${jefeReason(r)}`, "alert");
    return;
  }
  f.texto.value = "";
  dialog().close();
  toast(r.nueva ? "Jarvis empezó una conversación" : "Enviado a Jarvis", "check");
  await deps.load();
  for (let k = 0; k < 10 && !(await deps.openChat(r.session_id)); k++) await new Promise((y) => setTimeout(y, 800));
}

/** @param {JefeForm} f */
async function ask(f) {
  const text = f.texto.value.trim();
  const btn = /** @type {HTMLButtonElement} */ (f.querySelector("[type=submit]"));
  if (text.length < 3) return;
  btn.disabled = true;
  btn.innerHTML = `${icon("search")}Buscando el proyecto…`;
  const r = await post("/api/jefe", { texto: text });
  btn.disabled = false;
  btn.innerHTML = `${icon("send")}Ir`;
  if (!r.ok || !r.decision) {
    toast(`No se pudo: ${jefeReason(r)}`, "alert");
    return;
  }
  last = { texto: text, ops: [r.decision, ...(r.alternativas ?? [])], tareas: r.tareas ?? [] };
  if (!last.ops.some((o) => o.accion === "suelto"))
    last.ops.push({ accion: "suelto", motivo: "", cwd: r.decision.cwd, info: null });
  if (r.auto) {
    await launch(0);
    return;
  }
  if (last.tareas.length) {
    tasks();
    return;
  }
  options({ fuente: r.fuente, decision: r.decision });
}

function tasks() {
  if (!last) return;
  const box = $("#jefe-ops");
  box.innerHTML = `<p class="small"><b>${last.tareas.length} tareas.</b> Cada una va a su lugar:</p>
    <div class="jefe-lista">${last.tareas
      .map((t) => {
        const d = describe(t.decision);
        return `<div class="jefe-op jefe-tarea"><b>${esc(d.titulo)}</b><span class="muted small">${esc(d.detalle)} · «${esc(t.texto.slice(0, 160))}»</span></div>`;
      })
      .join("")}
      <div class="nueva-acc"><button type="button" class="btn ghost" data-una>Tratarlo como una sola</button><span class="spacer"></span>
        <button type="button" class="btn primary" data-todas>${icon("send")}Lanzar las ${last.tareas.length}</button></div></div>`;
  box.hidden = false;
}

async function launchAll() {
  if (!last) return;
  toast(`Lanzando ${last.tareas.length} tareas…`, "terminal");
  const res = await launchTasks(post, last.tareas);
  const ok = res.filter((x) => x.r.ok);
  const bad = res.filter((x) => !x.r.ok);
  toast(
    bad.length
      ? `${ok.length} lanzadas · ${bad.length} fallaron: ${bad.map((x) => jefeReason(x.r)).join(", ")}`
      : `${ok.length} tareas lanzadas`,
    bad.length ? "alert" : "check",
  );
  const first = ok[0]?.r.session_id;
  if (!first) return;
  dialog().close();
  form().texto.value = "";
  /** @type {HTMLElement} */ ($("#jefe-ops")).hidden = true;
  await deps.load();
  for (let k = 0; k < 10 && !(await deps.openChat(first)); k++) await new Promise((y) => setTimeout(y, 800));
}

/** @param {{ fuente?: string, decision: JefeOption }} r */
function options(r) {
  if (!last) return;
  const text = last.texto;
  const box = $("#jefe-ops");
  box.innerHTML = `<p class="small"><b>¿A dónde lo llevo?</b> ${r.fuente === "modelo" ? `No estoy seguro (confianza ${Math.round((r.decision.confianza ?? 0) * 100)} %).` : "El modelo no respondió; estas opciones salen de las palabras del mensaje."}</p>
    <div class="jefe-lista">${last.ops
      .map((o, i) => {
        const d = describe(o);
        const m = engineFor(text, o);
        return `<button type="button" class="btn jefe-op" data-op="${i}"><b>${esc(d.titulo)}</b><span class="muted small">${esc(d.detalle)}${o.motivo ? ` · ${esc(o.motivo)}` : ""} · ${esc(m.model)} ${esc(m.effort)}</span></button>`;
      })
      .join("")}
      <button type="button" class="btn ghost jefe-op" data-mano><b>Armarla a mano</b><span class="muted small">Abre «Nueva CLI» con tu mensaje</span></button></div>`;
  box.hidden = false;
}

/** @param {number} i */
async function launch(i) {
  const o = last?.ops[i];
  if (!last || !o) return;
  const d = dialog();
  toast(
    o.accion === "enviar_chat" ? `Escribiendo en ${describe(o).titulo}…` : `→ ${describe(o).titulo} · lanzando…`,
    "terminal",
  );
  const r = await launchOption(post, last.texto, o);
  if (!r.ok || !r.session_id) {
    toast(`No se pudo lanzar: ${jefeReason(r)}`, "alert");
    return;
  }
  d.close();
  form().texto.value = "";
  /** @type {HTMLElement} */ ($("#jefe-ops")).hidden = true;
  toast(r.enviado ? `Enviado a ${describe(r.opcion ?? o).titulo}` : `→ ${describe(r.opcion ?? o).titulo}`, "check");
  await deps.load();
  const sid = r.session_id;
  for (let k = 0; k < 10 && !(await deps.openChat(sid)); k++) await new Promise((ok) => setTimeout(ok, 800));
}

export function openJefe() {
  const d = dialog();
  paintMode();
  d.showModal();
  form().texto.focus();
}

/** @param {Partial<typeof deps>} d */
export function initJefe(d) {
  deps = { ...deps, ...d };
  if (!CLI_ON || !available().length) return;
  const b = $("#btn-jefe");
  if (b) {
    b.hidden = false;
    b.addEventListener("click", openJefe);
  }
  // The links Jarvis leaves: [Abrir chat](/?chat=<id>) opens that conversation without reloading.
  document.addEventListener("click", (e) => {
    const a = /** @type {HTMLElement} */ (e.target).closest('a[href^="/?chat="]');
    if (!a) return;
    const id = new URLSearchParams((a.getAttribute("href") ?? "").slice(1)).get("chat");
    if (!/^[0-9a-f-]{36}$/i.test(id ?? "")) return;
    e.preventDefault();
    deps.openChat(String(id));
  });
}
