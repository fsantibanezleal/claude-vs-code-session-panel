// Vista Proyectos — acciones: prompts de chat, diálogos de hilos y de proyecto nuevo. Sin estado propio:
// reciben los datos (/api/flujos) y una función onDone para refrescar.

import { CFG, LOCALE } from "./config.js";
import { icon } from "./icons.js";
import { openVs } from "./open.js";
import { newWithText } from "./panel-cli.js";
import { TOKEN } from "./permissions.js";
import { inVsCode, profile, suggestProfile } from "./profiles.js";
import { settings } from "./store.js";
import { ago, esc, toast } from "./ui.js";

/** @typedef {import("./project-types.js").Project} Project */
/** @typedef {import("./project-types.js").Hilo} Hilo */
/** @typedef {import("./project-types.js").HiloConTexto} HiloConTexto */
/** @typedef {import("./project-types.js").ProjectsPayload} ProjectsPayload */
/** @typedef {import("./api-types.js").SessionRow} SessionRow */

const L = CFG.vscode_label;

/**
 * POST a JSON body to a Projects route and read its reply (a network failure answers { ok: false, reason }).
 * @template {keyof import("./project-types.js").PostReplies} U
 * @param {U} url
 * @param {Record<string, unknown>} body
 * @returns {Promise<import("./project-types.js").PostReplies[U]>}
 */
export const api = (url, body) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
    body: JSON.stringify(body),
  })
    .then((x) => x.json())
    .catch((e) => ({ ok: false, reason: String(e) }));

// Abre un chat nuevo en VS Code con el prompt y lo envía (enviar-chat.ps1 verifica la ventana antes de pulsar
// Enter). También lo deja en el portapapeles por si la extensión no lo recibe. Con Shift+clic solo copia.
// `profileId`: the project's default task profile (proyecto.json); without it the profile is suggested from the text of
// the prompt.
/** @param {string} text @param {string} label @param {boolean} [onlyCopy] @param {{ profileId?: string | null }} [opts] */
export async function copy(text, label, onlyCopy = false, { profileId = null } = {}) {
  let copied = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    copied = false;
  }
  if (onlyCopy) {
    if (copied) toast(`${label}: copiado.`);
    else window.prompt("Copia este prompt:", text);
    return;
  }
  // Preference: new chats as a panel-owned session (the folder is confirmed in the "Nueva" dialog).
  if (CFG.sesiones_cli && settings.chatsEnPanel) {
    newWithText({ prompt: text, profileId });
    return;
  }
  // In VS Code the panel cannot set the model: it says which one suits so the person sets it when starting.
  const p = profile(profileId ?? suggestProfile(text).id);
  const tip = p.id === "general" ? "" : ` Sugerido para esta tarea: ${inVsCode(p)}.`;
  openVs(`vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(text)}`, `${label}: enviado en ${L}.${tip}`, {
    send: true,
  });
}

/** @param {Project} p */
const usTxt = (p) =>
  (p.historias ?? []).length
    ? ` Historias de usuario vinculadas: ${p.historias.map((h) => `AB#${h.id}`).join(", ")}.`
    : "";
// The project's instructions (instrucciones.md): fixed rules every new chat of the project must follow; and a pointer to
// the lessons the scribe keeps ("No repetir" in the card, "Errores y lo que se probó" in each thread).
/** @param {Project} p */
const insTxt = (p) =>
  `${p.instrucciones?.exists ? ` Sigue las instrucciones del proyecto (${p.instrucciones.path}).` : ""} Antes de proponer, revisa «No repetir» y «Errores y lo que se probó».`;
export const prompts = {
  /** @param {Project} p */
  retomar: (p) =>
    `Proyecto ${p.slug}. Lee la ficha (${p.ficha_path}) y dime en qué estamos y qué sigue.${insTxt(p)}${usTxt(p)}`,
  /** @param {Project} p @param {Hilo} h */
  hilo: (p, h) => `Proyecto ${p.slug}, sigo el hilo ${h.name}. Lee la ficha y hilos/${h.file}.${insTxt(p)}`,
  /** @param {Project} p @param {string} n @param {string} obj */
  nuevo: (p, n, obj) =>
    `Proyecto ${p.slug}, hilo ${n} (nuevo). Lee la ficha (${p.ficha_path}).${insTxt(p)}${obj ? ` Objetivo: ${obj}` : ""}`,
  /** @param {Project} p */
  consolidar: (p) =>
    `Eres la sesión principal del proyecto ${p.slug}. Consolida la ficha (${p.ficha_path}) a partir de sus hilos según la regla 4: máximo ${CFG.limits.ficha.toLocaleString(LOCALE)} caracteres, contradicciones a Inconsistencias, borra reservas vencidas y actualiza la tabla Hilos.`,
  /** @param {Project} p @param {Hilo} h */
  condensar: (p, h) =>
    `Proyecto ${p.slug}: el hilo ${h.name} pasa del límite (${h.chars}/${CFG.limits.hilo.toLocaleString(LOCALE)} caracteres). Condénsalo sin perder datos literales; el detalle va en "Dónde buscar detalle exacto". (Edición pedida por el usuario: excepción a la regla del escribano.)`,
};

/** @param {string} id @param {string} cls @param {string} html @returns {HTMLDialogElement} */
function dialog(id, cls, html) {
  let d = /** @type {HTMLDialogElement | null} */ (document.getElementById(id));
  if (!d) {
    d = document.createElement("dialog");
    d.id = id;
    d.className = cls;
    document.body.appendChild(d);
  }
  d.innerHTML = html;
  d.showModal();
  return d;
}
/** @param {string} ico @param {string} title */
export const dhead = (ico, title) => `<div class="dh"><h2>${icon(ico)}${title}</h2><span class="spacer"></span>
  <button type="button" class="btn ghost icon" data-close title="Cerrar">${icon("x")}</button></div>`;
/** @param {HTMLDialogElement} d */
const wireClose = (d) =>
  d.querySelectorAll("[data-close]").forEach((b) => {
    b.addEventListener("click", () => d.close());
  });

export { dialog, wireClose };

/**
 * Editor del texto de un hilo. Guarda solo si nadie (el escribano) lo cambió desde que se abrió.
 * @param {ProjectsPayload} data @param {Project} p @param {HiloConTexto} h @param {() => unknown} onDone
 */
export function editarHilo(data, p, h, onDone) {
  /** @type {string | null | undefined} */
  let mtime = h.mtime;
  const d = dialog(
    "pjedit",
    "pj-edit",
    `${dhead("pencil", `Editar hilo <span class="mono">${esc(h.name)}</span>`)}
    <div class="pje-body"><textarea class="mono" spellcheck="false" data-ta></textarea></div>
    <div class="pjn-err" data-err hidden></div>
    <div class="pjn-foot"><span class="muted small" data-count></span><span class="spacer"></span>
      <button type="button" class="btn" data-close>Cancelar</button>
      <button type="button" class="btn" data-force hidden>Sobrescribir igual</button>
      <button type="button" class="btn primary" data-save>${icon("check")}Guardar</button></div>`,
  );
  wireClose(d);
  const ta = /** @type {HTMLTextAreaElement} */ (d.querySelector("[data-ta]")),
    err = /** @type {HTMLElement} */ (d.querySelector("[data-err]")),
    cnt = /** @type {HTMLElement} */ (d.querySelector("[data-count]")),
    force = /** @type {HTMLElement} */ (d.querySelector("[data-force]"));
  ta.value = h.markdown;
  const count = () => {
    const n = ta.value.length;
    cnt.innerHTML = `${n.toLocaleString(LOCALE)} / ${data.limits.hilo.toLocaleString(LOCALE)} caracteres${n > data.limits.hilo ? " · <b>sobre el límite</b>" : ""}`;
  };
  ta.addEventListener("input", count);
  count();
  ta.focus();
  /** @param {string | null | undefined} useMtime */
  const save = async (useMtime) => {
    const r = await api("/api/flujos/hilo/guardar", {
      project: p.slug,
      file: h.file,
      markdown: ta.value,
      mtime: useMtime,
    });
    if (r.ok) {
      d.close();
      toast(`Hilo ${h.name} guardado${r.over ? " (sobre el límite)" : ""}`, "check");
      onDone();
      return;
    }
    err.hidden = false;
    if (r.reason === "cambiado") {
      mtime = r.mtime;
      force.hidden = false;
      err.innerHTML = `El escribano reescribió este hilo mientras lo editabas. «Sobrescribir igual» guarda tu texto (su versión queda en el historial y se puede restaurar); o cierra y vuelve a abrir el editor para partir de la suya.`;
    } else err.textContent = `No se pudo guardar (${r.reason ?? r.error ?? "error"}).`;
  };
  /** @type {HTMLElement} */ (d.querySelector("[data-save]")).addEventListener("click", () => save(mtime)); // in the template above
  force.addEventListener("click", () => save(mtime));
}

/**
 * Editor of instrucciones.md (the project's fixed rules, up to CFG.limits.instrucciones characters). Empty text deletes
 * it. Saves only if nobody changed the file since it was opened.
 * @param {Project} p @param {string} text the current text @param {() => unknown} onDone
 */
export function editInstructions(p, text, onDone) {
  /** @type {string | null} */
  let mtime = p.instrucciones?.mtime ?? null;
  const max = CFG.limits.instrucciones ?? 16000;
  const d = dialog(
    "pjins",
    "pj-edit",
    `${dhead("note", `Instrucciones de <span class="mono">${esc(p.slug)}</span>`)}
    <p class="muted small pjn-body">Reglas fijas que todo chat nuevo del proyecto debe seguir (convenciones, rutas, qué no tocar, cómo probar).
      No es el estado: eso va en la ficha. El escribano solo agrega a «Reglas aprendidas» lo que dijiste explícitamente en los chats; lo demás no lo toca.
      Los prompts de «Retomar», «Seguir hilo» y «Nuevo hilo» las citan.
      Llegan a los chats nuevos, no a los que ya están abiertos.</p>
    <div class="pje-body"><textarea class="mono" spellcheck="false" data-ta placeholder="- Responde en español.&#10;- Antes de editar, corre el control de choques.&#10;- Pruebas: npm test"></textarea></div>
    <div class="pjn-err" data-err hidden></div>
    <div class="pjn-foot"><span class="muted small" data-count></span><span class="spacer"></span>
      <button type="button" class="btn" data-proponer title="El escribano arma un borrador con la ficha, los hilos y lo que ya hay. No guarda: lo revisas y pulsas Guardar">${icon("zap")}Proponer</button>
      <button type="button" class="btn" data-close>Cancelar</button>
      <button type="button" class="btn" data-force hidden>Sobrescribir igual</button>
      <button type="button" class="btn primary" data-save>${icon("check")}Guardar</button></div>`,
  );
  wireClose(d);
  const ta = /** @type {HTMLTextAreaElement} */ (d.querySelector("[data-ta]")),
    err = /** @type {HTMLElement} */ (d.querySelector("[data-err]")),
    cnt = /** @type {HTMLElement} */ (d.querySelector("[data-count]")),
    force = /** @type {HTMLElement} */ (d.querySelector("[data-force]")),
    prop = /** @type {HTMLButtonElement} */ (d.querySelector("[data-proponer]")); // in the template above
  ta.value = text ?? "";
  const count = () => {
    const n = ta.value.length;
    cnt.innerHTML = `${n.toLocaleString(LOCALE)} / ${max.toLocaleString(LOCALE)} caracteres${n > max ? " · <b>sobre el límite</b>" : ""}`;
  };
  // "Proponer": the scribe's draft replaces the editor's text; nothing is saved until "Guardar".
  prop.addEventListener("click", async () => {
    if (
      ta.value.trim() &&
      ta.dataset.propuesto !== "1" &&
      !confirm("El borrador reemplaza el texto del editor (lo guardado no cambia hasta que pulses Guardar). ¿Seguir?")
    )
      return;
    prop.disabled = true;
    const label = prop.innerHTML;
    prop.innerHTML = `${icon("rotate")}Redactando…`;
    err.hidden = true;
    try {
      const r = await api("/api/flujos/instrucciones/proponer", { project: p.slug });
      if (r.ok) {
        ta.value = r.markdown;
        ta.dataset.propuesto = "1";
        count();
        toast("Borrador listo: revísalo y pulsa Guardar", "check");
      } else {
        err.hidden = false;
        err.textContent =
          r.reason === "escriba_ocupado"
            ? "El escribano está ocupado; prueba en un minuto."
            : r.reason === "escriba_apagado"
              ? "El escribano está apagado (scribe.enabled)."
              : `No se pudo proponer (${r.reason ?? "error"}${r.error ? `: ${r.error}` : ""}).`;
      }
    } finally {
      prop.disabled = false;
      prop.innerHTML = label;
    }
  });
  ta.addEventListener("input", count);
  count();
  ta.focus();
  const save = async () => {
    const r = await api("/api/flujos/instrucciones", { project: p.slug, markdown: ta.value, mtime });
    if (r.ok) {
      d.close();
      toast(r.borrado ? "Instrucciones borradas" : r.sin_cambios ? "Sin cambios" : "Instrucciones guardadas", "check");
      onDone();
      return;
    }
    err.hidden = false;
    if (r.reason === "cambio_en_disco") {
      mtime = r.mtime ?? null;
      force.hidden = false;
      err.textContent =
        "Alguien cambió instrucciones.md mientras lo editabas. «Sobrescribir igual» guarda tu texto (la otra versión queda en el historial).";
    } else
      err.textContent =
        r.reason === "muy_largo"
          ? `Pasa del límite de ${max.toLocaleString(LOCALE)} caracteres.`
          : `No se pudo guardar (${r.reason ?? "error"}).`;
  };
  /** @type {HTMLElement} */ (d.querySelector("[data-save]")).addEventListener("click", save); // in the template above
  force.addEventListener("click", save);
}

/** @param {ProjectsPayload} data @param {Project} p @param {Hilo} h @param {(destino: string) => unknown} onDone */
export function moverHilo(data, p, h, onDone) {
  const otros = data.projects.filter((x) => x.slug !== p.slug);
  const d = dialog(
    "pjmove",
    "pj-small",
    `${dhead("layers", `Mover hilo <span class="mono">${esc(h.name)}</span>`)}
    <div class="pjn-body"><label class="pjn-f"><span>Proyecto destino</span>
      <select data-dest>${otros.map((x) => `<option value="${esc(x.slug)}">${esc(x.title)} · ${esc(x.slug)}</option>`).join("")}</select></label>
      <div class="muted small">Se mueve el archivo y su fila de la tabla de hilos (con la sesión origen). Los chats que nombraban «${esc(p.slug)}» seguirán apareciendo en ese proyecto, no en el destino.</div>
      <div class="pjn-err" data-err hidden></div></div>
    <div class="pjn-foot"><span class="spacer"></span><button type="button" class="btn" data-close>Cancelar</button>
      <button type="button" class="btn primary" data-ok>${icon("layers")}Mover</button></div>`,
  );
  wireClose(d);
  // The [data-ok] button is in the template above.
  /** @type {HTMLElement} */ (d.querySelector("[data-ok]")).addEventListener("click", async () => {
    const destino = /** @type {HTMLSelectElement} */ (d.querySelector("[data-dest]")).value;
    const r = await api("/api/flujos/hilo/mover", { project: p.slug, file: h.file, destino });
    if (!r.ok) {
      const e = /** @type {HTMLElement} */ (d.querySelector("[data-err]"));
      e.hidden = false;
      e.textContent =
        r.reason === "ya_existe_en_destino"
          ? "El destino ya tiene un hilo con ese nombre."
          : `No se pudo mover (${r.reason ?? "error"}).`;
      return;
    }
    d.close();
    toast(`Hilo ${h.name} movido a ${destino}`, "check");
    onDone(destino);
  });
}

/** @param {Project} p @param {Hilo} h @param {() => unknown} onDone */
export async function sacarHilo(p, h, onDone) {
  if (
    !window.confirm(
      `¿Sacar el hilo «${h.name}» de ${p.slug}?\n\nEl archivo pasa a ${p.slug}\\.archivo\\ (recuperable, y queda en el historial) y su fila sale de la tabla de la ficha. Los datos que la ficha cite de ese hilo no se tocan.`,
    )
  )
    return;
  const r = await api("/api/flujos/hilo/sacar", { project: p.slug, file: h.file });
  toast(
    r.ok ? `Hilo ${h.name} sacado (queda en .archivo)` : `No se pudo sacar (${r.reason ?? "error"})`,
    r.ok ? "check" : "alert",
  );
  if (r.ok) onDone();
}

/**
 * The "Nuevo hilo" dialog. `name` and `goal` prefill it (a next step started with its play button).
 * @param {Project} p @param {(file: string) => unknown} onDone @param {{ name?: string, goal?: string }} [prefill]
 */
export function nuevoHilo(p, onDone, { name = "", goal = "" } = {}) {
  const d = dialog(
    "pjhilo",
    "pj-small",
    `${dhead("plus", `Nuevo hilo en <span class="mono">${esc(p.slug)}</span>`)}
    <div class="pjn-body">
      <label class="pjn-f"><span>Nombre</span><input data-n class="mono" maxlength="61" placeholder="ej.: pruebas-en-mirror"><small class="muted">Minúsculas, números y guiones.</small></label>
      <label class="pjn-f"><span>Objetivo <small class="muted">(opcional)</small></span><textarea data-o rows="2" maxlength="400"></textarea></label>
      <label class="pjn-chk"><input type="checkbox" data-chat checked> Abrir y enviar un chat de este hilo en ${esc(L)}</label>
      <div class="pjn-err" data-err hidden></div></div>
    <div class="pjn-foot"><span class="spacer"></span><button type="button" class="btn" data-close>Cancelar</button>
      <button type="button" class="btn primary" data-ok>${icon("plus")}Crear hilo</button></div>`,
  );
  wireClose(d);
  const nEl = /** @type {HTMLInputElement} */ (d.querySelector("[data-n]"));
  nEl.value = name;
  /** @type {HTMLTextAreaElement} */ (d.querySelector("[data-o]")).value = goal;
  nEl.focus();
  nEl.addEventListener("input", () => {
    const v = nEl.value
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9-]+/g, "-");
    if (v !== nEl.value) nEl.value = v;
  });
  // The [data-ok] button is in the template above.
  /** @type {HTMLElement} */ (d.querySelector("[data-ok]")).addEventListener("click", async (ev) => {
    const n = nEl.value.replace(/^-+|-+$/g, ""),
      obj = /** @type {HTMLTextAreaElement} */ (d.querySelector("[data-o]")).value.trim();
    const err = /** @type {HTMLElement} */ (d.querySelector("[data-err]"));
    if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(n)) {
      err.hidden = false;
      err.textContent = "Nombre no válido (mínimo 2 caracteres).";
      return;
    }
    if (p.hilos.some((h) => h.name === n)) {
      err.hidden = false;
      err.textContent = "Ya existe un hilo con ese nombre.";
      return;
    }
    const r = await api("/api/flujos/hilo", { project: p.slug, name: n, objetivo: obj });
    if (!r.ok) {
      err.hidden = false;
      err.textContent = `No se pudo crear (${r.reason ?? "error"}).`;
      return;
    }
    d.close();
    toast(`Hilo ${n} creado`, "check");
    onDone(`${n}.md`);
    if (/** @type {HTMLInputElement} */ (d.querySelector("[data-chat]")).checked)
      copy(prompts.nuevo(p, n, obj), `Hilo ${n}`, /** @type {MouseEvent} */ (ev).shiftKey, { profileId: p.perfil });
  });
}

// ---- Nuevo proyecto -------------------------------------------------------------------------------------
/** @param {string} s */
const slugify = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
/** @param {Extract<import("./project-types.js").CrearProyectoReply, { ok: true }>} r @param {string} obj */
const promptNuevoProyecto = (r, obj) =>
  r.semillas.length
    ? `Proyecto ${r.slug} (nuevo, creado desde el panel): eres su sesión principal. Arma la ficha (${r.ficha_path}) y sus hilos desde las sesiones ${r.semillas.join(", ")}, siguiendo ${CFG.brief_migracion}. Para las transcripciones grandes usa subagentes y el extractor que indica el brief.${obj ? ` Objetivo: ${obj}` : ""} (Edición de ficha e hilos pedida por el usuario: excepción a la regla del escribano.)`
    : `Proyecto ${r.slug} (nuevo, creado desde el panel): eres su sesión principal. Lee la ficha (${r.ficha_path}).${obj ? ` Objetivo: ${obj}.` : ""} Pregúntame lo que falte para completar Estado actual, Decisiones y Próximos pasos, y propón el primer hilo.`;

/**
 * Sesiones de los últimos 7 días que ningún proyecto tiene como hilo ni como chat.
 * @param {ProjectsPayload | null} data
 * @returns {Promise<SessionRow[]>}
 */
async function sesionesLibres(data) {
  /** @type {Set<string>} */
  const used = new Set();
  for (const p of data?.projects ?? []) {
    for (const h of p.hilos) if (h.session) used.add(h.session.slice(0, 8));
    for (const c of p.chats ?? []) used.add(c.session_id.slice(0, 8));
  }
  try {
    /** @type {import("./api-types.js").SessionsPayload} */
    const r = await fetch("/api/sesiones?hours=168&archivadas=1", { cache: "no-store" }).then((x) => x.json());
    return (r.sessions ?? [])
      .filter((s) => !used.has(s.session_id.slice(0, 8)) && String(s.first_prompt ?? "").trim().length > 8)
      .sort((a, b) => Date.parse(b.last_activity ?? "0") - Date.parse(a.last_activity ?? "0"))
      .slice(0, 40);
  } catch {
    return [];
  }
}

/** @param {ProjectsPayload | null} data @param {(slug: string) => unknown} onDone */
export function nuevoProyecto(data, onDone) {
  let dlg = /** @type {HTMLDialogElement | null} */ (document.getElementById("pjnew"));
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "pjnew";
    dlg.className = "pj-new";
    document.body.appendChild(dlg);
  }
  dlg.innerHTML = `<form method="dialog" class="pjn-form">
    <div class="dh"><h2>${icon("layers")}Nuevo pseudoproyecto</h2><span class="spacer"></span>
      <button class="btn ghost icon" value="cancel" formnovalidate title="Cerrar">${icon("x")}</button></div>
    <div class="pjn-body">
      <label class="pjn-f"><span>Título</span><input name="title" required maxlength="120" placeholder="Ej.: Alertas de trazabilidad DMH" autofocus></label>
      <label class="pjn-f"><span>Carpeta (slug)</span><input name="slug" required pattern="[a-z0-9][a-z0-9_\\-]{2,60}" class="mono" placeholder="alertas_trazabilidad_dmh">
        <small class="muted">Minúsculas, números, _ o -. Se crea <span class="mono">${esc(data?.dir ?? "flujos")}\\&lt;slug&gt;\\ficha.md</span>.</small></label>
      <label class="pjn-f"><span>Objetivo <small class="muted">(opcional)</small></span><textarea name="objetivo" rows="2" maxlength="600" placeholder="Qué se quiere lograr y con qué restricciones"></textarea></label>
      <label class="pjn-f"><span>Etiquetas <small class="muted">(opcional, separadas por coma)</small></span><input name="etiquetas" list="pjn-tags-dl" placeholder="dch, alertas, tracking">
        <datalist id="pjn-tags-dl">${(data?.etiquetas ?? []).map((t) => `<option value="${esc(t)}">`).join("")}</datalist></label>
      <div class="pjn-f"><span>Armar desde sesiones existentes <small class="muted">(opcional)</small></span>
        <div class="pjn-ses" data-ses><div class="muted small">Buscando sesiones de los últimos 7 días que no están en ningún proyecto…</div></div>
        <input name="ids" class="mono" placeholder="IDs de sesiones más antiguas, separados por coma (8 caracteres basta)"></div>
      <label class="pjn-chk"><input type="checkbox" name="abrir" checked> Abrir y enviar el chat en ${esc(L)} al crear</label>
      <div class="pjn-err" data-err hidden></div>
    </div>
    <div class="pjn-foot"><span class="muted small" data-hint>Sin sesiones: se crea la ficha vacía y el chat te pregunta lo que falte.</span><span class="spacer"></span>
      <button class="btn" value="cancel" formnovalidate>Cancelar</button>
      <button class="btn primary" value="ok" data-ok>${icon("plus")}Crear proyecto</button></div>
  </form>`;
  const f = /** @type {NuevoProyectoForm} */ (dlg.querySelector("form"));
  const titleEl = f.elements.title,
    slugEl = f.elements.slug;
  let slugTouched = false;
  titleEl.addEventListener("input", () => {
    if (!slugTouched) slugEl.value = slugify(titleEl.value);
  });
  slugEl.addEventListener("input", () => {
    slugTouched = true;
  });
  const hint = () => {
    const n =
      f.querySelectorAll("[data-ses] input:checked").length +
      f.elements.ids.value.split(/[\s,;]+/).filter((x) => /^[0-9a-f]{8}/i.test(x)).length;
    /** @type {HTMLElement} */ (f.querySelector("[data-hint]")).textContent = n
      ? `${n} sesión(es): el chat armará la ficha y los hilos desde ellas (lee las transcripciones; cuesta tokens del modelo del chat).`
      : "Sin sesiones: se crea la ficha vacía y el chat te pregunta lo que falte.";
  };
  f.addEventListener("change", hint);
  f.elements.ids.addEventListener("input", hint);
  dlg.showModal();
  sesionesLibres(data).then((ss) => {
    const box = f.querySelector("[data-ses]");
    if (!box) return;
    box.innerHTML = ss.length
      ? ss
          .map(
            (s) => `<label class="pjn-row" title="${esc(String(s.first_prompt).slice(0, 300))}">
        <input type="checkbox" value="${esc(s.session_id.slice(0, 8))}">
        <span class="mono small">${esc(s.session_id.slice(0, 8))}</span>
        <b>${esc(s.title ?? s.auto_title ?? String(s.first_prompt).slice(0, 60))}</b>
        <span class="muted small">${esc(ago(s.last_activity))}</span></label>`,
          )
          .join("")
      : `<div class="muted small">No hay sesiones recientes sin proyecto. Puedes pegar IDs abajo.</div>`;
  });
  // Un submit no trae shiftKey: se toma del clic en el boton que envia (Shift+clic en Crear = solo copiar el prompt).
  // Solo cuenta un clic en un boton de envio, y se olvida tras cada envio: un Shift+clic anterior en otro control
  // nunca se arrastra a un envio con Enter.
  let soloCopiar = false;
  f.addEventListener("click", (c) => {
    const t = /** @type {Element | null} */ (c.target);
    if (t?.closest?.('button[type="submit"], input[type="submit"], button:not([type])')) soloCopiar = c.shiftKey;
  });
  f.onsubmit = async (ev) => {
    const copiarSolo = soloCopiar; // read once and forget: every submit starts clean
    soloCopiar = false;
    if (/** @type {HTMLButtonElement | null} */ (ev.submitter)?.value !== "ok") return;
    ev.preventDefault();
    const err = /** @type {HTMLElement} */ (f.querySelector("[data-err]"));
    const semillas = [...f.querySelectorAll("[data-ses] input:checked")]
      .map((x) => /** @type {HTMLInputElement} */ (x).value)
      .concat(
        f.elements.ids.value
          .split(/[\s,;]+/)
          .map((x) => x.trim())
          .filter(Boolean),
      );
    const bad = semillas.filter((x) => !/^[0-9a-f]{8}/i.test(x));
    if (bad.length) {
      err.hidden = false;
      err.textContent = `IDs no válidos: ${bad.join(", ")}`;
      return;
    }
    const obj = f.elements.objetivo.value.trim();
    const okBtn = /** @type {HTMLButtonElement} */ (f.querySelector("[data-ok]"));
    okBtn.disabled = true;
    const r = await api("/api/flujos/proyecto", {
      slug: slugEl.value.trim(),
      title: titleEl.value.trim(),
      objetivo: obj,
      semillas,
      etiquetas: f.elements.etiquetas.value
        .split(/[,;]+/)
        .map((x) => x.trim())
        .filter(Boolean),
    });
    okBtn.disabled = false;
    if (!r.ok) {
      err.hidden = false;
      err.textContent =
        r.reason === "ya_existe"
          ? "Ya existe un proyecto con esa carpeta."
          : r.reason === "parametros"
            ? "Revisa el título y el slug."
            : `No se pudo crear (${r.reason ?? r.error ?? "error"}).`;
      return;
    }
    dlg.close();
    toast(`Proyecto ${r.slug} creado`, "check");
    onDone(r.slug);
    if (f.elements.abrir.checked) copy(promptNuevoProyecto(r, obj), `Proyecto ${r.slug}`, copiarSolo);
  };
}

/** @typedef {HTMLFormElement & { elements: HTMLFormControlsCollection & { title: HTMLInputElement, slug: HTMLInputElement, objetivo: HTMLTextAreaElement, etiquetas: HTMLInputElement, ids: HTMLInputElement, abrir: HTMLInputElement } }} NuevoProyectoForm */
