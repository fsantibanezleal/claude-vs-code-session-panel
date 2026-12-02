// Vista "Proyectos": pseudoproyectos = ficha viva + hilos + reservas, leidos de /api/flujos.
// Muestra el estado de cada proyecto, que hilo esta vivo, que esta reservado y el historial de cambios; abre
// chats (retomar, hilo, consolidar, condensar). Las acciones estan en proyectos-dialogos.js y el historial en
// proyectos-historial.js. No escribe en repos.

import { CFG, LOCALE } from "./config.js";
import { icon } from "./icons.js";
import { lru } from "./lru.js";
import { renderMarkdown } from "./markdown.js";
import { PROFILES } from "./profiles.js";
import {
  api,
  copy,
  editarHilo,
  editInstructions,
  moverHilo,
  nuevoHilo,
  nuevoProyecto,
  prompts,
  sacarHilo,
} from "./projects-dialogs.js";
import { mountHistorial } from "./projects-history.js";
import {
  historiasCard,
  metaClick,
  tagChips,
  tagFilterHtml,
  tagsEditHtml,
  toggleTemas,
  wireMeta,
} from "./projects-meta.js";
import { STATE_LABEL } from "./store.js";
import { threadName } from "./thread-name.js";
import { ago, esc, NOTE_KIND_META, plain, toast } from "./ui.js";

const L = CFG.vscode_label;

/** @typedef {import("./project-types.js").ProjectsPayload} ProjectsPayload */
/** @typedef {import("./project-types.js").Project} Project */
/** @typedef {import("./project-types.js").Hilo} Hilo */
/** @typedef {import("./project-types.js").Chat} Chat */
/** @typedef {import("./project-types.js").TextoReply} TextoReply */
/** @typedef {import("./project-types.js").ThreadOverview} ThreadOverview */
/** @typedef {Extract<import("./project-types.js").CostosPayload, { ok: true }>} Costs GET /api/flujos/costos, once it answered. */
/** @typedef {import("./api-types.js").SessionRow} SessionRow */
/** @typedef {import("./ui.js").Tgt} Tgt */
/** @typedef {{ setOrder?: (ids: string[]) => void, openChat?: (id: string) => void }} ProyectosCtx what the shell gives the view */

/** @type {ProjectsPayload | null} */
let DATA = null;
let lastFetch = 0,
  fetching = false;
/** @type {string | null} */
let error = null;
/** @type {string | null} */
let selProj = null;
let selTab = "ficha";
/** @type {string | null} */
let histFile = null; // selTab: "ficha" | <archivo de hilo> | "historial"
const tagOn = new Set(); // filtro de etiquetas de la lista (todas deben estar)
let showArchived = false; // the list shows the archived projects
let showResolved = false; // the detail unfolds the resolved threads
/** @type {Costs | null} */
let COSTS = null; // /api/flujos/costos of the month (asked at most every 2 minutes)
let costsAt = 0;

/** Asks for the month's cost per project and thread; true when there is a new answer. */
async function loadCosts() {
  if (Date.now() - costsAt < 120_000) return false;
  costsAt = Date.now();
  try {
    /** @type {import("./project-types.js").CostosPayload} */
    const r = await fetch("/api/flujos/costos", { cache: "no-store" }).then((x) => x.json());
    if (r.ok) {
      COSTS = r;
      return true;
    }
  } catch {}
  return false;
}
/** @param {Project} p */
const costOf = (p) => COSTS?.proyectos[p.slug] ?? null;
/** @param {number | null | undefined} v */
const usd = (v) =>
  `US$ ${Number(v ?? 0).toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// State of each thread (src/projects/thread-states.mjs), in the style of the Overview view of Claude Code Projects.
/** @type {Record<ThreadOverview["estado"], { label: string, cls: string, ico: string }>} */
const OV = {
  te_espera: { label: "Te espera", cls: "necesita_input", ico: "hand" },
  trabajando: { label: "Trabajando", cls: "trabajando", ico: "activity" },
  revision: { label: "Listo para revisión", cls: "unseen", ico: "pr" },
  aterrizando: { label: "Aterrizando", cls: "q", ico: "check" },
  quieto: { label: "Quieto", cls: "cerrada", ico: "pause" },
  resuelto: { label: "Resuelto", cls: "cerrada", ico: "checkAll" },
};
/** @type {ThreadOverview["estado"][]} */
const OV_ORDER = ["te_espera", "trabajando", "revision", "aterrizando", "quieto", "resuelto"];
/** @param {Hilo} h */
const ovOf = (h) => h.overview?.estado ?? "quieto";
/** @param {Hilo} h */
const ovPill = (h) => {
  const o = OV[ovOf(h)];
  return `<span class="pill ${o.cls} pj-ov" title="${esc(h.overview?.motivo ?? "")}">${icon(o.ico, { size: 11 })}${o.label}</span>`;
};
/** A PR link opens only when it is an https URL (the transcripts can hold any text). @param {string | undefined} url */
const prHref = (url) => (url && /^https:\/\//.test(url) ? url : "#");
/** @param {Hilo} h */
const prChips = (h) =>
  (h.overview?.prs ?? [])
    .map(
      (x) =>
        `<a class="chip pj-prchip" href="${esc(prHref(x.url))}" target="_blank" rel="noopener" title="${esc(`${x.title ?? ""}\n${x.state?.label ?? "sin datos"}`)}">${icon("pr", { size: 11 })}${esc(x.repo)}#${esc(x.id)} · ${esc(x.state?.label ?? "…")}</a>`,
    )
    .join("");

async function load(force = false) {
  if (fetching || (!force && Date.now() - lastFetch < 5000)) return false;
  fetching = true;
  try {
    const r = await fetch("/api/flujos", { cache: "no-store" });
    DATA = await r.json();
    error = null;
  } catch (e) {
    error = String(e);
  }
  lastFetch = Date.now();
  fetching = false;
  return true;
}

// Texto de fichas e hilos: /api/flujos ya no lo trae (se pide al abrirlo y se guarda por fecha de modificación).
const textos = /** @type {ReturnType<typeof lru<string, { mtime: string | null, text: string }>>} */ (lru(200)); // "slug|archivo" -> { mtime, text }
/** @param {string} slug @param {string | null} file */
const tkey = (slug, file) => `${slug}|${file ?? ""}`;
/** @param {string} slug @param {string | null} file @param {string | null} mtime @returns {string | null} */
function textoCache(slug, file, mtime) {
  const t = textos.get(tkey(slug, file));
  return t && t.mtime === mtime ? t.text : null;
}
/** @param {string} slug @param {string | null} file @param {string | null} mtime @returns {Promise<string | null>} */
async function cargarTexto(slug, file, mtime) {
  /** @type {TextoReply} */
  const r = await fetch(
    `/api/flujos/texto?project=${encodeURIComponent(slug)}&file=${encodeURIComponent(file ?? "")}`,
    { cache: "no-store" },
  )
    .then((x) => x.json())
    .catch(() => ({ ok: false, reason: "error" }));
  const text = r.ok ? r.text : null;
  if (text !== null) textos.set(tkey(slug, file), { mtime, text });
  return text;
}
/** Choques (automáticos) que involucran chats del proyecto. @param {Project} p */
const choquesDe = (p) =>
  (DATA?.choques ?? []).filter((c) =>
    c.sesiones.some((s) => (p.chats ?? []).some((x) => x.session_id === s.session_id)),
  );

/** @param {Project} p */
const liveCount = (p) =>
  new Set([
    ...(p.chats ?? []).filter((c) => c.alive).map((c) => c.session_id),
    ...p.hilos.flatMap((h) => (h.session_info?.alive ? [h.session_info.session_id] : [])),
  ]).size;
/** @param {Project} p */
const activeRes = (p) => p.reservas.filter((r) => !r.stale);
/** @param {Project} p */
const staleRes = (p) => p.reservas.filter((r) => r.stale);
/** @param {unknown} s */
const oneLine = (s) => plain(String(s ?? "").replace(/\*\*|`/g, ""));

/** @param {Hilo} h */
function hiloDot(h) {
  const s = h.session_info;
  if (!s) return `<span class="dot cerrada" title="Sesión no encontrada"></span>`;
  return `<span class="dot ${s.alive ? s.state : "cerrada"}" title="${esc(s.alive ? (STATE_LABEL[s.state] ?? s.state) : "Sin proceso vivo")}"></span>`;
}

// Notas (Estado/Nota de la Bandeja) de los chats del proyecto; los bloqueos primero.
/** @type {Record<string, number>} */
const ORDEN_NOTA = { bloqueo: 0, validacion: 1, info: 2, listo: 3 };
const NOTA_META = /** @type {Record<string, { label: string }>} */ (NOTE_KIND_META);
/** @param {Project} p */
const conNota = (p) =>
  (p.chats ?? [])
    .filter((c) => c.note || c.note_kind)
    .sort((a, b) => (ORDEN_NOTA[a.note_kind ?? ""] ?? 2.5) - (ORDEN_NOTA[b.note_kind ?? ""] ?? 2.5));
/** @param {Chat} c @param {string} cls */
const notaLinea = (c, cls) =>
  `<div class="${cls} ${c.note_kind ? `k-${c.note_kind}` : ""}" data-chatpanel="${esc(c.session_id)}" title="${esc(`${c.title ?? ""}
${c.note ?? ""}`)}">${icon("note", { size: 12 })}<span>${c.note_kind ? `<b>${esc(NOTA_META[c.note_kind]?.label ?? c.note_kind)}</b>${c.note ? " · " : ""}` : ""}${c.note ? esc(plain(c.note)) : ""}</span></div>`;
/** @param {Project} p @param {number} max */
function notasHtml(p, max) {
  const ns = conNota(p);
  if (!ns.length) return "";
  return (
    ns
      .slice(0, max)
      .map((c) => notaLinea(c, "l4 note"))
      .join("") +
    (ns.length > max
      ? `<div class="muted small pj-notamas">+${ns.length - max} nota${ns.length - max > 1 ? "s" : ""} más</div>`
      : "")
  );
}

/** @param {Project[]} projects @param {ProjectsPayload} data */
function listHtml(projects, data) {
  if (!projects.length)
    return `<div class="empty">${icon("layers", { size: 32 })}No hay proyectos en ${esc(data?.dir ?? "flujos")}.
    <button class="btn primary" data-newproj>${icon("plus")}Nuevo proyecto</button></div>`;
  return (
    `<div class="pj-listhead">${icon("layers", { size: 13 })}Pseudoproyectos · ${projects.length}<span class="muted mono">${esc(data.dir)}</span>${data.historial?.error ? `<span class="pill necesita_input" title="${esc(data.historial.error)}">${icon("alert", { size: 12 })}historial</span>` : ""}
      ${(data.choques ?? []).length ? `<span class="pill conflict" title="${esc(data.choques.map((c) => `${c.nivel === "archivo" ? c.file : c.repo}: ${c.sesiones.map((s) => s.title).join(" / ")}`).join("\n"))}">${icon("alert", { size: 12 })}${data.choques.length} choque${data.choques.length > 1 ? "s" : ""}</span>` : ""}
      <button class="btn pj-newbtn" data-newproj title="Crear un pseudoproyecto (opcional: armarlo desde sesiones existentes)">${icon("plus", { size: 13 })}Nuevo proyecto</button></div>` +
    tagFilterHtml(data.etiquetas, tagOn) +
    (projects.some((p) => p.archivado)
      ? `<div class="pj-archbar"><button class="chipfilter ${showArchived ? "on" : ""}" data-verarch title="Mostrar u ocultar los proyectos archivados">${icon("archive", { size: 12 })}Archivados · ${projects.filter((p) => p.archivado).length}</button></div>`
      : "") +
    projects
      .filter((p) => showArchived || !p.archivado)
      .filter((p) => [...tagOn].every((t) => (p.etiquetas ?? []).includes(t)))
      .map((p) => {
        const act = activeRes(p),
          st = staleRes(p),
          over = p.ficha_over || p.hilos.some((h) => h.over);
        const waiting = p.overview?.te_espera ?? 0,
          cost = costOf(p);
        return `<div class="item pj-item ${selProj === p.slug ? "sel" : ""} ${p.archivado ? "pj-arch" : ""}" data-pj="${esc(p.slug)}">
        <div class="strip" style="background:${act.length ? "var(--blue)" : p.bloqueos.length ? "var(--amber)" : "var(--line-2)"}"></div>
        <span class="pj-ico">${icon("layers", { size: 15 })}</span>
        <div class="body">
          <div class="l1"><span class="ttl">${esc(p.title)}</span>${waiting ? `<span class="pj-waitdot" title="${waiting} hilo${waiting > 1 ? "s" : ""} te espera${waiting > 1 ? "n" : ""}">${waiting}</span>` : ""}<span class="when">${p.archivado ? "archivado · " : ""}${p.ficha_mtime ? ago(p.ficha_mtime) : ""}</span></div>
          <div class="l2"><span class="txt">${esc(oneLine(p.estado))}</span></div>
          <div class="l3">
            <span class="pill cerrada" title="Hilos (vivos)">${icon("branch", { size: 12 })}${p.hilos.length} hilos${liveCount(p) ? ` · <b>${liveCount(p)} vivo${liveCount(p) > 1 ? "s" : ""}</b>` : ""}</span>
            ${ovSummary(p)}
            ${cost?.usd ? `<span class="pill cerrada" title="Costo equivalente a la API este mes (${cost.mensajes} mensajes, ${cost.sesiones} chats)">${icon("zap", { size: 12 })}${usd(cost.usd)}</span>` : ""}
            ${act.length ? `<span class="pill trabajando" title="Reservas activas">${icon("hand", { size: 12 })}${act.length} reservado</span>` : ""}
            ${st.length ? `<span class="pill cerrada" title="Reservas vencidas (más de 24 h)">${icon("clock", { size: 12 })}${st.length} vencida</span>` : ""}
            ${p.bloqueos.length ? `<span class="pill esperando">${icon("alert", { size: 12 })}${p.bloqueos.length} bloqueos</span>` : ""}
            ${p.inconsistencias.length ? `<span class="pill q">${icon("question", { size: 12 })}${p.inconsistencias.length} inconsist.</span>` : ""}
            ${over ? `<span class="pill necesita_input" title="Ficha o hilo sobre el límite de tamaño">${icon("alert", { size: 12 })}tamaño</span>` : ""}
            ${(p.historias ?? []).length ? `<span class="pill cerrada" title="${esc(p.historias.map((h) => `AB#${h.id} ${h.title ?? ""}`).join("\n"))}">${icon("ticket", { size: 12 })}${p.historias.length} US</span>` : ""}
            ${
              usCerradas(p).length
                ? `<span class="pill necesita_input" title="US vinculadas ya cerradas en Azure Boards: ${esc(
                    usCerradas(p)
                      .map((h) => `AB#${h.id}`)
                      .join(", "),
                  )}">${icon("ticket", { size: 12 })}${usCerradas(p).length} US cerrada${usCerradas(p).length > 1 ? "s" : ""}</span>`
                : ""
            }
            ${choquesDe(p).length ? `<span class="pill conflict" title="Chats del proyecto que chocan con otra sesión abierta">${icon("alert", { size: 12 })}${choquesDe(p).length} choque${choquesDe(p).length > 1 ? "s" : ""}</span>` : ""}
          </div>
          ${(p.etiquetas ?? []).length ? `<div class="pj-tags">${tagChips(p)}</div>` : ""}
          ${notasHtml(p, 2)}
          <div class="pj-hilos">${p.hilos
            .filter((h) => ovOf(h) !== "resuelto")
            .map(
              (h) =>
                `<span class="pj-h ${h.over ? "over" : ""} ov-${ovOf(h)}" data-pj="${esc(p.slug)}" data-tab="${esc(h.file)}" title="${esc(`${OV[ovOf(h)].label}: ${h.overview?.motivo ?? ""}`)}">${hiloDot(h)}${esc(h.name)}</span>`,
            )
            .join("")}</div>
        </div>
      </div>`;
      })
      .join("")
  );
}

/** Count pills per state (without "quieto" and "resuelto", which ask for nothing). @param {Project} p */
function ovSummary(p) {
  const c = p.overview?.conteo;
  if (!c) return "";
  return /** @type {const} */ (["te_espera", "trabajando", "revision", "aterrizando"])
    .filter((k) => c[k])
    .map(
      (k) =>
        `<span class="pill ${OV[k].cls}" title="Hilos: ${OV[k].label}">${icon(OV[k].ico, { size: 12 })}${c[k]} ${OV[k].label.toLowerCase()}</span>`,
    )
    .join("");
}

const CERRADO = new Set(["Closed", "Cerrado", "Done", "Removed", "Resolved"]);
/** @param {Project} p */
const usCerradas = (p) => (p.historias ?? []).filter((h) => CERRADO.has(h.state ?? ""));

/** Choques detectados solos: chats del proyecto que editan el mismo archivo o repo que otra sesión abierta. @param {Project} p */
function choquesHtml(p) {
  const cs = choquesDe(p);
  if (!cs.length)
    return `<div class="muted small pj-auto">${icon("check", { size: 12 })}Sin choques detectados entre sesiones abiertas.</div>`;
  return `<div class="pj-choques"><div class="small"><b>${icon("alert", { size: 12 })}Choques detectados</b> <span class="muted">(automático, últimas 12 h)</span></div>
    ${cs
      .map(
        (c) => `<div class="pj-choque ${c.nivel}">
      <div><span class="pill ${c.nivel === "archivo" ? "conflict" : "esperando"}">${c.nivel === "archivo" ? "mismo archivo" : "mismo repo"}</span>
        <span class="mono">${esc(c.nivel === "archivo" ? c.file : c.repo)}</span></div>
      ${c.sesiones
        .map(
          (
            s,
          ) => `<div class="small"><span class="dot ${s.alive ? s.state : "cerrada"}"></span><a href="${esc(s.open_url)}" data-chatpanel="${esc(s.session_id)}" title="Ver el chat aquí (Ctrl+clic: abrir en ${esc(L)})">${esc(s.title ?? s.session_id.slice(0, 8))}</a>
        ${c.nivel === "repo" ? `<span class="muted" title="${esc(s.archivos.join("\n"))}">· ${s.archivos.length} archivo${s.archivos.length > 1 ? "s" : ""}</span>` : ""}</div>`,
        )
        .join("")}
    </div>`,
      )
      .join("")}</div>`;
}

/** @param {Project | undefined} p @param {ProjectsPayload} data */
function detailHtml(p, data) {
  if (!p) return `<div class="empty">${icon("layers", { size: 32 })}Elige un proyecto.</div>`;
  const act = activeRes(p),
    st = staleRes(p);
  const tab = selTab === "ficha" || selTab === "historial" ? undefined : p.hilos.find((h) => h.file === selTab);
  /** @param {number} n @param {number} max */
  const sizeBar = (n, max) =>
    `<span class="pj-size ${n > max ? "over" : ""}" title="${n} / ${max} caracteres"><i style="width:${Math.min(100, (n / max) * 100)}%"></i></span>`;
  return `<div class="apv-head pj-head">
      <span class="pj-ico big">${icon("layers", { size: 18 })}</span>
      <div class="vname"><b>${esc(p.title)}</b><span class="mono muted">${esc(p.path)}</span></div><span class="spacer"></span>
      <button class="btn primary" data-copy="retomar" title="Abre un chat en ${esc(L)} con el prompt y lo envía (Shift+clic: solo copiar)">${icon("external")}Retomar proyecto</button>
      <button class="btn" data-copy="nuevo" title="Crea el hilo y, si quieres, abre su chat en ${esc(L)}">${icon("plus")}Nuevo hilo</button>
      <button class="btn" data-copy="consolidar" title="Abre la consolidación en ${esc(L)} (Shift+clic: solo copiar)">${icon("rotate")}Consolidar ficha</button>
      <button class="btn ghost" data-archivar="${p.archivado ? "0" : "1"}" title="${p.archivado ? "Volver a mostrarlo en la lista y en los avisos" : "Ocultarlo de la lista y silenciar sus avisos (no borra nada)"}">${icon(p.archivado ? "unarchive" : "archive")}${p.archivado ? "Desarchivar" : "Archivar"}</button>
    </div>
    ${settingsHtml(p)}
    ${tagsEditHtml(p, data.etiquetas)}
    <div class="pj-grid">
      <section class="pj-card ${act.length ? "hot" : ""}">
        <h4>${icon("hand", { size: 14 })}En curso / reservas</h4>
        ${
          p.reservas.length
            ? p.reservas
                .map(
                  (r) => `<div class="pj-res ${r.stale ? "stale" : ""}">
            <div><b>${esc(r.hilo || "—")}</b> · <span class="mono">${esc(r.target || r.raw)}</span>${r.motivo ? `<div class="muted">${esc(r.motivo)}</div>` : ""}
            <div class="muted small">${r.at ? `${esc(ago(r.at))}${r.stale ? " · <b>vencida</b>" : ""}` : "sin fecha válida · se trata como vencida"}</div></div>
            <button class="btn ghost danger" data-release="${esc(r.raw)}" title="Quitar esta reserva de la ficha">${icon("x")}Liberar</button>
          </div>`,
                )
                .join("")
            : `<div class="muted">Sin reservas manuales.</div>`
        }
        ${st.length ? `<div class="muted small">${st.length} vencida(s): libérala(s) o pide «Consolidar ficha».</div>` : ""}
        ${choquesHtml(p)}
      </section>
      <section class="pj-card pj-hiloscard pj-wide">
        <h4>${icon("branch", { size: 14 })}Hilos por estado</h4>
        ${threadsByState(
          p,
          (h) => `<div class="pj-hrow ${selTab === h.file ? "on" : ""}" data-tab="${esc(h.file)}">
            ${hiloDot(h)}<b>${esc(h.name)}</b>${ovPill(h)}<span class="muted small">${esc(h.estado)}</span><span class="spacer"></span>
            ${threadCost(p, h)}${escribaHtml(h)}${sizeBar(h.chars, data.limits.hilo)}
            ${
              ovOf(h) === "resuelto"
                ? `<button class="btn ghost icon" data-resolver="0" data-hilo="${esc(h.name)}" title="Reabrir este hilo">${icon("unarchive")}</button>`
                : `<button class="btn ghost icon" data-resolver="1" data-hilo="${esc(h.name)}" title="Marcar como resuelto (sale de la lista; se reabre solo si un chat suyo vuelve a trabajar)">${icon("checkAll")}</button>`
            }
            <button class="btn ghost icon" data-guardar="${esc(h.name)}" title="Guardar ahora: el escribano resume lo nuevo de sus chats sin esperar">${icon("rotate")}</button>            <button class="btn ghost icon" data-copyh="${esc(h.file)}" title="Seguir este hilo en un chat nuevo de ${esc(L)} (Shift+clic: solo copiar)">${icon("external")}</button>
            ${h.over ? `<button class="btn ghost icon" data-condense="${esc(h.file)}" title="Condensarlo en un chat nuevo de ${esc(L)} (Shift+clic: solo copiar)">${icon("minimize")}</button>` : ""}
            ${h.session_info?.open_url ? `<a class="btn ghost icon" href="${esc(h.session_info.open_url)}" data-chatpanel="${esc(h.session_info.session_id)}" title="Ver aquí el chat origen: ${esc(h.session_info.title ?? "")} (Ctrl+clic: abrir en ${esc(L)})">${icon("message")}</a>` : ""}
          </div>${(h.overview?.prs ?? []).length ? `<div class="pj-prs">${prChips(h)}</div>` : ""}`,
        )}
      </section>
      ${instructionsHtml(p, data)}
      ${costsHtml(p)}
      <section class="pj-card pj-wide">
        <h4>${icon("message", { size: 14 })}Chats del proyecto <span class="muted small">${p.sueltos ? `(todos los del índice · ${(p.chats ?? []).length})` : "(últimos 7 días)"}</span></h4>
        ${
          (p.chats ?? []).length
            ? `<div class="${p.sueltos ? "pj-chatlist" : ""}">${p.chats
                .filter((c, i) => p.sueltos || i < 8 || c.note || c.note_kind)
                .map(
                  (
                    c,
                  ) => `<div class="pj-hrow pj-chatrow" data-chatpanel="${esc(c.session_id)}" title="${c.resumen ? `${esc(c.resumen)} · ` : ""}Ver el chat aquí · ${esc(c.first_prompt)}">
            <span class="dot ${c.alive ? c.state : "cerrada"}"></span><b class="pj-ct">${esc(c.tema && c.tema !== "(sin resumir)" ? c.tema : (c.title ?? c.session_id.slice(0, 8)))}</b>
            <span class="muted small">${c.via === "asignada" ? `${icon("check", { size: 11 })}asignada · ` : ""}${p.sueltos ? esc(c.session_id.slice(0, 8)) : c.via_us ? `por AB#${c.via_us}` : c.hilo ? `hilo ${esc(c.hilo)}` : "sin hilo"} ·${c.alive ? esc(STATE_LABEL[c.state] ?? c.state) : esc(ago(c.last_activity))}</span><span class="spacer"></span>
            ${c.open_url ? `<a class="btn ghost icon" href="${esc(c.open_url)}" data-vsonly title="Abrir en ${esc(L)}">${icon("external")}</a>` : ""}
          </div>${c.note || c.note_kind ? notaLinea(c, "pj-chatnote") : ""}`,
                )
                .join("")}</div>`
            : `<div class="muted">Ningún chat está en este proyecto. Asígnalos desde la Bandeja (barra «Proyecto» de cada sesión) o usa «Retomar proyecto».</div>`
        }
      </section>
      ${historiasCard(p)}
      <section class="pj-card">
        <h4>${icon("alert", { size: 14 })}Bloqueos</h4>
        ${p.bloqueos.length ? `<ol>${p.bloqueos.map((b) => `<li>${renderInline(b)}</li>`).join("")}</ol>` : `<div class="muted">Sin bloqueos.</div>`}
      </section>
      <section class="pj-card">
        <h4>${icon("flag", { size: 14 })}Próximos pasos</h4>
        ${p.proximos.length ? `<ol class="pj-pasos">${p.proximos.map((b, i) => `<li><span>${renderInline(b)}</span><button class="btn ghost icon pj-play" data-paso="${i}" title="Arrancar este paso como hilo nuevo (nombre y objetivo ya puestos; puedes cambiarlos)">${icon("send", { size: 13 })}</button></li>`).join("")}</ol>` : `<div class="muted">—</div>`}
      </section>
    </div>
    <div class="pj-tabs">
      <button class="chipfilter ${selTab === "ficha" ? "on" : ""}" data-tab="ficha">${icon("note", { size: 13 })}Ficha ${sizeBar(p.ficha_chars, data.limits.ficha)}</button>
      ${p.hilos.map((h) => `<button class="chipfilter ${selTab === h.file ? "on" : ""}" data-tab="${esc(h.file)}">${hiloDot(h)}${esc(h.name)}</button>`).join("")}
      ${CFG.historial ? `<button class="chipfilter pj-histchip ${selTab === "historial" ? "on" : ""}" data-tab="historial" title="Quién cambió qué y cuándo (git de flujos/)">${icon("clock", { size: 13 })}Historial</button>` : ""}
    </div>
    ${
      tab?.exists
        ? `<div class="pj-tabbar"><span class="muted small">hilos/${esc(tab.file)} · ${tab.chars} caracteres${tab.mtime ? ` · modificado ${esc(ago(tab.mtime))}` : ""}</span><span class="spacer"></span>
      <button class="btn" data-edith="${esc(tab.file)}" title="Editar el texto del hilo">${icon("pencil")}Editar</button>
      ${CFG.historial ? `<button class="btn" data-histh="${esc(tab.file)}" title="Cambios de este hilo (con diff y restaurar)">${icon("clock")}Historial</button>` : ""}
      <button class="btn" data-moveh="${esc(tab.file)}" title="Mover este hilo a otro proyecto">${icon("layers")}Mover</button>
      <button class="btn danger" data-sacarh="${esc(tab.file)}" title="Sacar el hilo del proyecto (queda en .archivo, recuperable)">${icon("archive")}Sacar</button></div>`
        : ""
    }
    ${
      selTab === "historial"
        ? `<div class="pj-hist" id="pjhist"></div>`
        : `<article class="prose pj-prose" data-texto>${proseHtml(p, tab)}</article>`
    }`;
}
/** Threads grouped by state; the resolved ones are folded at the end. @param {Project} p @param {(h: Hilo) => string} row paints each thread */
function threadsByState(p, row) {
  if (!p.hilos.length)
    return `<div class="muted">Sin hilos. Crea uno con «Nuevo hilo» o arranca un próximo paso con ${icon("send", { size: 12 })}.</div>`;
  return OV_ORDER.map((k) => {
    const hs = p.hilos.filter((h) => ovOf(h) === k);
    if (!hs.length) return "";
    if (k === "resuelto")
      return `<div class="pj-ovgroup"><button class="pj-ovhead linklike" data-verres>${icon("chevron", { size: 11 })}${OV[k].label} · ${hs.length}</button>${showResolved ? hs.map(row).join("") : ""}</div>`;
    return `<div class="pj-ovgroup"><div class="pj-ovhead"><span class="pill ${OV[k].cls}">${icon(OV[k].ico, { size: 11 })}${OV[k].label}</span><span class="muted small">${hs.length}</span></div>${hs.map(row).join("")}</div>`;
  }).join("");
}

/** @param {Project} p @param {Hilo} h */
function threadCost(p, h) {
  const x = costOf(p)?.por_hilo[h.name];
  return x?.usd
    ? `<span class="pj-esc" title="Este mes: ${x.mensajes} mensajes en ${x.sesiones} chat(s)${x.usd_por_mensaje ? ` · ${usd(x.usd_por_mensaje)} por mensaje` : ""}">${usd(x.usd)}</span>`
    : "";
}

/** The month's usage: cost equivalent to the API per project and thread (src/activity/costs.mjs). @param {Project} p */
function costsHtml(p) {
  const c = costOf(p);
  const threads = Object.entries(c?.por_hilo ?? {}).sort((a, b) => b[1].usd - a[1].usd);
  return `<section class="pj-card">
    <h4>${icon("zap", { size: 14 })}Uso del mes <span class="muted small">${esc(COSTS?.mes ?? "")} · equivalente API</span></h4>
    ${
      !COSTS
        ? `<div class="muted">Calculando…</div>`
        : !c
          ? `<div class="muted">Sin uso este mes en los chats del proyecto.</div>`
          : `
      <div class="pj-cost"><b>${usd(c.usd)}</b><span class="muted small">${c.mensajes} mensajes · ${c.sesiones} chats${c.usd_por_mensaje ? ` · ${usd(c.usd_por_mensaje)} por mensaje` : ""}</span></div>
      ${c.recache_usd ? `<div class="muted small" title="Contexto reescrito tras pausas de más de una hora">Re-caché tras pausas: ${usd(c.recache_usd)}</div>` : ""}
      ${threads.map(([n, x]) => `<div class="pj-hrow"><span>${esc(n)}</span><span class="spacer"></span><span class="muted small">${x.mensajes} msj</span><b>${usd(x.usd)}</b></div>`).join("")}
      ${c.sin_hilo_usd ? `<div class="pj-hrow"><span><i>sin hilo</i></span><span class="spacer"></span><b>${usd(c.sin_hilo_usd)}</b></div>` : ""}`
    }
  </section>`;
}

/** The project's instructions (instrucciones.md): fixed rules, apart from the card's state. @param {Project} p @param {ProjectsPayload} data */
function instructionsHtml(p, data) {
  const i = p.instrucciones;
  const max = data.limits.instrucciones ?? 16000;
  return `<section class="pj-card">
    <h4>${icon("shield", { size: 14 })}Instrucciones del proyecto</h4>
    ${
      i.exists
        ? `<div class="muted small">${i.chars.toLocaleString(LOCALE)} / ${max.toLocaleString(LOCALE)} caracteres${i.mtime ? ` · ${esc(ago(i.mtime))}` : ""}${i.over ? " · <b>sobre el límite</b>" : ""}</div>
      <div class="muted small">Los prompts de chats nuevos del proyecto las citan.</div>`
        : `<div class="muted small">Sin instrucciones. Se llenan solas con las reglas que digas en los chats («siempre…», «no toques…»); para partir ya, pulsa Escribir y luego «Proponer».</div>`
    }
    <div><button class="btn" data-insedit>${icon("pencil")}${i.exists ? "Editar" : "Escribir instrucciones"}</button></div>
  </section>`;
}

/** Alerts and default profile of the project (proyecto.json). @param {Project} p */
function settingsHtml(p) {
  const modes = [
    ["normal", "Avisos: como los del navegador"],
    ["turnos", "Avisos: también cada vez que un chat termina"],
    ["solo_input", "Avisos: solo cuando te necesita"],
  ];
  return `<div class="pj-ajustes">
    <label title="Qué avisos del navegador dan los chats de este proyecto">${icon("bell", { size: 13 })}<select class="input" data-ajuste="avisos">${modes.map(([v, t]) => `<option value="${v}" ${(p.avisos ?? "normal") === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
    <label title="Modelo y esfuerzo que se sugieren para los chats nuevos de este proyecto">${icon("sparkles", { size: 13 })}<select class="input" data-ajuste="perfil"><option value="">Perfil: según cada mensaje</option>${PROFILES.map((x) => `<option value="${esc(x.id)}" ${p.perfil === x.id ? "selected" : ""}>Perfil: ${esc(x.name)}</option>`).join("")}</select></label>
  </div>`;
}
/** @param {Project} p @param {Hilo | undefined} tab */
function proseHtml(p, tab) {
  if (tab && !tab.exists) return renderMarkdown(`_No existe hilos/${tab.file}._`, { resolve: () => null });
  const t = tab ? textoCache(p.slug, tab.file, tab.mtime) : textoCache(p.slug, "", p.ficha_mtime);
  return t === null ? `<p class="muted">Cargando…</p>` : renderMarkdown(t, { resolve: () => null });
}
/** @param {Hilo} h */
function escribaHtml(h) {
  const e = h.escriba;
  if (!e?.on) return "";
  if (e.running) return `<span class="pj-esc run" title="El escribano está resumiendo este hilo">guardando…</span>`;
  if (e.error) return `<span class="pj-esc err" title="${esc(e.error)}">error al guardar</span>`;
  const cost = e.passes ? ` · ${e.passes} pasada${e.passes > 1 ? "s" : ""}, US$ ${e.cost_usd.toFixed(4)}` : "";
  if (e.pending_kb > 0)
    return `<span class="pj-esc pend" title="Lo nuevo de sus chats aún no está en el hilo (se guarda tras 60 s sin actividad)${cost}">${e.forced ? "en cola" : `pendiente ${e.pending_kb} KB`}</span>`;
  if (e.last_run)
    return `<span class="pj-esc ok" title="Hilo al día con sus chats${cost}">guardado ${esc(ago(e.last_run))}</span>`;
  return e.sessions
    ? `<span class="pj-esc ok" title="Sin novedades desde que se encendió el escribano">al día</span>`
    : "";
}
/** @param {string} s */
const renderInline = (s) => renderMarkdown(s, { resolve: () => null }).replace(/^<p>|<\/p>\s*$/g, "");

/** @param {HTMLElement} host @param {SessionRow[]} rows @param {ProyectosCtx} ctx */
export function proyectos(host, rows, ctx) {
  ctx.setOrder?.([]);
  if (!host.querySelector(".pj-view")) {
    host.innerHTML = `<div class="bandeja files-view pj-view"><div class="list" id="pjlist"></div><div class="detail" id="pjdetail"></div></div>`;
  }
  const rerender = () => {
    if (host.dataset.layout === "proyectos") proyectos(host, rows, ctx);
  };
  load().then((changed) => {
    if (changed) rerender();
  });
  const listEl = /** @type {HTMLElement | null} */ (host.querySelector("#pjlist")),
    detEl = /** @type {HTMLElement | null} */ (host.querySelector("#pjdetail"));
  if (!listEl || !detEl) return; // the markup above always creates both
  loadCosts().then((changed) => {
    if (!changed) return;
    listEl.dataset.sig = "";
    detEl.dataset.sig = "";
    rerender();
  });
  if (!DATA) {
    listEl.innerHTML = `<div class="empty">${error ? esc(error) : "Cargando proyectos…"}</div>`;
    return;
  }
  const projects = DATA.projects;
  if (!selProj || !projects.some((p) => p.slug === selProj))
    selProj = (projects.find((p) => !p.archivado) ?? projects[0])?.slug ?? null;
  const p = projects.find((x) => x.slug === selProj);
  if (p && selTab !== "ficha" && selTab !== "historial" && !p.hilos.some((h) => h.file === selTab)) selTab = "ficha";

  /** @param {Project | undefined} x */
  const metaSig = (x) => [
    x?.archivado,
    x?.avisos,
    x?.perfil,
    x?.instrucciones.mtime,
    x?.overview,
    (x?.hilos ?? []).map((h) => [
      h.overview?.estado,
      h.overview?.motivo,
      (h.overview?.prs ?? []).map((q) => q.state?.key),
    ]),
    x ? costOf(x) : null,
    showResolved,
    showArchived,
    x?.etiquetas,
    (x?.historias ?? []).map((h) => [h.id, h.state, h.title]),
    (x?.us_detectadas ?? []).map((h) => [h.id, h.title]),
    x ? choquesDe(x).map((c) => [c.nivel, c.repo, c.file, c.sesiones.length]) : null,
    (x?.chats ?? []).map((c) => [c.session_id, c.hilo, c.via]),
  ];
  const lsig = JSON.stringify([
    selProj,
    [...tagOn],
    DATA.etiquetas,
    projects.map((x) => [
      metaSig(x),
      x.slug,
      x.ficha_mtime,
      x.estado,
      x.reservas.map((r) => [r.raw, r.stale]),
      x.hilos.map((h) => [h.file, h.chars, h.session_info?.state, h.session_info?.alive, h.escriba]),
      (x.chats ?? []).map((c) => [c.session_id, c.state, c.alive, c.note, c.note_kind]),
    ]),
  ]);
  if (listEl.dataset.sig !== lsig) {
    const sc = listEl.scrollTop;
    listEl.dataset.sig = lsig;
    listEl.innerHTML = listHtml(projects, DATA);
    listEl.scrollTop = sc;
  }
  const dsig = JSON.stringify([
    metaSig(p),
    DATA.etiquetas,
    selProj,
    selTab,
    histFile,
    p?.ficha_mtime,
    p?.reservas.map((r) => [r.raw, r.stale]),
    p?.hilos.map((h) => [h.file, h.mtime, h.session_info?.state, h.session_info?.alive, h.escriba]),
    (p?.chats ?? []).map((c) => [c.session_id, c.state, c.alive, c.last_activity, c.note, c.note_kind]),
  ]);
  if (detEl.dataset.sig !== dsig) {
    const sc = detEl.scrollTop;
    detEl.dataset.sig = dsig;
    detEl.innerHTML = detailHtml(p, DATA);
    detEl.scrollTop = sc;
    const hist = /** @type {HTMLElement | null} */ (detEl.querySelector("#pjhist"));
    if (hist && p)
      mountHistorial(hist, p.slug, histFile, async () => {
        await load(true);
        rerender();
      });
  }
  // Texto pedido al abrir: si no estaba en cache, se carga y se pinta solo el artículo (sin repintar todo el detalle).
  const art = /** @type {HTMLElement | null} */ (detEl.querySelector("[data-texto]"));
  if (art && p && (art.textContent ?? "").trim() === "Cargando…") {
    const tab = selTab === "ficha" ? undefined : p.hilos.find((h) => h.file === selTab);
    const want = [p.slug, tab?.file ?? "", tab ? tab.mtime : p.ficha_mtime];
    if (art.dataset.want !== want.join("|")) {
      art.dataset.want = want.join("|");
      cargarTexto(p.slug, tab?.file ?? "", tab ? tab.mtime : p.ficha_mtime).then(() => {
        if (art.isConnected && art.dataset.want === want.join("|")) art.innerHTML = proseHtml(p, tab);
      });
    }
  }
  wireMeta(
    detEl,
    () => DATA?.projects.find((x) => x.slug === selProj),
    async () => {
      await load(true);
      rerender();
    },
  );
  if (!detEl.dataset.histwired) {
    detEl.dataset.histwired = "1";
    detEl.addEventListener("historial-todo", () => {
      histFile = null;
      detEl.dataset.sig = "";
      proyectos(host, rows, ctx);
    });
  }

  host.onclick = async (e) => {
    const tgt = /** @type {Tgt} */ (e.target);
    // Chats: se abren en el panel lateral; Ctrl/Shift+clic o el boton de VS Code los abren alla.
    const chp = tgt.closest("[data-chatpanel]");
    if (chp && !tgt.closest("[data-vsonly]") && !(e.ctrlKey || e.metaKey || e.shiftKey) && ctx.openChat) {
      e.preventDefault();
      ctx.openChat(chp.dataset.chatpanel ?? "");
      return;
    }
    const tabEl = tgt.closest("[data-tab]");
    const pjEl = tgt.closest("[data-pj]");
    const gd = tgt.closest("[data-guardar]");
    const cp = tgt.closest("[data-copy]"),
      cph = tgt.closest("[data-copyh]"),
      cnd = tgt.closest("[data-condense]"),
      rel = tgt.closest("[data-release]");
    const cur = projects.find((x) => x.slug === selProj);
    const edh = tgt.closest("[data-edith]"),
      mvh = tgt.closest("[data-moveh]"),
      sch = tgt.closest("[data-sacarh]"),
      hsh = tgt.closest("[data-histh]");
    /** @param {HTMLElement} el @param {string} attr */
    const hiloOf = (el, attr) => cur?.hilos.find((x) => x.file === el.dataset[attr]);
    const refresh = async () => {
      await load(true);
      rerender();
    };
    if (edh && cur && DATA) {
      const h = hiloOf(edh, "edith");
      if (!h) return;
      const text = textoCache(cur.slug, h.file, h.mtime) ?? (await cargarTexto(cur.slug, h.file, h.mtime));
      if (text === null) {
        toast("No se pudo leer el hilo", "alert");
        return;
      }
      editarHilo(DATA, cur, { ...h, markdown: text }, refresh);
      return;
    }
    if (mvh && cur && DATA) {
      const h = hiloOf(mvh, "moveh");
      if (h)
        moverHilo(DATA, cur, h, async (dest) => {
          selProj = dest;
          selTab = h.file;
          await refresh();
        });
      return;
    }
    if (sch && cur) {
      const h = hiloOf(sch, "sacarh");
      if (h)
        sacarHilo(cur, h, async () => {
          if (selTab === h.file) selTab = "ficha";
          await refresh();
        });
      return;
    }
    if (hsh && cur) {
      histFile = `${cur.slug}/hilos/${hsh.dataset.histh}`;
      selTab = "historial";
      rerender();
      return;
    }
    if (tgt.closest("#pjhist")) return;
    if (tgt.closest("[data-verarch]")) {
      showArchived = !showArchived;
      listEl.dataset.sig = "";
      rerender();
      return;
    }
    if (tgt.closest("[data-verres]")) {
      showResolved = !showResolved;
      rerender();
      return;
    }
    const rs = tgt.closest("[data-resolver]");
    if (rs && cur) {
      const r = await api("/api/flujos/hilo/estado", {
        project: cur.slug,
        hilo: rs.dataset.hilo,
        resuelto: rs.dataset.resolver === "1",
      });
      toast(
        r.ok
          ? r.resuelto
            ? `Hilo ${rs.dataset.hilo} resuelto`
            : `Hilo ${rs.dataset.hilo} reabierto`
          : `No se pudo (${r.reason ?? "error"})`,
        r.ok ? "check" : "alert",
      );
      await refresh();
      return;
    }
    const ar = tgt.closest("[data-archivar]");
    if (ar && cur) {
      const on = ar.dataset.archivar === "1";
      if (
        on &&
        !window.confirm(
          `¿Archivar ${cur.slug}? Sale de la lista y sus chats dejan de avisar. No se borra nada; se desarchiva desde «Archivados».`,
        )
      )
        return;
      const r = await api("/api/flujos/ajustes", { project: cur.slug, archivado: on });
      toast(
        r.ok ? (on ? "Proyecto archivado" : "Proyecto desarchivado") : `No se pudo (${r.reason ?? "error"})`,
        r.ok ? "check" : "alert",
      );
      if (on && !showArchived) selProj = null;
      await refresh();
      return;
    }
    const ins = tgt.closest("[data-insedit]");
    if (ins && cur) {
      const text = cur.instrucciones.exists
        ? await cargarTexto(cur.slug, "@instrucciones", cur.instrucciones.mtime)
        : "";
      if (text === null) {
        toast("No se pudieron leer las instrucciones", "alert");
        return;
      }
      editInstructions(cur, text, refresh);
      return;
    }
    const ps = tgt.closest("[data-paso]");
    if (ps && cur) {
      const step = plain(String(cur.proximos[Number(ps.dataset.paso)] ?? "").replace(/\*\*|`/g, ""));
      let name = threadName(step);
      if (cur.hilos.some((h) => h.name === name)) name = `${name}-2`.slice(0, 60);
      nuevoHilo(
        cur,
        async (file) => {
          selTab = file;
          await refresh();
        },
        { name, goal: step.slice(0, 400) },
      );
      return;
    }
    const tf = tgt.closest("[data-tagfilter]");
    if (tf) {
      const t = tf.dataset.tagfilter ?? "";
      if (tagOn.has(t)) tagOn.delete(t);
      else tagOn.add(t);
      rerender();
      return;
    }
    if (tgt.closest("[data-tagclear]")) {
      tagOn.clear();
      rerender();
      return;
    }
    if (tgt.closest("[data-tagfold]")) {
      toggleTemas();
      listEl.dataset.sig = "";
      rerender();
      return;
    }
    if (metaClick(e, cur, refresh)) return;
    if (tgt.closest("[data-newproj]")) {
      nuevoProyecto(DATA, async (slug) => {
        selProj = slug;
        selTab = "ficha";
        await load(true);
        rerender();
      });
      return;
    }
    if (cp && cur) {
      const k = cp.dataset.copy;
      if (k === "nuevo")
        nuevoHilo(cur, async (file) => {
          selTab = file;
          await load(true);
          rerender();
        });
      else if (k === "retomar" || k === "consolidar")
        copy(prompts[k](cur), k === "retomar" ? "Retomar" : "Consolidar", e.shiftKey, { profileId: cur.perfil });
      return;
    }
    if (cph && cur) {
      const h = cur.hilos.find((x) => x.file === cph.dataset.copyh);
      if (h) copy(prompts.hilo(cur, h), `Hilo ${h.name}`, e.shiftKey, { profileId: cur.perfil });
      return;
    }
    if (cnd && cur) {
      const h = cur.hilos.find((x) => x.file === cnd.dataset.condense);
      if (h) copy(prompts.condensar(cur, h), `Condensar ${h.name}`, e.shiftKey);
      return;
    }
    if (gd && cur) {
      const r = await api("/api/escriba/ahora", { project: cur.slug, hilo: gd.dataset.guardar });
      toast(
        r.ok
          ? r.sessions
            ? `Escribano en cola para ${gd.dataset.guardar}`
            : "Este hilo no tiene chats que resumir todavía"
          : "No se pudo encolar",
        r.ok ? "check" : "alert",
      );
      setTimeout(async () => {
        await load(true);
        rerender();
      }, 1500);
      return;
    }
    if (rel && cur) {
      if (!window.confirm(`¿Quitar esta reserva de la ficha de ${cur.slug}?\n\n${rel.dataset.release}`)) return;
      const r = await api("/api/flujos/liberar", { project: cur.slug, line: rel.dataset.release });
      toast(
        r.ok ? "Reserva liberada" : `No se pudo liberar (${r.reason ?? r.error ?? "error"})`,
        r.ok ? "check" : "alert",
      );
      await load(true);
      rerender();
      return;
    }
    if (tgt.closest("a")) return;
    if (pjEl) {
      selProj = pjEl.dataset.pj ?? null;
      selTab = tabEl ? (tabEl.dataset.tab ?? "ficha") : "ficha";
      histFile = null;
      rerender();
      return;
    }
    if (tabEl) {
      selTab = tabEl.dataset.tab ?? "ficha";
      if (selTab === "historial") histFile = null;
      rerender();
    }
  };
  host.onchange = async (e) => {
    const sel = /** @type {HTMLSelectElement | null} */ (/** @type {Tgt} */ (e.target).closest("[data-ajuste]"));
    const cur = projects.find((x) => x.slug === selProj);
    if (!sel || !cur) return;
    const key = sel.dataset.ajuste ?? "";
    const value = sel.value || null;
    const r = await api("/api/flujos/ajustes", {
      project: cur.slug,
      [key]: key === "avisos" ? (value ?? "normal") : value,
    });
    toast(r.ok ? "Ajuste guardado" : `No se pudo (${r.reason ?? "error"})`, r.ok ? "check" : "alert");
    await load(true);
    rerender();
  };
}
