// Phone panel (/m), built from scratch. Made for one hand and for the question "who needs me and what do I do?".
//   Inicio    the "Jefe" at the top when the PC has it on (write what you want: project and thread, then a new session),
//             what needs you, with the action on the same card (approve, reject, choose, quick reply);
//             below it what is working and what waits for your turn.
//   Chats     every session, with a filter; tapping one opens the conversation like a messaging app.
//   Proyectos status, next steps (play starts one), threads, chats and the card.
//   +         a new session with the panel CLI (it runs on the PC).  search: every conversation.
//   ...       VS Code (status, bring to front, restart), refresh and the full version.
// Routes by hash: #chats, #proyectos, #s=<id>, #p=<slug>[&t=pasos|hilos|chats|ficha], #h=<slug>&f=<thread.md>, #nueva,
// #buscar[&q=]. It shares no interface code with the desktop panel: only the API, the prompt texts, the profiles and
// the Markdown renderer.
import { CFG } from "./config.js";
import { describe, engineFor, jefeReason, launchOption, launchTasks } from "./jefe.js";
import { renderMarkdown } from "./markdown.js";
import { PROFILES, profile, suggestProfile } from "./profiles.js";
import { prompts } from "./prompts.js";
import { threadName } from "./thread-name.js";
import { token } from "./token.js"; // the fetch wrapper that sends the current token (renewed if the panel restarted)

/** @typedef {import("./api-types.js").SessionRow} SessionRow */
/** @typedef {import("./api-types.js").SessionsPayload} SessionsPayload */
/** @typedef {import("./api-types.js").PendingItem} PendingItem */
/** @typedef {import("./api-types.js").PendingPayload} PendingPayload */
/** @typedef {import("./api-types.js").PendingRequest} PendingRequest */
/** @typedef {import("./api-types.js").PendingDetail} PendingDetail */
/** @typedef {import("./api-types.js").PendingQuestion} PendingQuestion */
/** @typedef {import("./api-types.js").SessionDetail} SessionDetail */
/** @typedef {import("./api-types.js").SearchPayload} SearchPayload */
/** @typedef {import("./api-types.js").SearchResult} SearchResult */
/** @typedef {import("./api-types.js").VsState} VsState */
/** @typedef {import("./api-types.js").VsActionReply} VsActionReply */
/** @typedef {import("./api-types.js").NewSessionReply} NewSessionReply */
/** @typedef {import("./api-types.js").PanelFailure} PanelFailure */
/** @typedef {import("./project-types.js").Project} Project */
/** @typedef {import("./project-types.js").Hilo} Hilo */
/** @typedef {import("./project-types.js").ProjectsPayload} ProjectsPayload */
/** @typedef {import("./project-types.js").TextoReply} TextReply */
/** What a POST route answers, as far as this page reads it. @typedef {{ ok?: boolean, reason?: string, error?: string, texto?: string }} PostReply */
/** What a thing that needs you is: a pending request, a session in `necesita_input`, or one that ended asking. @typedef {{ type: "pending", p: PendingItem, s: SessionRow | undefined } | { type: "input" | "question", s: SessionRow }} Need */
/** @typedef {{ v: "home" } | { v: "chats" } | { v: "projects" } | { v: "new" } | { v: "chat", id: string } | { v: "thread", slug: string, f: string } | { v: "project", slug: string, t: string } | { v: "search", q: string }} Route */
/** @typedef {{ q: string, days: string, res: SearchResult[] | null, loading: boolean }} SearchState */
/** What a title needs of a session or of a pending item. @typedef {{ custom_title?: string | null, title?: string | null, auto_title?: string | null, first_prompt?: string | null, session_id?: string }} Titled */
/** The form that starts a session: its controls by name. @typedef {HTMLFormElement & { model: HTMLSelectElement, effort: HTMLSelectElement }} NewForm */

// ---------- helpers ----------
/**
 * The element of the phone page with this selector (mobile.html always has the ones asked for here).
 * @template {HTMLElement} [T=HTMLElement]
 * @param {string} sel
 * @param {ParentNode} [root]
 * @returns {T}
 */
const $ = (sel, root = document) => /** @type {T} */ (root.querySelector(sel));
/** @type {Record<string, string>} */
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** HTML-escapes a value: every dynamic value that goes into a template passes through here. @param {unknown} s */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
/** @param {unknown} s */
const plain = (s) =>
  String(s ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*_`>|~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** @param {unknown} t */
const md = (t) => `<div class="md">${renderMarkdown(t, { headingOffset: 2 })}</div>`;
/** Markdown of one line, without its paragraph. @param {unknown} t */
const mdLine = (t) => renderMarkdown(t).replace(/^<p>|<\/p>\s*$/g, "");
/** @param {string} p */
const viewUrl = (p) => `/ver/${String(p).replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/")}`;
/** @param {string | null | undefined} iso */
const time = (iso) => (iso ? Date.parse(iso) || 0 : 0);
const store = {
  /** @param {string} k */
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  /** @param {string} k @param {string} v */
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* no storage */
    }
  },
};
/** @param {string | null | undefined} iso */
function ago(iso) {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 45) return "ahora";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
/** @type {Record<string, string>} */
const ICONS = {
  chev: `<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>`,
  play: `<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z" fill="currentColor" stroke="none"/></svg>`,
  check: `<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  x: `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  open: `<svg viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6"/></svg>`,
  monitor: `<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>`,
  restart: `<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.6M20 4v4.6h-4.6M20 12a8 8 0 0 1-13.7 5.7L4 15.4M4 20v-4.6h4.6"/></svg>`,
  desktop: `<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M3 13h18"/></svg>`,
  file: `<svg viewBox="0 0 24 24"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></svg>`,
  info: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>`,
  search: `<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>`,
};

/** @type {ReturnType<typeof setTimeout> | undefined} */
let toastTimer;
/** @param {string} msg @param {number} [ms] */
function toast(msg, ms = 2800) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, ms);
}
/** @param {boolean} ok */
function online(ok) {
  $("#offline").hidden = ok;
}
/**
 * GET a JSON route (a 401 means the pairing was lost: the page reloads into the "not paired" notice).
 * @template T
 * @param {string} url
 * @returns {Promise<T>}
 */
async function getJ(url) {
  try {
    const r = await fetch(url, { cache: "no-store" });
    if (r.status === 401) location.reload();
    const j = await r.json();
    online(true);
    return j;
  } catch (e) {
    online(false);
    throw e;
  }
}
/**
 * POST a JSON body with the write token; a network failure or a reply that is not JSON answers { ok: false, reason }.
 * @param {string} url
 * @param {Record<string, unknown>} [body]
 * @returns {Promise<PostReply>}
 */
const post = (url, body) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-monitor-token": token() },
    body: JSON.stringify(body ?? {}),
  })
    .then((r) => r.json())
    .catch(() => ({ ok: false, reason: "red" }));

/** The words for the reasons the routes answer (the server's `reason` is a code). @type {Record<string, string>} */
const REASONS = {
  title_mismatch: "VS Code estaba mostrando otra pestaña",
  no_vscode: "VS Code no quedó al frente en el PC",
  not_open: "la sesión ya no está abierta",
  focus_lost: "otra ventana del PC tomó el foco",
  not_confirmed: "VS Code no registró el mensaje",
  no_dialog: "no vi la pregunta en VS Code",
  no_button: "no encontré esa opción",
  not_applied: "la pregunta sigue abierta",
  red: "sin conexión con el PC",
  keyboard_off: "el envío por teclado está apagado",
  cli_desactivado: "las sesiones con CLI están desactivadas en el PC",
};
/** @param {PostReply} r */
const reasonText = (r) => REASONS[r?.reason ?? ""] ?? r?.error ?? r?.reason ?? "error";

// ---------- model ----------
/** @type {Record<string, string>} */
const STATE_LABEL = {
  necesita_input: "Te necesita",
  esperando: "Tu turno",
  trabajando: "Trabajando",
  en_pausa: "En pausa",
  vacia: "Sin uso",
  cerrada: "Cerrada",
};
/** @param {Titled | undefined} s */
const titleOf = (s) =>
  s?.custom_title ||
  s?.title ||
  s?.auto_title ||
  plain(s?.first_prompt).slice(0, 60) ||
  s?.session_id?.slice(0, 8) ||
  "Sesión";
/** @param {SessionRow | undefined} s */
const repoOf = (s) => s?.repos?.[0] ?? s?.workspace ?? "";
/** A session this page can write to: a panel-owned one, or a live VS Code one. @param {SessionRow | undefined} s */
const canWrite = (s) => s?.motor === "panel" || (!!s?.pid && s?.entrypoint === "claude-vscode");
const QUICK_REPLIES = ["Sí, dale", "Sigue", "No, espera", "Explícame más corto"];

const S = {
  /** @type {SessionRow[]} */
  all: [],
  /** @type {SessionRow[]} */
  sessions: [],
  /** @type {PendingItem[]} */
  pend: [],
  /** @type {ProjectsPayload | null} */
  projects: null,
  sig: "",
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  timer: undefined,
  /** How many exchanges of each chat are loaded. @type {Record<string, number>} */
  turns: {},
  /** Tool lists unfolded in the chat. @type {Set<string>} */
  open: new Set(),
  filter: "",
  showAll: false,
  /** @type {SearchState} */
  search: { q: "", days: "7", res: null, loading: false },
};
let route = readRoute();

async function loadSessions() {
  const [j, p] = await Promise.all([
    getJ("/api/sesiones?hours=48"),
    getJ("/api/pendientes").catch(() => ({ pendientes: [] })),
  ]);
  S.all = /** @type {SessionsPayload} */ (j).sessions ?? [];
  // Out: archived, incognito, empty ones and the calls without an interface (scribe: claude -p of another process).
  S.sessions = S.all.filter(
    (s) => !s.archived && !s.incognito && s.state !== "vacia" && !(s.entrypoint === "sdk-cli" && s.motor === "otro"),
  );
  S.pend = /** @type {PendingPayload} */ (p).pendientes ?? [];
}
async function loadProjects() {
  S.projects = await getJ("/api/flujos");
}
/** @param {string | undefined} id */
const sessionById = (id) => S.sessions.find((s) => s.session_id === id) ?? S.all.find((s) => s.session_id === id);

/**
 * What needs you: pending permissions or questions, plus sessions that ended with a question for you.
 * @returns {Need[]}
 */
function needsYou() {
  /** @type {Need[]} */
  const out = S.pend.map((p) => ({ type: "pending", p, s: sessionById(p.session_id) }));
  const already = new Set(S.pend.map((p) => p.session_id));
  for (const s of S.sessions) {
    if (already.has(s.session_id) || s.state === "cerrada") continue;
    if (s.state === "necesita_input") out.push({ type: "input", s });
    else if (s.state === "esperando" && s.asks_question) out.push({ type: "question", s });
  }
  return out.sort((a, b) => time(b.s?.last_activity) - time(a.s?.last_activity));
}

// ---------- navigation ----------
/** @returns {Route} */
function readRoute() {
  const h = new URLSearchParams(location.hash.slice(1));
  const s = h.get("s");
  if (s) return { v: "chat", id: s };
  const th = h.get("h");
  if (th) return { v: "thread", slug: th, f: h.get("f") ?? "" };
  const p = h.get("p");
  if (p) return { v: "project", slug: p, t: h.get("t") || "pasos" };
  if (h.has("buscar")) return { v: "search", q: h.get("q") ?? "" };
  const v = location.hash.slice(1);
  if (v === "chats") return { v: "chats" };
  if (v === "proyectos") return { v: "projects" };
  if (v === "nueva") return { v: "new" };
  return { v: "home" };
}
/** The bottom tab that holds each view. @type {Record<Route["v"], string>} */
const TAB = {
  home: "inicio",
  chats: "chats",
  chat: "chats",
  search: "chats",
  projects: "proyectos",
  project: "proyectos",
  thread: "proyectos",
  new: "inicio",
};
/** The views that are the first one of their tab. @type {Set<Route["v"]>} */
const TAB_ROOT = new Set(["home", "chats", "projects"]);
/** @param {string} hash @param {{ replace?: boolean }} [opts] */
function go(hash, { replace = false } = {}) {
  const url = hash ? `#${hash}` : location.pathname;
  if (replace) history.replaceState({ inside: history.state?.inside ?? false }, "", url);
  else history.pushState({ inside: true }, "", url);
  route = readRoute();
  S.sig = "";
  window.scrollTo(0, 0);
  chatChanged();
  refresh(true);
}
window.addEventListener("popstate", () => {
  route = readRoute();
  S.sig = "";
  refresh(true);
});
window.addEventListener("hashchange", () => {
  const r = readRoute();
  if (JSON.stringify(r) !== JSON.stringify(route)) {
    route = r;
    S.sig = "";
    refresh(true);
  }
});
function back() {
  if (history.state?.inside) {
    history.back();
    return;
  }
  const parent =
    route.v === "chat" || route.v === "search"
      ? "chats"
      : route.v === "thread"
        ? `p=${encodeURIComponent(route.slug)}&t=hilos`
        : route.v === "project"
          ? "proyectos"
          : "";
  go(parent, { replace: true });
}

/** The frame of a view: title bar, back button, new-session button and the tab that is on. @param {{ t: string, sub?: string, back?: boolean, fab?: boolean, search?: boolean }} o */
function frame({ t, sub = "", back: withBack = false, fab = false, search = true }) {
  $("#title").textContent = t;
  $("#subtitle").textContent = sub;
  $("#back").hidden = !withBack;
  $("#act-search").hidden = !search;
  $("#fab").hidden = !fab || !CFG.sesiones_cli;
  document.body.classList.toggle("in-chat", route.v === "chat");
  $("#dock").hidden = route.v !== "chat";
  for (const b of document.querySelectorAll("#tabs [data-tab]"))
    b.classList.toggle("on", b instanceof HTMLElement && b.dataset.tab === TAB[route.v]);
}
/** Paints the view only when something changed (signature), so the scroll and the focus do not move on each refresh. @param {string} html @param {string} [sig] */
function paint(html, sig) {
  if (sig !== undefined && sig === S.sig) return false;
  S.sig = sig ?? "";
  $("#view").innerHTML = html;
  return true;
}
function badge() {
  const n = needsYou().length;
  const b = $("#badge");
  b.hidden = !n;
  b.textContent = n > 9 ? "9+" : String(n);
  document.title = n ? `(${n}) Claude · Sesiones` : "Claude · Sesiones";
}

// ---------- Inicio ----------
/** The body a permission shows: the command, the plan, the file or the input. @param {PendingDetail | null | undefined} d @param {string} kind */
const detailBody = (d, kind) => d?.command ?? d?.plan ?? (kind === "edit" ? d?.file_path : d?.input) ?? "";

/** The approve and reject buttons of a session. @param {string} sid */
const approveButtons = (sid) =>
  `<div class="acts"><button class="btn ok grow" data-keys="1" data-sid="${esc(sid)}">${ICONS.check}Aprobar</button>
    <button class="btn no grow" data-keys="2" data-sid="${esc(sid)}">${ICONS.x}Rechazar</button></div>`;
/** One button per option of a question. @param {PendingQuestion | undefined} q @param {string} sid */
const optionButtons = (q, sid) =>
  (q?.options ?? [])
    .map(
      (o) =>
        `<button class="btn opt" data-opt="${esc(o.label)}" data-sid="${esc(sid)}">${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</button>`,
    )
    .join("");

/** @param {Need} x */
function needCard(x) {
  const s = x.s;
  const p = x.type === "pending" ? x.p : undefined;
  const id = s?.session_id ?? p?.session_id ?? "";
  const head = `<div class="head"><i class="dot necesita_input"></i><b>${esc(titleOf(s ?? p))}</b><time>${esc(ago(s?.last_activity))}</time></div>
    <div class="where">${esc(repoOf(s) || p?.workspace || "")}${s?.motor === "panel" ? " · CLI" : ""}</div>`;
  const open = `<button class="btn ghost sm" data-go="s=${esc(id)}">Abrir ${ICONS.open}</button>`;
  if (x.type === "pending") {
    const p = x.p;
    if (p.kind === "choice") {
      const q = (p.questions ?? [])[0];
      return `<div class="card urge">${head}<div class="what">${esc(q?.question ?? p.summary)}</div>
        <div class="acts">${optionButtons(q, id)}</div>
        ${(p.questions ?? []).length > 1 ? `<div class="why">Tiene ${(p.questions ?? []).length} preguntas: la primera aquí, el resto en el PC.</div>` : ""}
        <div class="acts">${open}</div></div>`;
    }
    const body = detailBody(p.detail, p.kind);
    return `<div class="card urge">${head}<div class="what">${esc(p.summary ?? "Pide permiso")}</div>
      ${body ? `<pre data-expand>${esc(body)}</pre>` : ""}
      ${p.risky ? `<div class="why">⚠ Revísalo: ${esc(p.risk_reason ?? "comando con riesgo")}</div>` : ""}
      ${approveButtons(id)}
      <div class="acts">${open}</div></div>`;
  }
  if (x.type === "input") {
    return `<div class="card urge">${head}<div class="what">${esc(x.s.needs_input_detail ?? "Espera tu respuesta en VS Code")}</div>
      ${approveButtons(id)}
      <div class="acts">${open}</div></div>`;
  }
  // It ended with a question: what it said last + quick replies.
  const last = plain(x.s.last_response);
  const tail = last.length > 320 ? `…${last.slice(-320)}` : last;
  return `<div class="card urge">${head}<div class="quote">${esc(tail)}</div>
    <div class="acts">${
      canWrite(x.s)
        ? QUICK_REPLIES.slice(0, 3)
            .map((r) => `<button class="btn sm" data-quick="${esc(r)}" data-sid="${esc(id)}">${esc(r)}</button>`)
            .join("")
        : ""
    }
      <button class="btn pri sm" data-go="s=${esc(id)}">Responder…</button></div></div>`;
}

/** @param {SessionRow} s @param {{ sub?: string }} [o] */
function sessionRow(s, { sub } = {}) {
  const line =
    sub ??
    (s.state === "trabajando"
      ? (s.last_action?.label ?? s.last_action?.tool ?? "Trabajando…")
      : plain(s.last_response) || plain(s.last_prompt));
  return `<button class="row" data-go="s=${esc(s.session_id)}"><i class="dot ${esc(s.state)}"></i>
    <span class="main"><b><span>${esc(titleOf(s))}</span><time>${esc(ago(s.last_activity))}</time></b><span class="sub">${esc(repoOf(s))}${repoOf(s) && line ? " · " : ""}${esc(String(line ?? "").slice(0, 160))}</span></span>
    ${s.unseen ? `<i class="new"></i>` : ""}</button>`;
}

function viewHome() {
  frame({ t: "Inicio", fab: true });
  const need = needsYou();
  const alive = S.sessions.filter((s) => s.state !== "cerrada");
  const inNeed = new Set(need.map((x) => x.s?.session_id ?? (x.type === "pending" ? x.p.session_id : "")));
  const working = alive.filter((s) => s.state === "trabajando" && !inNeed.has(s.session_id));
  const yourTurn = alive
    .filter((s) => s.state === "esperando" && !inNeed.has(s.session_id))
    .sort((a, b) => time(b.last_activity) - time(a.last_activity));
  const paused = alive.filter((s) => s.state === "en_pausa").length;
  const html = `
    ${
      need.length
        ? `<div class="sec urge">Te necesitan <span class="n">${need.length}</span></div>${need.map(needCard).join("")}`
        : `<div class="hero-ok"><div class="big">✓</div><b>Nada te espera</b>${working.length ? `${working.length} sesión${working.length === 1 ? "" : "es"} trabajando` : "Todo tranquilo"}</div>`
    }
    ${working.length ? `<div class="sec">Trabajando <span class="n">${working.length}</span></div><div class="list">${working.map((s) => sessionRow(s)).join("")}</div>` : ""}
    ${
      yourTurn.length
        ? `<div class="sec">Tu turno <span class="n">${yourTurn.length}</span>${yourTurn.length > 5 ? `<button class="more" data-go="chats">Ver todas</button>` : ""}</div>
      <div class="list">${yourTurn
        .slice(0, 5)
        .map((s) => sessionRow(s))
        .join("")}</div>`
        : ""
    }
    ${paused ? `<div class="sec">En pausa <span class="n">${paused}</span><button class="more" data-go="chats">Ver en Chats</button></div>` : ""}`;
  const sig = JSON.stringify([
    "I",
    S.pend.map((p) => [p.session_id, p.summary]),
    S.sessions.map((s) => [s.session_id, s.state, s.last_activity, s.unseen, s.asks_question, s.last_action?.at]),
  ]);
  // The Jefe stays fixed at the top (it is not repainted, so what you type is kept); only the list changes. Each mode is a
  // server setting (jefe.enabled, jarvis.enabled): with both off the page is as it was.
  if (CFG.sesiones_cli && jefeModes().length) {
    if (!$("#view #f-jefe")) {
      S.sig = "";
      let draft = "";
      try {
        draft = sessionStorage.getItem("m-jefe") ?? "";
      } catch {
        /* no storage */
      }
      $("#view").innerHTML = `<form class="jefe" id="f-jefe" autocomplete="off">
        <div class="jefe-mode" role="tablist">${jefeModes()
          .map((k) => `<button type="button" data-jefe-mode="${k}">${esc(JEFE_MODES[k].name)}</button>`)
          .join("")}</div>
        <textarea name="text" rows="2" enterkeyhint="send" aria-label="Mensaje para el Jefe">${esc(draft)}</textarea>
        <button type="submit" class="btn pri" aria-label="Ir">${ICONS.open}</button>
        <small data-jefe-help></small></form><div id="home-list"></div>`;
      paintJefeMode();
    }
    if (sig === S.sig) return;
    S.sig = sig;
    $("#home-list").innerHTML = html;
    return;
  }
  paint(html, sig);
}

// ---------- Jefe (two modes: Derivar and Jarvis) ----------
/** @typedef {import("./jefe.js").JefeOption} JefeOption */
/** @typedef {import("./jefe.js").JefeTask} JefeTask */
/** @typedef {import("./jefe.js").JefeReply & { decision?: JefeOption, alternativas?: JefeOption[], tareas?: JefeTask[], auto?: boolean, fuente?: string, cli?: boolean, nueva?: boolean }} JefeAnswer */
/** @typedef {HTMLFormElement & { text: HTMLTextAreaElement }} JefeForm */
/** What the Jefe has to launch, kept while the sheet is open. @type {{ texto: string, ops: JefeOption[], tareas: JefeTask[] } | null} */
let jefeState = null;
/**
 * The Jefe routes' POST, typed with their own reply.
 * @param {string} url
 * @param {Record<string, unknown>} body
 * @returns {Promise<JefeAnswer>}
 */
const jefePost = (url, body) => /** @type {Promise<JefeAnswer>} */ (/** @type {unknown} */ (post(url, body)));
const JEFE_MODES = {
  derivar: {
    name: "Derivar",
    ph: "¿Qué necesitas? Te llevo al proyecto y al hilo",
    help: "Elige proyecto, hilo o chat abierto, lanza en el PC y te lleva.",
  },
  jarvis: {
    name: "Jarvis",
    ph: "Pregúntale o pídele algo del panel",
    help: "Conversa y maneja el panel: estado, derivar, aprobar, archivar. Confirma antes de actuar.",
  },
};
/** The modes the server has switched on. @returns {("derivar" | "jarvis")[]} */
const jefeModes = () => [
  ...(CFG.jefe ? /** @type {const} */ (["derivar"]) : []),
  ...(CFG.jarvis ? /** @type {const} */ (["jarvis"]) : []),
];
/** @returns {"derivar" | "jarvis"} */
const jefeMode = () => {
  const on = jefeModes();
  if (store.get("m-jefe-modo") === "jarvis" && on.includes("jarvis")) return "jarvis";
  return on.includes("derivar") ? "derivar" : "jarvis";
};
function paintJefeMode() {
  const f = /** @type {JefeForm | null} */ ($("#f-jefe"));
  if (!f) return;
  const m = jefeMode();
  for (const b of f.querySelectorAll("[data-jefe-mode]"))
    b.classList.toggle("on", /** @type {HTMLElement} */ (b).dataset.jefeMode === m);
  const bar = /** @type {HTMLElement | null | undefined} */ (f.querySelector("[data-jefe-mode]")?.parentElement);
  if (bar) bar.hidden = jefeModes().length < 2;
  f.text.placeholder = JEFE_MODES[m].ph;
  $("[data-jefe-help]", f).innerHTML =
    `${esc(JEFE_MODES[m].help)}${m === "jarvis" ? ` <button type="button" class="link" data-jarvis-new>Conversación nueva</button>` : ""}`;
}
/** @param {JefeForm} form */
async function talkJarvis(form) {
  const text = form.text.value.trim();
  const btn = /** @type {HTMLButtonElement} */ ($("[type=submit]", form));
  if (text.length < 2) {
    form.text.focus();
    return;
  }
  btn.disabled = true;
  toast("Hablando con Jarvis…", 20000);
  const r = await jefePost("/api/jarvis", { texto: text });
  btn.disabled = false;
  if (!r.ok || !r.session_id) {
    toast(`No se pudo: ${jefeReason(r)}`, 6000);
    return;
  }
  clearJefe();
  toast(r.nueva ? "Jarvis empezó una conversación" : "Enviado a Jarvis", 2000);
  go(`s=${r.session_id}`);
}
/** @param {JefeForm} form */
async function jefe(form) {
  if (jefeMode() === "jarvis") {
    talkJarvis(form);
    return;
  }
  const text = form.text.value.trim();
  const btn = /** @type {HTMLButtonElement} */ ($("[type=submit]", form));
  if (text.length < 3) {
    form.text.focus();
    return;
  }
  btn.disabled = true;
  form.classList.add("busy");
  toast("Buscando el proyecto…", 60000);
  const r = await jefePost("/api/jefe", { texto: text });
  btn.disabled = false;
  form.classList.remove("busy");
  if (!r.ok || !r.decision) {
    toast(`No se pudo: ${jefeReason(r)}`, 6000);
    return;
  }
  if (!r.cli) {
    toast("Las sesiones con el CLI están desactivadas en el PC (config.cliSessions)", 7000);
    return;
  }
  jefeState = { texto: text, ops: [r.decision, ...(r.alternativas ?? [])], tareas: r.tareas ?? [] };
  if (!jefeState.ops.some((o) => o.accion === "suelto"))
    jefeState.ops.push({ accion: "suelto", motivo: "", cwd: r.decision.cwd, info: null });
  if (r.auto) {
    await launchJefe(0);
    return;
  }
  $("#toast").hidden = true;
  if (jefeState.tareas.length) {
    tasksSheet();
    return;
  }
  jefeSheet({ fuente: r.fuente, decision: r.decision });
}
function tasksSheet() {
  const ts = jefeState?.tareas ?? [];
  openSheet(`<h3>${ts.length} tareas</h3><div class="note">Cada una va a su lugar. Revisa y lanza:</div>
    ${ts
      .map((t) => {
        const d = describe(t.decision);
        return `<div class="item task">${ICONS.chev}<span>${esc(d.titulo)}<small>${esc(d.detalle)} · «${esc(t.texto.slice(0, 120))}»</small></span></div>`;
      })
      .join("")}
    <button class="btn pri" data-jefe-all style="width:100%;margin-top:10px">${ICONS.play} Lanzar las ${ts.length}</button>
    <button class="item" data-jefe-one>${ICONS.file}<span>Tratarlo como una sola tarea<small>Elegir un solo destino</small></span></button>`);
}
async function launchAllTasks() {
  const tasks = jefeState?.tareas ?? [];
  closeSheet();
  toast(`Lanzando ${tasks.length} tareas en el PC…`, 60000);
  const res = await launchTasks(jefePost, tasks);
  const ok = res.filter((x) => x.r.ok);
  const bad = res.filter((x) => !x.r.ok);
  toast(
    bad.length
      ? `${ok.length} lanzadas · ${bad.length} fallaron: ${bad.map((x) => jefeReason(x.r)).join(", ")}`
      : `${ok.length} lanzadas`,
    6000,
  );
  const first = ok[0]?.r.session_id;
  if (first) {
    clearJefe();
    go(`s=${first}`);
  }
}
function clearJefe() {
  const f = /** @type {JefeForm | null} */ ($("#f-jefe"));
  if (f) f.text.value = "";
  try {
    sessionStorage.removeItem("m-jefe");
  } catch {
    /* no storage */
  }
}
/** @param {{ fuente?: string, decision: JefeOption }} r */
function jefeSheet(r) {
  const ops = jefeState?.ops ?? [];
  const text = jefeState?.texto ?? "";
  /**
   * @param {JefeOption} o
   * @param {number} i
   */
  const op = (o, i) => {
    const d = describe(o);
    const m = engineFor(text, o);
    return `<button class="item" data-jefe-op="${i}">${i === 0 ? ICONS.play : ICONS.chev}<span>${esc(d.titulo)}<small>${esc(d.detalle)}${o.motivo ? ` · ${esc(o.motivo)}` : ""} · ${esc(m.model)} ${esc(m.effort)}</small></span></button>`;
  };
  openSheet(`<h3>¿A dónde lo llevo?</h3>
    <div class="note">${r.fuente === "modelo" ? `No estoy seguro (confianza ${Math.round((r.decision.confianza ?? 0) * 100)} %).` : "El modelo no respondió; estas opciones salen de las palabras del mensaje."} Elige una:</div>
    ${ops.map(op).join("")}
    <button class="item" data-jefe-hand>${ICONS.file}<span>Armarla a mano<small>Abre «Nueva sesión» con tu mensaje</small></span></button>`);
}
/** @param {number} i */
async function launchJefe(i) {
  const o = jefeState?.ops[i];
  if (!jefeState || !o) return;
  closeSheet();
  toast(
    o.accion === "enviar_chat"
      ? `Escribiendo en ${describe(o).titulo}…`
      : `→ ${describe(o).titulo} · lanzando en el PC…`,
    30000,
  );
  const r = await launchOption(jefePost, jefeState.texto, o);
  if (!r.ok || !r.session_id) {
    toast(`No se pudo lanzar: ${jefeReason(r)}`, 7000);
    return;
  }
  clearJefe();
  toast(r.enviado ? `Enviado a ${describe(r.opcion ?? o).titulo}` : `→ ${describe(r.opcion ?? o).titulo}`, 3500);
  go(`s=${r.session_id}`);
}

// ---------- Chats ----------
function viewChats() {
  frame({ t: "Chats", fab: true });
  const f = S.filter.trim().toLowerCase();
  const base = S.showAll ? S.sessions : S.sessions.filter((s) => s.state !== "cerrada");
  const xs = base
    .filter((s) => !f || `${titleOf(s)} ${repoOf(s)} ${s.git_branch ?? ""}`.toLowerCase().includes(f))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || time(b.last_activity) - time(a.last_activity));
  const list = xs.length
    ? `<div class="list" style="margin-top:12px">${xs.map((s) => sessionRow(s)).join("")}</div>`
    : `<div class="empty">${f ? "Ningún chat coincide." : "No hay chats abiertos."}</div>`;
  const body = `${list}${f ? `<div style="text-align:center;margin:16px"><button class="btn" data-search-all>${ICONS.search} Buscar «${esc(S.filter.trim())}» en las conversaciones</button></div>` : ""}`;
  const sig = JSON.stringify(["C", f, S.showAll, xs.map((s) => [s.session_id, s.state, s.last_activity, s.unseen])]);
  if (!$("#view .filter[data-chats]")) {
    S.sig = "";
    $("#view").innerHTML =
      `<div class="filter" data-chats>${ICONS.search}<input type="search" id="filter" placeholder="Filtrar por nombre o repo" value="${esc(S.filter)}" enterkeyhint="search"></div>
      <div class="seg"><button data-all="0" class="${S.showAll ? "" : "on"}">Abiertos</button><button data-all="1" class="${S.showAll ? "on" : ""}">Últimas 48 h</button></div>
      <div id="chats-list"></div>`;
  }
  if (sig === S.sig) return;
  S.sig = sig;
  for (const b of document.querySelectorAll("[data-all]"))
    b.classList.toggle("on", b instanceof HTMLElement && (b.dataset.all === "1") === S.showAll);
  $("#chats-list").innerHTML = body;
}

// ---------- Chat ----------
/** @param {string} id @param {boolean} [force] */
async function viewChat(id, force) {
  const n = S.turns[id] ?? 10;
  const [det, pend] = await Promise.all([
    /** @type {Promise<SessionDetail | { turns?: undefined, hay_mas?: undefined }>} */ (
      getJ(`/api/sesiones/${encodeURIComponent(id)}/detalle?turnos=${n}`).catch(() => ({}))
    ),
    /** @type {Promise<PendingRequest | { pending: false } | { kind?: undefined }>} */ (
      getJ(`/api/sesiones/${encodeURIComponent(id)}/pendiente`).catch(() => ({}))
    ),
  ]);
  if (route.v !== "chat" || route.id !== id) return;
  const s = sessionById(id);
  frame({
    t: titleOf(s),
    sub: [repoOf(s), s?.git_branch, s ? STATE_LABEL[s.state] : ""].filter(Boolean).join(" · "),
    back: true,
    search: false,
  });
  paintDock(s, "kind" in pend && pend.kind ? pend : null);
  const turns = det.turns ?? [];
  const last = turns.at(-1);
  const sig = JSON.stringify([
    "S",
    id,
    s?.state,
    s?.last_activity,
    s?.last_action?.at,
    turns.length,
    last?.reply?.length,
    last?.tool_count,
    [...S.open],
  ]);
  if (sig === S.sig && !force) return;
  const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
  const msgs = turns
    .map((t, i) => {
      const k = `${id}:${i}:${t.at}`;
      const tools = t.tools ?? [];
      return `${t.prompt ? `<div class="msg you"><div class="bubble">${esc(t.prompt)}</div><div class="meta">${esc(ago(t.at))}</div></div>` : ""}
      ${
        tools.length
          ? `<button class="tools" data-tools="${esc(k)}">⚙ ${tools.length} paso${tools.length === 1 ? "" : "s"}${tools.at(-1)?.label ? ` · ${esc(tools.at(-1)?.label)}` : ""}</button>
        ${
          S.open.has(k)
            ? `<div class="tools-list">${tools
                .slice(-40)
                .map((x) => `<div>${esc(x.tool)} · ${esc(x.label ?? "")}</div>`)
                .join("")}</div>`
            : ""
        }`
          : ""
      }
      ${t.reply ? `<div class="msg claude"><div class="bubble">${md(t.reply)}</div><div class="meta">${esc(ago(t.end_at ?? t.at))}</div></div>` : ""}`;
    })
    .join("");
  const working =
    s?.state === "trabajando"
      ? `<div class="working"><i class="dot trabajando"></i>Trabajando${s.last_action?.label ? ` · ${esc(s.last_action.label)}` : "…"}</div>`
      : "";
  paint(
    `<div class="thread">${det.hay_mas ? `<button class="btn sm ghost load-more" data-more>Ver mensajes anteriores</button>` : ""}
    ${msgs || `<div class="empty">Sin mensajes todavía.</div>`}${working}</div>`,
    sig,
  );
  if (atBottom || force) requestAnimationFrame(() => window.scrollTo(0, document.documentElement.scrollHeight));
  if (s?.unseen) post(`/api/sesiones/${encodeURIComponent(id)}/meta`, { seen: true });
}

/** The dock of a chat: the pending request, the quick replies and the reply box. @param {SessionRow | undefined} s @param {PendingRequest | null} pend */
function paintDock(s, pend) {
  const ask = $("#ask");
  const chips = $("#chips");
  const composer = $("#composer");
  const sid = s?.session_id ?? "";
  let html = "";
  if (pend) {
    if (pend.kind === "choice") {
      const q = (pend.questions ?? [])[0];
      html = `<div class="t"><i class="dot necesita_input"></i>${esc(q?.question ?? pend.summary)}</div>
        <div class="acts">${optionButtons(q, sid)}</div>`;
    } else {
      const body = detailBody(pend.detail, pend.kind);
      html = `<div class="t"><i class="dot necesita_input"></i>${esc(pend.summary ?? "Pide permiso")}</div>${body ? `<pre>${esc(body)}</pre>` : ""}
        ${approveButtons(sid)}`;
    }
  } else if (s?.state === "necesita_input") {
    html = `<div class="t"><i class="dot necesita_input"></i>${esc(s.needs_input_detail ?? "Espera tu respuesta")}</div>
      ${approveButtons(sid)}`;
  }
  if (ask.dataset.html !== html) {
    ask.innerHTML = html;
    ask.dataset.html = html;
  }
  ask.hidden = !html;
  const writes = canWrite(s);
  const chipsHtml =
    writes && s?.state === "esperando"
      ? QUICK_REPLIES.map(
          (r) => `<button type="button" data-quick="${esc(r)}" data-sid="${esc(sid)}">${esc(r)}</button>`,
        ).join("")
      : "";
  if (chips.dataset.html !== chipsHtml) {
    chips.innerHTML = chipsHtml;
    chips.dataset.html = chipsHtml;
  }
  chips.hidden = !chipsHtml;
  composer.hidden = !writes;
  let nope = $("#dock .nope");
  if (!writes) {
    if (!nope) {
      nope = document.createElement("div");
      nope.className = "nope";
      $("#dock").appendChild(nope);
    }
    nope.textContent = !s
      ? ""
      : s.motor === "otro"
        ? "La maneja otro proceso (una terminal): respóndela ahí."
        : s.state === "cerrada"
          ? "Sesión cerrada."
          : "No está abierta en VS Code: no se puede responder desde aquí.";
  } else nope?.remove();
}

/** Answers what a session waits for: approve or reject (`keys`) or choose an option (`options`). @param {string} sid @param {{ keys?: string[], options?: string[] }} body */
async function answerPending(sid, body) {
  const btns = document.querySelectorAll(`[data-sid="${CSS.escape(sid)}"]`);
  for (const b of btns) if (b instanceof HTMLButtonElement) b.disabled = true;
  toast(body.keys?.[0] === "2" ? "Rechazando…" : body.options ? "Eligiendo…" : "Aprobando…", 15000);
  const r = await post(`/api/sesiones/${encodeURIComponent(sid)}/responder`, body);
  toast(r.ok ? "Listo" : `No se pudo: ${reasonText(r)}. Hazlo en el PC.`, r.ok ? 1800 : 6000);
  if (!r.ok) for (const b of btns) if (b instanceof HTMLButtonElement) b.disabled = false;
  S.sig = "";
  await refresh(true);
}

/** @param {string} sid @param {string} text */
async function sendText(sid, text) {
  const r = await post(`/api/sesiones/${encodeURIComponent(sid)}/enviar`, { text });
  if (!r.ok) toast(`No se envió: ${reasonText(r)}.`, 6500);
  else toast("Enviado", 1500);
  return !!r.ok;
}
/** @param {Event} [e] */
async function sendComposer(e) {
  e?.preventDefault();
  const ta = textBox();
  const text = ta.value.trim();
  if (!text || route.v !== "chat") return;
  const btn = /** @type {HTMLButtonElement} */ ($("#send"));
  btn.disabled = true;
  const ok = await sendText(route.id, text);
  btn.disabled = false;
  if (ok) {
    ta.value = "";
    saveDraft();
    autosize();
    S.sig = "";
    await refresh(true);
  }
}
const textBox = () => /** @type {HTMLTextAreaElement} */ ($("#text"));
function autosize() {
  const ta = textBox();
  const max = innerHeight * 0.38;
  ta.style.height = "auto";
  ta.style.height = `${Math.min(ta.scrollHeight, max)}px`;
  ta.style.overflowY = ta.scrollHeight > max ? "auto" : "hidden";
}
function saveDraft() {
  if (route.v !== "chat") return;
  try {
    sessionStorage.setItem(`m-borrador:${route.id}`, textBox().value);
  } catch {
    /* no storage */
  }
}
function loadDraft() {
  try {
    textBox().value = route.v === "chat" ? (sessionStorage.getItem(`m-borrador:${route.id}`) ?? "") : "";
  } catch {
    /* no storage */
  }
  autosize();
}

// ---------- Proyectos ----------
const projectList = () => (S.projects?.projects ?? []).filter((p) => !p.archivado && p.slug !== "sueltos");
/** @param {string} slug */
const projectBy = (slug) => (S.projects?.projects ?? []).find((p) => p.slug === slug);

function viewProjects() {
  frame({ t: "Proyectos" });
  if (!S.projects) {
    paint(`<div class="skel"></div><div class="skel"></div><div class="skel"></div>`, "Pcarga");
    return;
  }
  const ps = projectList()
    .map((p) => ({ p, waiting: p.overview?.te_espera ?? 0, live: (p.chats ?? []).filter((c) => c.alive).length }))
    .sort((a, b) => b.waiting - a.waiting || b.live - a.live || time(b.p.ficha_mtime) - time(a.p.ficha_mtime));
  const html = ps.length
    ? `<div class="list" style="margin-top:12px">${ps
        .map(
          ({ p, waiting, live }) => `<button class="row" data-go="p=${esc(encodeURIComponent(p.slug))}">
      <span class="main"><b><span>${esc(p.title || p.slug)}</span><time>${esc(ago(p.ficha_mtime))}</time></b><span class="sub two">${esc(plain(p.estado) || "—")}</span></span>
      ${waiting ? `<span class="pill red">${waiting}</span>` : live ? `<span class="pill blue">${live} abierto${live === 1 ? "" : "s"}</span>` : ""}<span class="chev">${ICONS.chev}</span></button>`,
        )
        .join("")}</div>`
    : `<div class="empty">No hay proyectos.</div>`;
  paint(html, JSON.stringify(["P", ps.map(({ p, waiting, live }) => [p.slug, p.ficha_mtime, waiting, live])]));
}

/** @param {string} slug @param {string} tab */
async function viewProject(slug, tab) {
  const p = projectBy(slug);
  frame({
    t: p ? p.title || p.slug : slug,
    sub: p ? `${(p.hilos ?? []).length} hilos · ${(p.chats ?? []).length} chats` : "",
    back: true,
  });
  if (!S.projects) {
    paint(`<div class="skel"></div><div class="skel"></div>`, "PRcarga");
    return;
  }
  if (!p) {
    paint(`<div class="empty">No encontré el proyecto «${esc(slug)}».</div>`, "PRx");
    return;
  }
  const cli = !!CFG.sesiones_cli;
  const tabs = [
    ["pasos", "Pasos"],
    ["hilos", "Hilos"],
    ["chats", "Chats"],
    ["ficha", "Ficha"],
  ];
  let body = "";
  if (tab === "pasos") {
    body = `${
      (p.proximos ?? []).length
        ? `<div class="sec">Próximos pasos</div><ol class="steps">${p.proximos
            .map(
              (x, i) => `<li><span class="num">${i + 1}</span><span class="txt">${mdLine(x)}</span>
        ${cli ? `<button class="go" data-step="${i}" aria-label="Arrancar este paso">${ICONS.play}</button>` : ""}</li>`,
            )
            .join("")}</ol>`
        : `<div class="empty">Sin próximos pasos en la ficha.</div>`
    }
      ${(p.bloqueos ?? []).length ? `<div class="sec">Bloqueos</div><ol class="steps warn">${p.bloqueos.map((x) => `<li><span class="num">!</span><span class="txt">${mdLine(x)}</span></li>`).join("")}</ol>` : ""}
      ${(p.reservas ?? []).length ? `<div class="sec">En curso</div><div class="list">${p.reservas.map((r) => `<div class="row"><span class="main"><b><span>${esc(r.hilo || "—")}</span>${r.stale ? `<span class="pill amber">vencida</span>` : ""}</b><span class="sub mono">${esc(r.target || r.raw)}</span></span></div>`).join("")}</div>` : ""}`;
  } else if (tab === "hilos") {
    const hs = (p.hilos ?? [])
      .slice()
      .sort(
        (a, b) =>
          Number(a.overview?.estado === "resuelto") - Number(b.overview?.estado === "resuelto") ||
          time(b.mtime) - time(a.mtime),
      );
    body = hs.length
      ? `<div class="list" style="margin-top:12px">${hs
          .map((h) => {
            const est = h.overview?.estado ?? "";
            const cls = est === "te_espera" ? "red" : est === "trabajando" ? "blue" : est === "resuelto" ? "green" : "";
            return `<button class="row" data-go="h=${esc(encodeURIComponent(p.slug))}&f=${esc(encodeURIComponent(h.file))}"><span class="main"><b><span>${esc(h.name)}</span><time>${esc(ago(h.mtime))}</time></b>
        <span class="sub">${esc(h.overview?.motivo ?? plain(h.estado))}</span></span>${est ? `<span class="pill ${cls}">${esc(est.replace("_", " "))}</span>` : ""}<span class="chev">${ICONS.chev}</span></button>`;
          })
          .join("")}</div>`
      : `<div class="empty">Sin hilos.</div>`;
  } else if (tab === "chats") {
    const cs = p.chats ?? [];
    body = cs.length
      ? `<div class="list" style="margin-top:12px">${cs
          .map(
            (
              c,
            ) => `<button class="row" data-go="s=${esc(c.session_id)}"><i class="dot ${esc(c.alive ? c.state : "cerrada")}"></i>
      <span class="main"><b><span>${esc(c.tema && c.tema !== "(sin resumir)" ? c.tema : (c.title ?? c.session_id.slice(0, 8)))}</span><time>${esc(ago(c.last_activity))}</time></b>
      <span class="sub">${c.hilo ? `hilo ${esc(c.hilo)}` : "principal"}${c.alive ? ` · ${esc(STATE_LABEL[c.state] ?? c.state)}` : ""}</span></span><span class="chev">${ICONS.chev}</span></button>`,
          )
          .join("")}</div>`
      : `<div class="empty">Sin chats en este proyecto.</div>`;
  } else {
    const r = /** @type {TextReply} */ (
      await getJ(`/api/flujos/texto?project=${encodeURIComponent(slug)}&file=`).catch(() => ({ ok: false }))
    );
    if (route.v !== "project" || route.slug !== slug || route.t !== "ficha") return;
    body = `<div class="prose">${r.ok ? md(r.text) : "<p>No se pudo leer la ficha.</p>"}</div>`;
  }
  const html = `<div class="p-hero">${p.estado ? `<div class="estado" data-toggle-open>${esc(plain(p.estado))}</div>` : ""}
      <div class="acts">${cli ? `<button class="btn pri grow" data-resume>${ICONS.play} Retomar proyecto</button>` : ""}</div></div>
    <div class="seg">${tabs.map(([k, l]) => `<button data-ptab="${k}" class="${k === tab ? "on" : ""}">${l}${k === "hilos" ? ` · ${(p.hilos ?? []).length}` : k === "chats" ? ` · ${(p.chats ?? []).length}` : ""}</button>`).join("")}</div>
    ${body}`;
  paint(
    html,
    JSON.stringify([
      "PR",
      slug,
      tab,
      p.ficha_mtime,
      p.proximos,
      (p.hilos ?? []).map((h) => [h.file, h.mtime, h.overview?.estado]),
      (p.chats ?? []).map((c) => [c.session_id, c.state, c.alive]),
    ]),
  );
}

/** @param {string} slug @param {string} file */
async function viewThread(slug, file) {
  const p = projectBy(slug);
  const h = (p?.hilos ?? []).find((x) => x.file === file);
  frame({ t: h?.name ?? file, sub: p ? p.title || p.slug : "", back: true });
  const sig = JSON.stringify(["H", slug, file, h?.mtime]);
  if (sig === S.sig) return;
  const r = /** @type {TextReply} */ (
    await getJ(`/api/flujos/texto?project=${encodeURIComponent(slug)}&file=${encodeURIComponent(file)}`).catch(() => ({
      ok: false,
    }))
  );
  if (route.v !== "thread" || route.f !== file) return;
  paint(
    `${CFG.sesiones_cli && p && h ? `<div class="p-hero"><div class="acts"><button class="btn pri grow" data-follow="${esc(file)}">${ICONS.play} Seguir este hilo</button></div></div>` : ""}
    <div class="prose">${r.ok ? md(r.text) : "<p>No se pudo leer el hilo.</p>"}</div>`,
    sig,
  );
}

/** The folder a project usually works in: the one of its most recent chat that has one. @param {Project | undefined} p */
function cwdOf(p) {
  for (const c of p?.chats ?? []) {
    const s = sessionById(c.session_id);
    if (s?.cwd) return s.cwd;
  }
  return null;
}
/** Opens the new-session form with a prompt (and the folder) already in it. @param {string} prompt @param {string | null} cwd */
function newWith(prompt, cwd) {
  try {
    sessionStorage.setItem("m-nueva", JSON.stringify({ prompt, cwd }));
  } catch {
    /* no storage */
  }
  go("nueva");
}

// ---------- New session ----------
/** @param {{ name: string }} p */
const shortName = (p) => String(p.name).split(" (")[0];
function viewNew() {
  frame({ t: "Nueva sesión", sub: "Corre en el PC con el CLI de Claude", back: true, search: false });
  if (S.sig === "N") return;
  if (!CFG.sesiones_cli) {
    paint(`<div class="empty">Las sesiones con el CLI están desactivadas en el PC (config.cliSessions).</div>`, "N");
    return;
  }
  /** @type {{ prompt?: string, cwd?: string | null }} */
  let pre = {};
  try {
    pre = JSON.parse(sessionStorage.getItem("m-nueva") || "{}");
    sessionStorage.removeItem("m-nueva");
  } catch {
    /* no storage or a broken value */
  }
  const dirs = [
    ...new Set(
      [pre.cwd, store.get("panel-cli:cwd"), ...S.sessions.map((s) => s.cwd), ...(CFG.roots ?? [])].filter(Boolean),
    ),
  ];
  const cwd = pre.cwd || store.get("panel-cli:cwd") || dirs[0] || "";
  const sug = profile(pre.prompt ? suggestProfile(pre.prompt).id : "general");
  paint(
    `<form class="form" id="f-new" autocomplete="off">
    <label class="field"><span>Qué quieres que haga</span><textarea name="prompt" required placeholder="Ej.: revisa por qué falla el job de alertas en dev…">${esc(pre.prompt ?? "")}</textarea></label>
    <label class="field"><span>Carpeta en el PC</span><input name="cwd" list="m-dirs" required value="${esc(cwd)}" class="mono"><datalist id="m-dirs">${dirs.map((d) => `<option value="${esc(d)}">`).join("")}</datalist></label>
    <div class="field"><span>Tipo de tarea</span><div class="profiles">${PROFILES.map((p) => `<button type="button" data-profile="${esc(p.id)}" class="${p.id === sug.id ? "on" : ""}">${esc(shortName(p))}<small>${esc(p.model)} · ${esc(p.effort)}</small></button>`).join("")}</div>
      <small data-why>${esc(sug.why)}</small></div>
    <details class="adv"><summary>Ajustes avanzados</summary><div>
      <div class="duo"><label class="field"><span>Modelo</span><select name="model">${["sonnet", "opusplan", "opus", "haiku", "fable"].map((m) => `<option ${m === sug.model ? "selected" : ""}>${m}</option>`).join("")}</select></label>
        <label class="field"><span>Esfuerzo</span><select name="effort">${["low", "medium", "high", "xhigh"].map((m) => `<option ${m === sug.effort ? "selected" : ""}>${m}</option>`).join("")}</select></label></div>
      <label class="field"><span>Permisos</span><select name="modo"><option value="default">Pedir permisos (los apruebas desde el celular)</option><option value="acceptEdits">Aceptar ediciones solo</option><option value="plan">Solo planificar</option></select></label>
    </div></details>
    <button class="btn pri" type="submit" style="min-height:50px">${ICONS.play} Lanzar</button>
  </form>`,
    "N",
  );
}
/** @param {string} id */
function pickProfile(id) {
  const f = /** @type {NewForm} */ ($("#f-new"));
  const p = profile(id);
  for (const b of f.querySelectorAll("[data-profile]"))
    b.classList.toggle("on", b instanceof HTMLElement && b.dataset.profile === p.id);
  f.model.value = p.model;
  f.effort.value = p.effort;
  $("[data-why]", f).textContent = p.why;
}
/** @param {HTMLFormElement} form */
async function launch(form) {
  const f = new FormData(form);
  const btn = /** @type {HTMLButtonElement} */ ($("[type=submit]", form));
  btn.disabled = true;
  toast("Lanzando en el PC…", 20000);
  const r = /** @type {PostReply & Partial<NewSessionReply>} */ (
    await post("/api/sesiones/nueva", {
      cwd: f.get("cwd"),
      prompt: f.get("prompt"),
      model: f.get("model"),
      effort: f.get("effort"),
      modo: f.get("modo"),
    })
  );
  btn.disabled = false;
  if (!r.ok || !r.session_id) {
    toast(`No se pudo lanzar: ${reasonText(r)}`, 6000);
    return;
  }
  store.set("panel-cli:cwd", String(f.get("cwd")));
  toast("Sesión lanzada", 1800);
  go(`s=${r.session_id}`, { replace: true });
}

// ---------- Search ----------
/** The text with the search terms marked (escaped first). @param {string} t @param {string} q */
function highlight(t, q) {
  const terms = String(q)
    .trim()
    .split(/\s+/)
    .filter((x) => x.length > 1)
    .map((x) => esc(x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const e = esc(t);
  return terms.length ? e.replace(new RegExp(`(${terms.join("|")})`, "gi"), "<mark>$1</mark>") : e;
}
function viewSearch() {
  frame({ t: "Buscar", sub: "En todas las conversaciones", back: true, search: false });
  const b = S.search;
  const res = b.loading
    ? `<div class="skel"></div><div class="skel"></div>`
    : !b.res
      ? `<div class="empty">Escribe al menos dos letras.</div>`
      : !b.res.length
        ? `<div class="empty">Sin resultados en ${esc(b.days)} día${b.days === "1" ? "" : "s"}.</div>`
        : `<div class="list" style="margin-top:12px">${b.res
            .map(
              (r) => `<button class="row" data-go="s=${esc(r.session_id)}"><span class="main">
        <b><span>${esc(r.title ?? r.session_id.slice(0, 8))}</span><time>${esc(ago(r.last_activity))}</time></b>
        <span class="sub">${esc((r.repos ?? [])[0] ?? "")}${(r.repos ?? []).length ? " · " : ""}${r.total} coincidencia${r.total === 1 ? "" : "s"}</span>
        ${(r.hits ?? [])
          .slice(0, 2)
          .map((h) => `<div class="hit">${h.role === "tú" ? "<b>Tú:</b> " : ""}${highlight(h.snippet, b.q)}</div>`)
          .join("")}</span></button>`,
            )
            .join("")}</div>`;
  if (!$("#view #f-search")) {
    S.sig = "";
    $("#view").innerHTML =
      `<form class="filter" id="f-search">${ICONS.search}<input type="search" name="q" placeholder="Palabra o frase" value="${esc(b.q)}" enterkeyhint="search"></form>
      <div class="seg">${[
        ["1", "Hoy"],
        ["7", "7 días"],
        ["30", "30 días"],
      ]
        .map(([v, l]) => `<button data-days="${v}" class="${v === b.days ? "on" : ""}">${l}</button>`)
        .join("")}</div>
      <div id="s-res"></div>`;
    if (!b.q) setTimeout(() => $("#f-search input")?.focus(), 50);
  }
  for (const x of document.querySelectorAll("[data-days]"))
    x.classList.toggle("on", x instanceof HTMLElement && x.dataset.days === b.days);
  const inp = /** @type {HTMLInputElement | null} */ ($("#f-search input"));
  if (inp && document.activeElement !== inp && inp.value !== b.q) inp.value = b.q;
  const sig = JSON.stringify(["B", b.q, b.days, b.loading, (b.res ?? []).map((r) => r.session_id)]);
  if (sig === S.sig) return;
  S.sig = sig;
  $("#s-res").innerHTML = res;
}
/** @param {string} query @param {string} [days] */
async function runSearch(query, days = S.search.days) {
  const q = String(query ?? "").trim();
  if (q.length < 2) return;
  S.search = { q, days, res: null, loading: true };
  viewSearch();
  const r = /** @type {SearchPayload | { results?: undefined }} */ (
    await getJ(`/api/buscar?q=${encodeURIComponent(q)}&dias=${encodeURIComponent(days)}`).catch(() => ({ results: [] }))
  );
  const hidden = new Set(S.all.filter((s) => s.incognito).map((s) => s.session_id));
  S.search = {
    q,
    days,
    res: (r.results ?? []).filter(
      (x) => !hidden.has(x.session_id) && !/^\[inc[oó]gnito\]/i.test(String(x.title ?? "")),
    ),
    loading: false,
  };
  if (route.v === "search") viewSearch();
}

// ---------- bottom sheets ----------
/** @param {string} html */
function openSheet(html) {
  $("#sheet").innerHTML = `<div class="grip"></div>${html}`;
  $("#sheet").hidden = false;
  $("#sheet-bg").hidden = false;
}
function closeSheet() {
  $("#sheet").hidden = true;
  $("#sheet-bg").hidden = true;
}

async function sheetMenu() {
  openSheet(`<h3>Más</h3><div class="status" id="vs-state"><b>${ICONS.monitor} VS Code</b><div class="note" style="margin:6px 0 0">Consultando el PC…</div></div>
    <button class="item" data-vs="mostrar">${ICONS.monitor}<span>Traer VS Code al frente<small>Si quedó minimizado u oculto en el PC</small></span></button>
    <button class="item danger" data-vs="reiniciar">${ICONS.restart}<span>Reiniciar VS Code<small>Cierra todos los Code.exe y lo abre de nuevo</small></span></button>
    <button class="item" data-reload>${ICONS.refresh}<span>Actualizar</span></button>
    <a class="item" href="/?completo=1">${ICONS.desktop}<span>Versión completa<small>El panel de escritorio</small></span></a>`);
  const st = /** @type {VsState | null} */ (await getJ("/api/vscode").catch(() => null));
  const box = $("#vs-state");
  if (!box) return;
  const working = st?.sesiones?.trabajando ?? [];
  box.innerHTML = st
    ? `<b><i class="dot ${st.diagnostico === "ok" ? "esperando" : "necesita_input"}" style="${st.diagnostico === "ok" ? "background:var(--green)" : ""}"></i>${esc(st.texto ?? "VS Code")}</b>
    <div class="note" style="margin:6px 0 0">${esc(st.procesos ?? 0)} procesos · ${(st.ventanas ?? []).length} ventana(s) · ${esc(st.sesiones?.vivas ?? 0)} sesión(es) abiertas${working.length ? ` · <b>${working.length} trabajando</b>` : ""}</div>
    ${st.sugerencia ? `<div class="note" style="margin:6px 0 0">${esc(st.sugerencia)}</div>` : ""}`
    : `<b>${ICONS.monitor} VS Code</b><div class="note" style="margin:6px 0 0">No se pudo consultar.</div>`;
  box.dataset.working = JSON.stringify(working.map((t) => t.title ?? t.id.slice(0, 8)));
}
/** @param {string} which "mostrar" or "reiniciar" */
async function vsAction(which) {
  if (which === "reiniciar") {
    /** @type {string[]} */
    let working = [];
    try {
      working = JSON.parse($("#vs-state")?.dataset.working ?? "[]");
    } catch {
      /* a broken value reads as nobody working */
    }
    const notice = working.length
      ? `Se cortará el turno de:\n• ${working.join("\n• ")}\n\nLas conversaciones se conservan. ¿Reiniciar VS Code?`
      : "¿Reiniciar VS Code en el PC? Las conversaciones se conservan.";
    if (!confirm(notice)) return;
    closeSheet();
    toast("Reiniciando VS Code…", 45000);
    const r = /** @type {VsActionReply} */ (
      await post("/api/vscode/reiniciar", { confirmar: true, force: working.length > 0 })
    );
    toast(r.ok ? (r.texto ?? "VS Code reiniciado") : `No se pudo: ${r.texto ?? reasonText(r)}`, 6000);
  } else {
    closeSheet();
    toast("Trayendo VS Code al frente…", 15000);
    const r = /** @type {VsActionReply} */ (await post("/api/vscode/mostrar", {}));
    toast(r.ok ? (r.texto ?? "Listo") : `No se pudo: ${r.texto ?? reasonText(r)}`, 5000);
  }
}
function sheetChat() {
  if (route.v !== "chat") return;
  const s = sessionById(route.id);
  if (!s) return;
  const files = (s.assets ?? []).filter((a) => a.exists).slice(0, 20);
  openSheet(`<h3>${esc(titleOf(s))}</h3>
    <dl class="kv"><dt>Estado</dt><dd>${esc(STATE_LABEL[s.state] ?? s.state)}${s.motor === "panel" ? " · CLI del panel" : s.entrypoint === "claude-vscode" ? " · VS Code" : ""}</dd>
      ${repoOf(s) ? `<dt>Repo</dt><dd>${esc(repoOf(s))}${s.git_branch ? ` · <span class="mono">${esc(s.git_branch)}</span>` : ""}</dd>` : ""}
      ${s.model ? `<dt>Modelo</dt><dd>${esc(String(s.model).replace(/^claude-/, ""))}</dd>` : ""}
      ${s.context_pct != null ? `<dt>Contexto</dt><dd>${esc(s.context_pct)} % usado</dd>` : ""}
      <dt>Actividad</dt><dd>hace ${esc(ago(s.last_activity))}</dd>
      ${(s.prs ?? []).length ? `<dt>PR</dt><dd>${s.prs.map((p) => esc(p.repo ? `${p.repo}#${p.id}` : (p.url ?? ""))).join(", ")}</dd>` : ""}</dl>
    ${
      files.length
        ? `<h3 style="margin-top:18px">Archivos (${files.length})</h3>${files
            .map((a) => {
              const name = a.name ?? String(a.path).split(/[\\/]/).pop();
              const sub = `${esc(a.op ?? "")} · ${esc(ago(a.mtime ?? a.at))}${a.servable ? "" : " · solo en el PC"}`;
              return a.servable
                ? `<a class="file" href="${esc(viewUrl(a.path))}" target="_blank" rel="noopener"><span class="ext">${esc(a.ext ?? "")}</span><span class="main">${esc(name)}<span>${sub}</span></span>${ICONS.chev}</a>`
                : `<div class="file"><span class="ext">${esc(a.ext ?? "")}</span><span class="main">${esc(name)}<span>${sub}</span></span></div>`;
            })
            .join("")}`
        : `<p class="note">Esta sesión no generó archivos.</p>`
    }`);
}

// ---------- cycle ----------
/** @param {boolean} [force] */
async function refresh(force = false) {
  clearTimeout(S.timer);
  try {
    await loadSessions();
    badge();
    if (
      (route.v === "projects" || route.v === "project" || route.v === "thread") &&
      (!S.projects || force || route.v === "projects")
    )
      await loadProjects();
    switch (route.v) {
      case "chat":
        await viewChat(route.id, force);
        break;
      case "chats":
        viewChats();
        break;
      case "projects":
        viewProjects();
        break;
      case "project":
        await viewProject(route.slug, route.t);
        break;
      case "thread":
        await viewThread(route.slug, route.f);
        break;
      case "new":
        viewNew();
        break;
      case "search":
        viewSearch();
        if (route.q && !S.search.res && !S.search.loading && S.search.q !== route.q) runSearch(route.q);
        break;
      default:
        viewHome();
    }
  } catch {
    if (!$("#view").innerHTML.trim()) $("#view").innerHTML = `<div class="empty">No se pudo conectar con el PC.</div>`;
  }
  const s = route.v === "chat" ? sessionById(route.id) : null;
  const ms = document.hidden
    ? 30000
    : route.v === "chat"
      ? s?.state === "trabajando"
        ? 2500
        : 5000
      : route.v === "home" || route.v === "chats"
        ? 5000
        : route.v === "projects" || route.v === "project"
          ? 20000
          : 0;
  if (ms) S.timer = setTimeout(refresh, ms);
}

// ---------- events ----------
document.addEventListener("click", (e) => {
  const target = e.target instanceof Element ? e.target : null;
  /** @param {string} sel @returns {HTMLElement | null} */
  const t = (sel) => /** @type {HTMLElement | null} */ (target?.closest(sel) ?? null);
  /** @type {HTMLElement | null} */
  let x;
  if (t("#sheet-bg")) {
    closeSheet();
    return;
  }
  x = t("[data-keys]");
  if (x) {
    answerPending(x.dataset.sid ?? "", { keys: [x.dataset.keys ?? ""] });
    return;
  }
  x = t("[data-opt]");
  if (x) {
    answerPending(x.dataset.sid ?? "", { options: [x.dataset.opt ?? ""] });
    return;
  }
  x = t("[data-quick]");
  if (x) {
    const btn = /** @type {HTMLButtonElement} */ (x);
    btn.disabled = true;
    sendText(btn.dataset.sid ?? "", btn.dataset.quick ?? "").then((ok) => {
      btn.disabled = false;
      if (ok) {
        S.sig = "";
        refresh(true);
      }
    });
    return;
  }
  x = t("[data-vs]");
  if (x) {
    vsAction(x.dataset.vs ?? "");
    return;
  }
  if (t("[data-reload]")) {
    closeSheet();
    location.reload();
    return;
  }
  if (t("#sheet a.item, #sheet a.file")) {
    closeSheet();
    return;
  }
  x = t("[data-expand]");
  if (x) {
    x.classList.toggle("open");
    return;
  }
  x = t("[data-toggle-open]");
  if (x) {
    x.classList.toggle("open");
    return;
  }
  x = t("[data-tools]");
  if (x && route.v === "chat") {
    const k = x.dataset.tools ?? "";
    if (S.open.has(k)) S.open.delete(k);
    else S.open.add(k);
    S.sig = "";
    viewChat(route.id);
    return;
  }
  if (t("[data-more]") && route.v === "chat") {
    S.turns[route.id] = (S.turns[route.id] ?? 10) + 15;
    S.sig = "";
    viewChat(route.id);
    return;
  }
  x = t("[data-all]");
  if (x) {
    S.showAll = x.dataset.all === "1";
    viewChats();
    return;
  }
  if (t("[data-search-all]")) {
    S.search = { q: "", days: "7", res: null, loading: false };
    go(`buscar&q=${encodeURIComponent(S.filter.trim())}`);
    return;
  }
  x = t("[data-days]");
  if (x) {
    S.search.days = x.dataset.days ?? "7";
    if (S.search.q) runSearch(S.search.q, S.search.days);
    else viewSearch();
    return;
  }
  x = t("[data-ptab]");
  if (x && route.v === "project") {
    go(`p=${encodeURIComponent(route.slug)}&t=${x.dataset.ptab}`, { replace: true });
    return;
  }
  x = t("[data-profile]");
  if (x) {
    pickProfile(x.dataset.profile ?? "");
    return;
  }
  if (t("[data-resume]") && route.v === "project") {
    const p = projectBy(route.slug);
    if (p) newWith(prompts.retomar(p), cwdOf(p));
    return;
  }
  x = t("[data-follow]");
  if (x && route.v === "thread") {
    const p = projectBy(route.slug);
    const h = p?.hilos.find((y) => y.file === x?.dataset.follow);
    if (p && h) newWith(prompts.hilo(p, h), cwdOf(p));
    return;
  }
  x = t("[data-step]");
  if (x && route.v === "project") {
    const p = projectBy(route.slug);
    const step = plain(p?.proximos[Number(x.dataset.step)]);
    if (p) newWith(prompts.nuevo(p, threadName(step) || "paso", step), cwdOf(p));
    return;
  }
  x = t("[data-jefe-mode]");
  if (x) {
    store.set("m-jefe-modo", x.dataset.jefeMode ?? "");
    paintJefeMode();
    /** @type {JefeForm | null} */ ($("#f-jefe"))?.text.focus();
    return;
  }
  if (t("[data-jarvis-new]")) {
    if (confirm("¿Empezar una conversación nueva con Jarvis? La anterior queda archivada."))
      jefePost("/api/jarvis/nuevo", {}).then((r) =>
        toast(r.ok ? "Listo: el próximo mensaje empieza de cero" : `No se pudo: ${jefeReason(r)}`, 3500),
      );
    return;
  }
  // The links Jarvis leaves: [Abrir chat](/?chat=<id>) opens that conversation, without reloading.
  x = t('a[href^="/?chat="]');
  if (x) {
    e.preventDefault();
    go(`s=${new URLSearchParams((x.getAttribute("href") ?? "").slice(1)).get("chat")}`);
    return;
  }
  if (t("[data-jefe-all]")) {
    launchAllTasks();
    return;
  }
  if (t("[data-jefe-one]") && jefeState?.ops[0]) {
    jefeSheet({ fuente: "modelo", decision: jefeState.ops[0] });
    return;
  }
  x = t("[data-jefe-op]");
  if (x) {
    launchJefe(Number(x.dataset.jefeOp));
    return;
  }
  if (t("[data-jefe-hand]") && jefeState) {
    closeSheet();
    newWith(jefeState.texto, jefeState.ops[0]?.cwd ?? null);
    return;
  }
  x = t("[data-go]");
  if (x) {
    go(x.dataset.go ?? "");
    return;
  }
  x = t("#tabs [data-tab]");
  if (x) {
    const tab = x.dataset.tab;
    if (TAB[route.v] === tab && TAB_ROOT.has(route.v)) {
      window.scrollTo({ top: 0, behavior: "smooth" }); // the tab's own first view: back to its top
      return;
    }
    history.replaceState({}, "", tab === "inicio" ? location.pathname : `#${tab}`);
    route = readRoute();
    S.sig = "";
    window.scrollTo(0, 0);
    refresh(true);
  }
});
document.addEventListener("submit", (e) => {
  const form = e.target instanceof HTMLFormElement ? e.target : null;
  if (!form) return;
  if (form.id === "composer") {
    sendComposer(e);
    return;
  }
  e.preventDefault();
  if (form.id === "f-jefe") jefe(/** @type {JefeForm} */ (form));
  if (form.id === "f-new") launch(form);
  if (form.id === "f-search") {
    const input = /** @type {HTMLInputElement} */ (form.elements.namedItem("q"));
    const q = input.value;
    runSearch(q);
    input.blur();
    history.replaceState(history.state, "", `#buscar&q=${encodeURIComponent(q.trim())}`);
  }
});
document.addEventListener("input", (e) => {
  const el = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement ? e.target : null;
  if (el?.id === "filter") {
    S.filter = el.value;
    viewChats();
  }
  if (el?.id === "text") {
    autosize();
    saveDraft();
  }
  if (el?.closest("#f-jefe")) {
    try {
      sessionStorage.setItem("m-jefe", el.value);
    } catch {
      /* no storage */
    }
  }
});
document.addEventListener("keydown", (e) => {
  const el = e.target instanceof HTMLElement ? e.target : null;
  if (el?.closest("#f-jefe") && e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) {
    e.preventDefault();
    /** @type {HTMLFormElement | null} */ (/** @type {HTMLTextAreaElement} */ (el).form)?.requestSubmit();
  }
});
textBox().addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) {
    e.preventDefault();
    sendComposer();
  }
});
$("#back").addEventListener("click", back);
$("#act-search").addEventListener("click", () => go("buscar"));
$("#act-menu").addEventListener("click", () => (route.v === "chat" ? sheetChat() : sheetMenu()));
$("#fab").addEventListener("click", () => go("nueva"));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && route.v !== "new" && route.v !== "search") refresh();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#sheet").hidden) closeSheet();
});

// Draft per chat: saved while typing (input event) and restored when entering another chat.
let previousChat = "";
function chatChanged() {
  const k = route.v === "chat" ? route.id : "";
  if (k !== previousChat) {
    previousChat = k;
    loadDraft();
  }
}
window.addEventListener("popstate", chatChanged);
window.addEventListener("hashchange", chatChanged);
refresh(true).then(chatChanged);
