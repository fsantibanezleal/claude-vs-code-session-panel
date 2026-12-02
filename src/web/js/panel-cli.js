// Panel-owned sessions (claude -p without VS Code): actions, permissions, model and mode, "Nueva" and the live notice.
// The server decides the engine of each session (src/panel-cli/engine.mjs); the page only calls its routes.

import { CFG } from "./config.js";
import { icon } from "./icons.js";
import { openVs } from "./open.js";
import { TOKEN } from "./permissions.js";
import { PROFILES, profile, suggestProfile } from "./profiles.js";
import { $, CLI_ON, esc, isPanel, toast } from "./ui.js";

/** @typedef {import("./api-types.js").SessionRow} SessionRow */
/** @typedef {import("./api-types.js").PanelFailure} PanelFailure */
/** @typedef {import("./api-types.js").PanelReply} PanelReply */
/** @typedef {import("./api-types.js").MotorReply} MotorReply */
/** @typedef {import("./api-types.js").NewSessionReply} NewSessionReply */
/** @typedef {import("./api-types.js").ToVscodeReply} ToVscodeReply */
/** @typedef {import("./ui.js").Tgt} Tgt */
/** The "Nueva" form: its controls by name. @typedef {HTMLFormElement & { perfil: HTMLSelectElement, model: HTMLSelectElement, effort: HTMLSelectElement, prompt: HTMLTextAreaElement, cwd: HTMLInputElement, vcmd: HTMLInputElement }} NewForm */
/** What the page gives this module: the current session, a reload, opening a chat in the side panel and the rows. @typedef {{ current: () => SessionRow | undefined, load: () => Promise<void>, openChat: (id: string) => Promise<boolean>, rows: () => SessionRow[] }} PanelCliDeps */

/**
 * POST a JSON body to a panel route with the write token; a network failure or a reply that is not JSON answers
 * { ok: false, reason }.
 * @param {string} url
 * @param {Record<string, unknown>} [body]
 * @returns {Promise<PanelReply>}
 */
async function post(url, body = {}) {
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
}
/** The words for the reasons the panel routes answer (the server's `reason` is a code). @type {Record<string, string>} */
const REASONS = {
  no_text: "escribe algo",
  cwd: "la carpeta no existe",
  prompt: "falta el primer mensaje",
  no_pendiente: "ese permiso ya se resolvió",
  respuestas: "responde todas las preguntas",
  dormida: "el proceso está dormido",
  sigue_abierta: "sigue abierta en otro proceso (¿una terminal?)",
  "cerrar_pestana:title_mismatch": "VS Code mostró otra pestaña al cerrarla",
  "cerrar_pestana:not_open": "la pestaña ya no estaba abierta",
  no_es_del_panel: "esa sesión no corre con el CLI",
  cli_desactivado: "las sesiones con CLI están desactivadas",
  changed: "la sesión ya pasó a otro pedido: revísalo de nuevo",
  no_dialog: "no hay un pedido que responder",
  no_keys: "esa respuesta no existe en una sesión del CLI",
  sin_tarea: "esa sesión no tiene una tarea verificable",
};
/** @param {{ reason?: string, error?: string }} res */
const reasonText = (res) => REASONS[res.reason ?? ""] ?? res.error ?? res.reason ?? "error";

/** @type {PanelCliDeps} */
let deps = { current: () => undefined, load: async () => {}, openChat: async () => false, rows: () => [] };

/**
 * Sends a message to a panel-owned session (no VS Code).
 * @param {SessionRow} r
 * @param {string} text
 */
export async function sendToPanel(r, text) {
  const res = await post(`/api/sesiones/${r.session_id}/enviar`, { text });
  if (res.ok) {
    toast(r.panel?.vivo ? "Enviado" : "Enviado: retomando la sesión…", "check");
    setTimeout(deps.load, 600);
    return true;
  }
  toast(`No se pudo enviar: ${reasonText(res)}`, "alert");
  return false;
}

/**
 * The usual buttons (approve, reject, choose an option) over a panel-owned session.
 * @param {SessionRow} r
 * @param {{ keys?: string[], options?: string[] }} body
 */
export async function answerPanel(r, body) {
  const res = await post(`/api/sesiones/${r.session_id}/responder`, body);
  toast(res.ok ? "Respondido" : `No se pudo: ${reasonText(res)}`, res.ok ? "check" : "alert");
  setTimeout(deps.load, 500);
}

/**
 * The actions of the header: al-panel, a-vscode, interrumpir. True when it handled the action.
 * @param {string | undefined} name
 * @param {SessionRow} r
 */
export async function panelAction(name, r) {
  if (name === "al-panel") {
    const inVs = !!r.pid && r.entrypoint === "claude-vscode";
    if (
      inVs &&
      !confirm(
        `Se cerrará la pestaña de «${r.title}» en VS Code y la seguirá el CLI de Claude (claude -p), desde aquí.\n\nLa conversación completa se conserva. ¿Seguir?`,
      )
    )
      return true;
    toast(inVs ? "Cerrando la pestaña en VS Code…" : "Pasando a CLI…", "sparkles");
    const res = await post(`/api/sesiones/${r.session_id}/al-panel`);
    toast(
      res.ok
        ? "Ahora corre con el CLI de Claude: escribe abajo para seguir"
        : `No se pudo pasar a CLI: ${reasonText(res)}`,
      res.ok ? "check" : "alert",
    );
    await deps.load();
    return true;
  }
  if (name === "a-vscode") {
    if (r.state === "trabajando" && !confirm("Está trabajando: abrirla en VS Code corta el turno en curso. ¿Seguir?"))
      return true;
    const res = /** @type {ToVscodeReply | PanelFailure} */ (await post(`/api/sesiones/${r.session_id}/a-vscode`));
    if (!res.ok) {
      toast(`No se pudo: ${reasonText(res)}`, "alert");
      return true;
    }
    openVs(res.open_url);
    toast("Pasando a VS Code con toda la conversación", "external");
    setTimeout(deps.load, 1500);
    return true;
  }
  if (name === "interrumpir") {
    const res = await post(`/api/sesiones/${r.session_id}/interrumpir`);
    toast(res.ok ? "Interrumpido" : `No se pudo: ${reasonText(res)}`, res.ok ? "pause" : "alert");
    setTimeout(deps.load, 800);
    return true;
  }
  return false;
}

// ---------- Live notice: the process tells and the panel reloads at once ----------
/** @type {EventSource | null} */
let es = null;
/** @type {string | null} */
let esFor = null;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let pend;
/**
 * Follows the process of the session shown (one stream at a time); stops when it is not a panel-owned session.
 * @param {SessionRow | undefined} r
 */
export function followLive(r) {
  const want = CLI_ON && r && isPanel(r) ? r.session_id : null;
  if (want === esFor) return;
  es?.close();
  es = null;
  esFor = want;
  if (!want) return;
  es = new EventSource(`/api/sesiones/${want}/vivo`);
  es.onmessage = () => {
    clearTimeout(pend);
    pend = setTimeout(deps.load, 250);
  };
  es.onerror = () => {
    es?.close();
    es = null;
    esFor = null; // it reopens on the next render
  };
}

// ---------- "Nueva" ----------
function newDialog() {
  let d = /** @type {HTMLDialogElement | null} */ (document.getElementById("dlg-nueva"));
  if (!d) {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<dialog id="dlg-nueva" class="nueva">
      <div class="dh"><h2>${icon("terminal")}Nueva sesión con el CLI de Claude</h2><span class="spacer"></span><button class="btn ghost icon" data-dclose aria-label="Cerrar">${icon("x")}</button></div>
      <form class="nueva-form" id="nueva-form" autocomplete="off">
        <label>Carpeta <input class="input" name="cwd" list="nueva-dirs" required placeholder="Ruta del repo o carpeta de trabajo"></label>
        <datalist id="nueva-dirs"></datalist>
        <label>Primer mensaje <textarea class="input" name="prompt" rows="5" required placeholder="Proyecto X, hilo Y (nuevo). …  — si nombras proyecto e hilo, el escribano la sigue igual que en VS Code"></textarea></label>
        <label>Tipo de tarea <select class="input" name="perfil">${PROFILES.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label>
        <p class="muted small" data-perfil-info></p>
        <div class="nueva-row tres">
          <label>Modelo <select class="input" name="model"><option value="sonnet">sonnet</option><option value="opusplan">opusplan (Opus planifica, Sonnet ejecuta)</option><option value="opus">opus</option><option value="haiku">haiku</option><option value="fable">fable</option></select></label>
          <label>Esfuerzo <select class="input" name="effort"><option>low</option><option>medium</option><option>high</option><option>xhigh</option></select></label>
          <label>Modo <select class="input" name="modo"><option value="default">Pedir permisos</option><option value="acceptEdits">Aceptar ediciones</option><option value="plan">Plan</option></select></label>
        </div>
        <details class="nueva-verif"><summary>Tarea verificable: escalar solo si falla (opcional)</summary>
          <label>Comando de verificación <input class="input mono" name="vcmd" placeholder="p. ej. npm test · python -m pytest -q · databricks bundle validate -t dev"></label>
          <div class="nueva-row"><label>Intentos máximos <select class="input" name="vmax"><option>2</option><option>3</option><option selected>4</option><option>6</option></select></label><span></span></div>
          <p class="muted small">Al terminar cada turno, el panel corre el comando en la carpeta de la sesión. Si falla, le pasa la salida a Claude y sube un peldaño: primero el esfuerzo (sin perder la caché) y al final el modelo (Sonnet → Opus, con caché nueva). Corre en la consola del sistema, como si lo escribieras tú.</p>
        </details>
        <p class="muted small">Corre con el CLI de Claude (claude -p) en segundo plano, no en VS Code: la ves y la respondes aquí. Se puede pasar a VS Code cuando quieras.</p>
        <div class="nueva-acc"><span class="spacer"></span><button class="btn" type="button" data-dclose>Cancelar</button><button class="btn primary" type="submit">${icon("send")}Lanzar</button></div>
      </form></dialog>`,
    );
    const dlg = /** @type {HTMLDialogElement} */ ($("#dlg-nueva"));
    d = dlg;
    for (const b of dlg.querySelectorAll("[data-dclose]")) b.addEventListener("click", () => dlg.close());
    const form = /** @type {NewForm} */ ($("#nueva-form"));
    form.perfil.addEventListener("change", () => {
      form.dataset.manual = "1";
      applyProfile(form, form.perfil.value, "elegido por ti");
    });
    form.model.addEventListener("change", () => {
      form.dataset.manual = "1";
    });
    form.effort.addEventListener("change", () => {
      form.dataset.manual = "1";
    });
    form.prompt.addEventListener("input", () => suggest(form));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const btn = /** @type {HTMLButtonElement} */ (form.querySelector("[type=submit]"));
      btn.disabled = true;
      const vcmd = String(f.get("vcmd") ?? "").trim();
      const res = /** @type {NewSessionReply | PanelFailure} */ (
        await post("/api/sesiones/nueva", {
          cwd: f.get("cwd"),
          prompt: f.get("prompt"),
          model: f.get("model"),
          modo: f.get("modo"),
          effort: f.get("effort"),
          verificacion: vcmd ? { cmd: vcmd, max_intentos: Number(f.get("vmax")) } : undefined,
        })
      );
      btn.disabled = false;
      if (!res.ok) {
        toast(`No se pudo lanzar: ${reasonText(res)}`, "alert");
        return;
      }
      form.prompt.value = "";
      form.vcmd.value = "";
      delete form.dataset.manual;
      try {
        localStorage.setItem("panel-cli:cwd", String(f.get("cwd")));
      } catch {
        /* no storage */
      }
      dlg.close();
      toast(vcmd ? "Sesión CLI lanzada · se verificará al terminar cada turno" : "Sesión CLI lanzada", "terminal");
      await deps.load();
      for (let i = 0; i < 10 && !(await deps.openChat(res.session_id)); i++)
        await new Promise((ok) => setTimeout(ok, 800));
    });
  }
  const form = /** @type {NewForm} */ ($("#nueva-form"));
  // Known folders: those of the recent sessions and the configured roots.
  const dirs = [...new Set([...deps.rows().map((r) => r.cwd), ...CFG.roots].filter((x) => !!x))].sort();
  $("#nueva-dirs").innerHTML = dirs.map((x) => `<option value="${esc(x)}">`).join("");
  if (!form.prompt.value) {
    delete form.dataset.manual;
    applyProfile(form, "general", "");
  }
  if (!form.cwd.value) {
    try {
      form.cwd.value = localStorage.getItem("panel-cli:cwd") ?? "";
    } catch {
      /* no storage */
    }
  }
  d.showModal();
  form.cwd.focus();
}

/**
 * Sets the model and the effort of the profile and says why.
 * @param {NewForm} form
 * @param {string} id
 * @param {string} reason
 */
function applyProfile(form, id, reason) {
  const p = profile(id);
  form.perfil.value = p.id;
  form.model.value = p.model;
  form.effort.value = p.effort;
  const info = form.querySelector("[data-perfil-info]");
  if (info) info.textContent = `${reason ? `Sugerido (${reason}). ` : ""}${p.why}`;
}
/**
 * Suggests the profile for the message, unless the person already chose by hand.
 * @param {NewForm} form
 */
function suggest(form) {
  if (form.dataset.manual) return;
  const s = suggestProfile(form.prompt.value);
  applyProfile(form, s.id, s.reason);
}

/**
 * Opens "Nueva" with the message and the folder already set (from Projects). `profileId`: the project's default task
 * profile (proyecto.json), which wins over the suggestion by words.
 * @param {{ prompt?: string, cwd?: string, profileId?: string | null }} [opts]
 */
export function newWithText({ prompt = "", cwd = "", profileId = null } = {}) {
  newDialog();
  const f = /** @type {NewForm} */ ($("#nueva-form"));
  if (prompt) {
    f.prompt.value = prompt;
    delete f.dataset.manual;
    suggest(f);
  }
  // The project's default profile wins over the suggestion by words (the person can change it).
  if (profileId) {
    f.dataset.manual = "1";
    applyProfile(f, profileId, "perfil del proyecto");
  }
  // Chats of Projects: by default the folder that holds the projects one (where VS Code opens those chats).
  const base = cwd || String(CFG.flujos_dir ?? "").replace(/[\\/][^\\/]+[\\/]?$/, "");
  if (base) f.cwd.value = base;
  (f.cwd.value ? f.prompt : f.cwd).focus();
}

/**
 * Wires the panel-owned session controls; nothing is wired (and the "Nueva CLI" button stays hidden) with the feature off.
 * @param {Partial<PanelCliDeps> & { current: () => SessionRow | undefined }} d
 */
export function initPanelCli(d) {
  deps = { ...deps, ...d };
  if (!CLI_ON) return;
  const b = $("#btn-nueva");
  if (b) {
    b.hidden = false;
    b.addEventListener("click", newDialog);
  }
  document.addEventListener("click", async (e) => {
    const pp = /** @type {HTMLButtonElement | null} */ (/** @type {Tgt} */ (e.target).closest("[data-panelperm]"));
    if (pp) {
      const r = deps.current();
      if (!r) return;
      const box = pp.closest(".permreq");
      const reason = /** @type {HTMLInputElement | null | undefined} */ (
        box?.querySelector("[data-motivo]")
      )?.value.trim();
      pp.disabled = true;
      // The id of the request the person reviewed: the server refuses it when the session moved on to another one.
      const res = await post(`/api/sesiones/${r.session_id}/permiso`, {
        request_id: pp.dataset.req,
        decision: pp.dataset.panelperm,
        recordar: pp.dataset.recordar === "1",
        mensaje: reason || undefined,
      });
      toast(
        res.ok
          ? pp.dataset.panelperm === "allow"
            ? pp.dataset.recordar
              ? "Aprobado; no volverá a preguntar en esta sesión"
              : "Aprobado"
            : "Rechazado"
          : `No se pudo: ${reasonText(res)}`,
        res.ok ? "check" : "alert",
      );
      if (!res.ok) pp.disabled = false; // the row may not change: let the person try again
      setTimeout(deps.load, 400);
    }
  });
  document.addEventListener("submit", async (e) => {
    const f = /** @type {HTMLFormElement | null} */ (/** @type {Tgt} */ (e.target).closest("[data-panelanswer]"));
    if (!f) return;
    e.preventDefault();
    const r = deps.current();
    if (!r) return;
    /** @type {Record<string, string | string[]>} */
    const answers = {};
    const fieldsets = f.querySelectorAll("fieldset");
    fieldsets.forEach((fs, i) => {
      const checked = [...fs.querySelectorAll(`input[name="q${i}"]:checked`)].map(
        (x) => /** @type {HTMLInputElement} */ (x).value,
      );
      const other = /** @type {HTMLInputElement | null} */ (fs.querySelector(`[data-otro="${i}"]`))?.value.trim();
      if (other) checked.push(other);
      const first = checked[0];
      if (first !== undefined) answers[i] = checked.length > 1 ? checked : first;
    });
    if (Object.keys(answers).length < fieldsets.length) {
      toast("Responde todas las preguntas", "alert");
      return;
    }
    const res = await post(`/api/sesiones/${r.session_id}/permiso`, {
      request_id: f.dataset.req,
      decision: "allow",
      respuestas: answers,
    });
    toast(res.ok ? "Respondido" : `No se pudo: ${reasonText(res)}`, res.ok ? "check" : "alert");
    setTimeout(deps.load, 400);
  });
  document.addEventListener("click", async (e) => {
    const t = /** @type {Tgt} */ (e.target).closest("[data-tarea]");
    if (!t) return;
    const r = deps.current();
    if (!r) return;
    const res = await post(`/api/sesiones/${r.session_id}/tarea`, { accion: t.dataset.tarea });
    toast(
      res.ok
        ? t.dataset.tarea === "reanudar"
          ? "Se verificará al terminar el próximo turno"
          : "Verificación detenida"
        : `No se pudo: ${reasonText(res)}`,
      res.ok ? "check" : "alert",
    );
    setTimeout(deps.load, 300);
  });
  document.addEventListener("change", async (e) => {
    const s = /** @type {HTMLSelectElement | null} */ (/** @type {Tgt} */ (e.target).closest("[data-motor]"));
    if (!s) return;
    const r = deps.current();
    if (!r || !s.value) return;
    const field = s.dataset.motor ?? "";
    const res = /** @type {MotorReply} */ (await post(`/api/sesiones/${r.session_id}/motor`, { [field]: s.value }));
    const failed = "ok" in res && res.ok === false;
    const what =
      /** @type {Record<string, string>} */ ({ model: "Modelo", modo: "Modo", effort: "Esfuerzo" })[field] ?? field;
    const note =
      field === "model"
        ? " (la caché se reescribe en el próximo mensaje)"
        : field === "effort"
          ? " (se aplica al terminar el turno; la caché se conserva)"
          : "";
    toast(failed ? `No se pudo: ${reasonText(res)}` : `${what}: ${s.value}${note}`, failed ? "alert" : "check");
    setTimeout(deps.load, 400);
  });
}
