// Bandeja — a qué proyecto/hilo pertenece cada sesión. Muestra la asignación (o sugerencias), permite asignar con un
// clic y ofrece «Guardar y cerrar» (= «Terminar» de la cabecera): cierra la pestaña y guarda en segundo plano
// (projects/finish.mjs).
// La asignación vive en <proyecto>/proyecto.json (historial git, actor panel).

import { CFG } from "./config.js";
import { icon } from "./icons.js";
import { openVs } from "./open.js";
import { newWithText } from "./panel-cli.js";
import { TOKEN } from "./permissions.js";
import { esc, isPanel, toast } from "./ui.js";

/** @typedef {import("./api-types.js").SessionRow} SessionRow */
/** @typedef {import("./project-types.js").FinishJob} FinishJob */
/** @typedef {import("./project-types.js").AsignacionesPayload} AsignacionesPayload */
/** @typedef {import("./project-types.js").FinishReply} FinishReply */
/** @typedef {import("./ui.js").Tgt} Tgt */
/** @typedef {HTMLFormElement & { elements: HTMLFormControlsCollection & { project: HTMLSelectElement, hilo: HTMLSelectElement, nuevo: HTMLInputElement, reciente: HTMLInputElement } }} AsignarForm */

/** @type {AsignacionesPayload | null} */
let DATA = null;
let loading = false,
  lastAt = 0;
/**
 * POST a JSON body to a Projects route and read its reply (a network failure answers { ok: false, reason }).
 * @template {keyof import("./project-types.js").PostReplies} U
 * @param {U} url
 * @param {Record<string, unknown>} body
 * @returns {Promise<import("./project-types.js").PostReplies[U]>}
 */
const post = (url, body) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
    body: JSON.stringify(body),
  })
    .then((x) => x.json())
    .catch((e) => ({ ok: false, reason: String(e) }));

/** @param {boolean} [force] */
async function refresh(force = false) {
  if (loading || (!force && Date.now() - lastAt < 15000)) return;
  loading = true;
  try {
    DATA = await (await fetch("/api/flujos/sesiones", { cache: "no-store" })).json();
    lastAt = Date.now();
    repaint();
  } catch {
  } finally {
    loading = false;
  }
}
setInterval(() => refresh(), 15000);
refresh(true);

/** @type {Record<string, string>} */
const VIA = {
  asignada: "asignada en el panel",
  origen: "la tabla de hilos de la ficha la cita como sesión origen",
  nombre: "su primer mensaje nombra el proyecto",
  us: "cita una US vinculada",
};

/** @param {SessionRow} r */
function inner(r) {
  const a = DATA?.asignaciones?.[r.session_id];
  if (!a) return `<span class="muted small">${icon("layers", { size: 13 })}Proyecto…</span>`;
  if (a.project !== null) {
    const live = !!r.pid && r.entrypoint === "claude-vscode";
    const puedeGuardar = CFG.escriba;
    return `${icon("layers", { size: 13 })}<span class="sp-lbl">Proyecto</span><b>${esc(a.title ?? a.project)}</b>
      ${a.hilo ? `<span class="sp-hilo">${icon("branch", { size: 12 })}${esc(a.hilo)}</span>` : `<span class="muted small">sin hilo (al terminar, va directo a la ficha)</span>`}
      <span class="muted small" title="${esc(VIA[a.via] ?? "")}">· ${esc(a.via === "asignada" ? "asignada" : a.via === "origen" ? "sesión origen" : a.via === "us" ? "por US" : "por nombre")}</span>
      <span class="spacer"></span>
      <button class="btn ghost small" data-spassign>${icon("pencil", { size: 12 })}Cambiar</button>
      ${a.via === "asignada" ? `<button class="btn ghost small" data-spunassign title="Quitar la asignación">${icon("x", { size: 12 })}</button>` : ""}
      <button class="btn small ${puedeGuardar ? "" : "disabled"}" data-spsave="${live ? "cerrar" : "solo"}" ${puedeGuardar ? "" : "disabled"}
        title="${puedeGuardar ? `${live ? "Cierra la pestaña en VS Code y después el escribano " : "El escribano "}${a.hilo ? "guarda lo pendiente en el hilo y actualiza la ficha" : "integra la conversación en la ficha"}` : "El escribano está apagado"}">
        ${icon("check", { size: 12 })}${live ? "Guardar y cerrar" : "Guardar"}</button>`;
  }
  const sug = a.sugerencias ?? [];
  return `${icon("layers", { size: 13 })}<span class="sp-lbl">Sin proyecto</span>
    ${sug
      .map(
        (
          s,
          i,
        ) => `<button class="sp-sug" data-spsug="${i}" title="Asignar a ${esc(s.title)}: ${esc(s.motivos.join(" · "))}">
      ${i === 0 ? icon("star", { size: 11 }) : ""}${esc(s.title)}<span class="muted small">${esc(s.motivos[0] ?? "")}</span></button>`,
      )
      .join("")}
    ${sug.length ? "" : `<span class="muted small">sin coincidencias claras</span>`}
    <span class="spacer"></span><button class="btn ghost small" data-spassign>${icon("plus", { size: 12 })}Asignar…</button>`;
}

/** Barra bajo la cabecera del detalle (se repinta sola al llegar los datos). */
/** @param {SessionRow} r */
export const spBarHtml = (r) => `<div class="sp-bar" data-spbar="${esc(r.session_id)}">${inner(r)}</div>`;

/** @type {() => SessionRow[]} */
let rowsRef = () => [];
/** @param {() => SessionRow[]} fn */
export function setRowsSource(fn) {
  rowsRef = fn;
}
function repaint() {
  document.querySelectorAll("[data-spbar]").forEach((el) => {
    const r = rowsRef().find((x) => x.session_id === /** @type {HTMLElement} */ (el).dataset.spbar);
    if (r) el.innerHTML = inner(r);
  });
}

/** @param {SessionRow} r @param {{ project?: string, hilo?: string | null }} [pre] */
function dialogo(r, pre = {}) {
  const ps = DATA?.proyectos ?? [];
  const a = DATA?.asignaciones?.[r.session_id];
  const asig = a && a.project !== null ? a : null; // where the session belongs now
  const sug = a && a.project === null ? a.sugerencias : [];
  const sugs = sug.map((s) => s.project);
  const orden = [...ps].sort(
    (x, y) => (sugs.indexOf(x.slug) + 1 || 99) - (sugs.indexOf(y.slug) + 1 || 99) || x.title.localeCompare(y.title),
  );
  let d = /** @type {HTMLDialogElement | null} */ (document.getElementById("spdlg"));
  if (!d) {
    d = document.createElement("dialog");
    d.id = "spdlg";
    d.className = "pj-small";
    document.body.appendChild(d);
  }
  d.innerHTML = `<form method="dialog" class="pjn-form">
    <div class="dh"><h2>${icon("layers")}Asignar sesión a un proyecto</h2><span class="spacer"></span><button class="btn ghost icon" value="cancel" formnovalidate>${icon("x")}</button></div>
    <div class="pjn-body">
      <div class="muted small">«${esc(r.title)}»</div>
      <label class="pjn-f"><span>Proyecto</span><select name="project">${orden.map((p) => `<option value="${esc(p.slug)}" ${p.slug === (pre.project ?? asig?.project ?? sugs[0]) ? "selected" : ""}>${sugs.includes(p.slug) ? "★ " : ""}${esc(p.title)}</option>`).join("")}</select></label>
      <label class="pjn-f"><span>Hilo</span><select name="hilo"></select></label>
      <label class="pjn-f" data-nuevo hidden><span>Nombre del hilo nuevo</span><input name="nuevo" class="mono" pattern="[a-z0-9][a-z0-9\\-]{1,60}" placeholder="p. ej. ajuste-reglas-balance"></label>
      <label class="pjn-chk"><input type="checkbox" name="reciente" checked> Resumir también lo ya conversado (último tramo de la transcripción; unas 2 a 4 pasadas del escribano)</label>
      <div class="pjn-err" data-err hidden></div>
    </div>
    <div class="pjn-foot"><span class="muted small">Queda en el historial de flujos con autor «panel».</span><span class="spacer"></span>
      <button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="ok">${icon("check")}Asignar</button></div></form>`;
  const f = /** @type {AsignarForm} */ (d.querySelector("form"));
  const fillHilos = () => {
    const p = ps.find((x) => x.slug === f.elements.project.value);
    const preH =
      pre.hilo ?? (asig?.project === p?.slug ? asig?.hilo : null) ?? sug.find((s) => s.project === p?.slug)?.hilo;
    f.elements.hilo.innerHTML = `<option value="">(sin hilo)</option>${(p?.hilos ?? []).map((h) => `<option ${h === preH ? "selected" : ""}>${esc(h)}</option>`).join("")}<option value="__nuevo">+ hilo nuevo…</option>`;
    /** @type {HTMLElement} */ (f.querySelector("[data-nuevo]")).hidden = f.elements.hilo.value !== "__nuevo";
  };
  f.elements.project.addEventListener("change", fillHilos);
  f.elements.hilo.addEventListener("change", () => {
    /** @type {HTMLElement} */ (f.querySelector("[data-nuevo]")).hidden = f.elements.hilo.value !== "__nuevo";
  });
  fillHilos();
  d.showModal();
  f.onsubmit = async (ev) => {
    if (/** @type {HTMLButtonElement | null} */ (ev.submitter)?.value !== "ok") return;
    ev.preventDefault();
    const nuevo = f.elements.hilo.value === "__nuevo" ? f.elements.nuevo.value.trim() : "";
    const err = /** @type {HTMLElement} */ (f.querySelector("[data-err]"));
    if (f.elements.hilo.value === "__nuevo" && !/^[a-z0-9][a-z0-9-]{1,60}$/.test(nuevo)) {
      err.hidden = false;
      err.textContent = "Nombre de hilo: minúsculas, números y guiones.";
      return;
    }
    const res = await post("/api/flujos/asignar", {
      session: r.session_id,
      project: f.elements.project.value,
      hilo: nuevo ? null : f.elements.hilo.value || null,
      nuevo_hilo: nuevo || null,
      reciente: f.elements.reciente.checked,
    });
    if (!res.ok) {
      err.hidden = false;
      err.textContent = `No se pudo asignar (${res.reason ?? res.error ?? "error"}${res.paso ? `, al ${res.paso}` : ""}).`;
      return;
    }
    d.close();
    const kb = res.escriba && "pendiente_kb" in res.escriba ? res.escriba.pendiente_kb : 0;
    toast(
      res.sin_cambios
        ? "Ya estaba asignada así"
        : `Asignada a ${res.project}${res.hilo ? ` · ${res.hilo}` : ""}${kb ? ` (el escribano resumirá ~${kb} KB)` : ""}`,
      "check",
    );
    refresh(true);
  };
}

/** @type {Record<string, string>} */
const PASO = {
  inicio: "Preparando",
  cerrar: "Cerrando la pestaña en VS Code",
  hilo: "Guardando la conversación en el hilo",
  ficha: "Actualizando la ficha",
};
/** @type {Record<string, string>} */
const WHY_CLOSE = {
  no_tab: "no encontré su pestaña",
  ambiguous: "hay dos pestañas activas con el mismo título",
  still_open: "la pestaña siguió abierta",
  no_vscode: "VS Code no está abierto",
  not_open: "ya no estaba abierta",
  keyboard_disabled: "el teclado está desactivado en este perfil",
  no_close_button: "la pestaña no expone su botón de cerrar",
};
/** @type {Set<string>} */
const enCurso = new Set();

/**
 * «Terminar»: la persona da por terminada la sesión. En el servidor (projects/finish.mjs), desde el 2026-11-27:
 * 1) cierra la pestaña en VS Code y la archiva (al instante), 2) guarda desde la transcripción: con hilo, hilo y luego
 * ficha; sin hilo (sesión principal), la conversación va directo a la ficha; sin proyecto, solo se cierra.
 * cerrar=false: solo guarda. follow ("cli" | "vscode"): "Seguir desde la ficha", when the saving ends it opens a new session
 * that starts from the thread (it needs a project: the message comes from it).
 * @param {SessionRow} r @param {{ cerrar?: boolean, follow?: "cli" | "vscode" | null }} [opts]
 */
export async function terminarSesion(r, { cerrar = true, follow = null } = {}) {
  if (enCurso.has(r.session_id)) {
    toast("Ya se está terminando esta sesión", "rotate");
    return;
  }
  if (!DATA) await refresh(true);
  const a = DATA?.asignaciones?.[r.session_id];
  // "Seguir desde la ficha" needs a project: it is where the message of the new session comes from.
  if (follow && !a?.project) {
    toast("Para seguir desde la ficha, asigna primero la sesión a un proyecto", "layers");
    dialogo(r);
    return;
  }
  const where = follow === "cli" ? "con el CLI de Claude" : "en una pestaña nueva de VS Code";
  const live = !!r.pid && r.entrypoint === "claude-vscode";
  if (!a?.project && !cerrar) {
    toast("Sin proyecto no hay dónde guardarla: asígnala primero", "layers");
    dialogo(r);
    return;
  }
  const proy = a && a.project !== null ? (a.title ?? a.project) : "";
  const pasos = [
    cerrar && isPanel(r)
      ? "Cierra su proceso del CLI ahora y la archiva en el panel."
      : cerrar && live
        ? "Cierra la pestaña en VS Code ahora y la archiva en el panel."
        : cerrar
          ? "La archiva en el panel (ya no está abierta en VS Code)."
          : null,
    a?.project && a.hilo
      ? `Después, el escribano guarda lo pendiente en el hilo «${a.hilo}» y actualiza la ficha de «${proy}» (unos 2 a 4 min, en segundo plano).`
      : null,
    a?.project && !a.hilo
      ? `Después, el escribano integra lo reciente de la conversación en la ficha de «${proy}» (unos 2 min, en segundo plano).`
      : null,
    !a?.project ? "No tiene proyecto: no se guarda en ninguna ficha (la transcripción queda disponible)." : null,
    follow
      ? `Al terminar de guardar, abre una sesión nueva ${where} que parte del ${a?.project && a.hilo ? `hilo «${a.hilo}»` : "estado de la ficha"} (contexto chico: unos US$ 0,50 en vez de reescribir la caché).`
      : null,
  ]
    .filter(Boolean)
    .map((t, i) => `${i + 1}. ${t}`);
  const aviso =
    r.state === "trabajando" ? "\n\n⚠ Claude todavía está trabajando en esta sesión: si la cierras, se corta." : "";
  if (!window.confirm(`¿Terminar «${r.title}»?\n\n${pasos.join("\n")}${aviso}`)) return;
  enCurso.add(r.session_id);
  try {
    const q = await post("/api/flujos/sesion/terminar", { session: r.session_id, cerrar });
    if (!q.ok) {
      toast(`No se pudo iniciar (${q.reason})`, "alert");
      return;
    }
    let st = q,
      last = "",
      avisoCierre = false;
    const t0 = Date.now();
    while (!st.fin && Date.now() - t0 < 12 * 60_000) {
      if (!avisoCierre && st.cerrar_result) {
        avisoCierre = true;
        const c = st.cerrar_result;
        toast(
          c.ok
            ? "Pestaña cerrada. Guardando en segundo plano…"
            : `No se cerró la pestaña (${WHY_CLOSE[c.reason ?? ""] ?? c.reason}): ciérrala con Ctrl+F4. Sigo guardando…`,
          c.ok ? "check" : "alert",
        );
        last = "";
      } else {
        const msg = `${PASO[st.paso] ?? st.paso}${st.detalle ? ` · ${st.detalle}` : ""}…`;
        if (msg !== last) {
          toast(msg, "rotate");
          last = msg;
        }
      }
      await new Promise((ok) => setTimeout(ok, 2000));
      try {
        // Only a job counts: with no job (the server restarted) the reply is { ok: false, reason } with no step.
        const next = await (await fetch(`/api/flujos/sesion/${r.session_id}/terminar`, { cache: "no-store" })).json();
        if (next.ok) st = next;
      } catch {}
    }
    if (!st.fin) {
      toast("El guardado sigue en el servidor; revisa en unos minutos.", "alert");
      return;
    }
    const c = st.cerrar_result;
    const cierre = !st.cerrar
      ? ""
      : !st.live
        ? "Archivada"
        : c?.ok
          ? "Pestaña cerrada"
          : `Pestaña NO cerrada (${WHY_CLOSE[c?.reason ?? ""] ?? c?.reason ?? "sin respuesta"}; Ctrl+F4)`;
    if (st.paso === "error") {
      toast(
        `${cierre ? `${cierre}, pero ` : ""}no se guardó: ${st.error}. Pulsa «Terminar» otra vez para reintentar el guardado.`,
        "alert",
      );
      return;
    }
    const ficha = st.ficha_result?.result === "sin_cambios" ? "la ficha no necesitaba cambios" : "ficha actualizada";
    const guardado =
      st.modo === "hilo"
        ? `hilo «${st.hilo}» guardado y ${ficha}`
        : st.modo === "ficha"
          ? `conversación integrada: ${ficha}`
          : "sin proyecto: no se guardó en ninguna ficha";
    toast(`${cierre ? `${cierre}; ` : ""}${guardado}.`, cierre.startsWith("Pestaña NO") ? "alert" : "check");
    if (follow) await openNext(st, r, follow);
  } finally {
    enCurso.delete(r.session_id);
    refresh(true);
  }
}

/**
 * The message of the new session after "Seguir desde la ficha": the thread's, or resuming the project when it has no thread.
 * With `parent` it ends in "Continúa la sesión <8>": with that mark the panel recognises the new session and copies the
 * attributes of the previous one to it (note, pin, auto-accept, title, project and thread; src/projects/inheritance.mjs).
 * @param {Pick<FinishJob, "modo" | "project" | "hilo" | "hiloFile">} st
 * @param {string | null} [parent] the session id the new one continues
 */
export function nextPrompt(st, parent = null) {
  const sep = String(CFG.flujos_dir ?? "").includes("\\") ? "\\" : "/";
  const ficha = `${CFG.flujos_dir}${sep}${st.project}${sep}ficha.md`;
  const ins = ` Si existe instrucciones.md en la carpeta del proyecto, síguelo. Antes de proponer, revisa «No repetir» y «Errores y lo que se probó».${parent ? ` (Continúa la sesión ${parent.slice(0, 8)}.)` : ""}`;
  if (st.modo === "hilo" && st.hilo)
    return `Proyecto ${st.project}, sigo el hilo ${st.hilo}. Lee la ficha (${ficha}) y hilos/${st.hiloFile ?? `${st.hilo}.md`}. Vengo de una sesión anterior que se cerró para no reescribir su caché: retoma desde lo que dicen la ficha y el hilo.${ins}`;
  return `Proyecto ${st.project}. Lee la ficha (${ficha}) y dime en qué estamos y qué sigue.${ins}`;
}
/** @param {FinishJob} st @param {SessionRow} r @param {"cli" | "vscode"} follow */
async function openNext(st, r, follow) {
  const h = await post("/api/herencia", {
    parent: r.session_id,
    project: st.project ?? null,
    hilo: st.modo === "hilo" ? (st.hilo ?? null) : null,
  });
  const prompt = nextPrompt(st, h.ok ? r.session_id : null);
  if (follow === "cli") newWithText({ prompt, cwd: r.cwd ?? "" });
  else
    openVs(
      `vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(prompt)}`,
      "Sesión nueva abierta en VS Code desde la ficha",
      {
        send: true,
      },
    );
}

document.addEventListener("click", async (e) => {
  const bar = /** @type {Tgt} */ (e.target).closest("[data-spbar]");
  if (!bar) return;
  const r = rowsRef().find((x) => x.session_id === bar.dataset.spbar);
  if (!r) return;
  if (/** @type {Tgt} */ (e.target).closest("[data-spassign]")) {
    dialogo(r);
    return;
  }
  const sg = /** @type {Tgt} */ (e.target).closest("[data-spsug]");
  if (sg) {
    const a = DATA?.asignaciones?.[r.session_id];
    const s = a && a.project === null ? a.sugerencias[Number(sg.dataset.spsug)] : undefined;
    if (!s) return;
    dialogo(r, { project: s.project, hilo: s.hilo });
    return;
  }
  if (/** @type {Tgt} */ (e.target).closest("[data-spunassign]")) {
    if (!window.confirm("¿Quitar la asignación de esta sesión? (El hilo conserva lo ya resumido.)")) return;
    const res = await post("/api/flujos/desasignar", { session: r.session_id });
    toast(res.ok ? "Asignación quitada" : `No se pudo (${res.reason})`, res.ok ? "check" : "alert");
    refresh(true);
    return;
  }
  const sv = /** @type {HTMLButtonElement | null} */ (/** @type {Tgt} */ (e.target).closest("[data-spsave]"));
  if (sv && !sv.disabled) {
    sv.disabled = true;
    try {
      await terminarSesion(r, { cerrar: sv.dataset.spsave !== "solo" });
    } finally {
      sv.disabled = false;
    }
  }
});
