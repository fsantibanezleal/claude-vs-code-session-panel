/**
 * "Jefe" (the router): a free message becomes a decision of where it goes (upstream feat/jefe 0831575 and 474a8da).
 * The panel launches the session and takes you to it.
 *
 * 1. A compact catalog of the active projects (slug, title, state, threads with their goal) plus hints from the score
 *    of suggest.mjs (name, AB#, words of the title).
 * 2. One query to Haiku (same isolation as the scribe: no tools, no MCP, no CLAUDE.md) that answers a JSON with the
 *    decision, its confidence and up to 2 alternatives.
 * 3. The answer is validated against what exists: a real project, a real thread to follow, a free name for a new thread.
 *    When the model fails, the decision comes from the hints (low confidence: the panel asks).
 *
 * The panel launches on its own only according to isAutomatic() (confidence and alternatives; never to create a
 * project); otherwise it shows the options. The wire format is upstream's: JSON fields and action names stay Spanish.
 */
import path from "node:path";
import { abIds, PROJECTS_DIR, sections, UNASSIGNED } from "./model.mjs";
import { suggestAssignments } from "./suggest.mjs";

/** @typedef {import("./model.mjs").Project} Project */
/** @typedef {import("./model.mjs").ProjectsList} ProjectsList */
/**
 * What the router needs of a project list (a ProjectsList from listProjects, or a hand-made one in the tests).
 * @typedef {{ projects: Project[] }} Catalog
 */
/**
 * What the router reads of a session row (after markEngine).
 * @typedef {object} RouterSession
 * @property {string} session_id
 * @property {string | null} [cwd]
 * @property {string | null} [motor] vscode | panel | otro
 * @property {number | null} [pid]
 * @property {string} [state]
 * @property {boolean} [incognito]
 * @property {string | null} [last_activity]
 * @property {string | null} [custom_title]
 * @property {string | null} [title]
 * @property {string | null} [auto_title]
 * @property {string | null} [first_prompt]
 */
/**
 * A chat the router can write to.
 * @typedef {object} OpenChat
 * @property {string} id
 * @property {string} id8
 * @property {string} titulo
 * @property {string | undefined} estado
 * @property {string | null | undefined} motor
 * @property {string | null} proyecto
 * @property {string | null} hilo
 */
/**
 * One destination (the wire format of POST /api/jefe: an option the person can pick).
 * @typedef {object} RouteOption
 * @property {string} accion enviar_chat | seguir_hilo | hilo_nuevo | retomar | proyecto_nuevo | suelto
 * @property {string} motivo
 * @property {string} [chat] full session id (enviar_chat)
 * @property {string} [chat_titulo]
 * @property {string} [chat_estado]
 * @property {string | null} [motor]
 * @property {string | null} [proyecto]
 * @property {string | null} [hilo]
 * @property {string} [hilo_file]
 * @property {string} [hilo_nuevo]
 * @property {string} [proyecto_nuevo]
 * @property {string} [titulo]
 * @property {string} [cwd]
 * @property {number} [confianza]
 * @property {unknown} [info] what the page needs to build the first message (added by the route)
 */
/** @typedef {{ texto: string, decision: RouteOption }} RouteTask One of several tasks of a message, with its own destination. */
/** @typedef {{ ok: true, text: string, cost?: number } | { ok: false, error?: string }} ModelResult */
/** @typedef {(prompt: string, system: string) => Promise<ModelResult>} ModelFn The model query (injectable in the tests). */
/**
 * The decision of {@link route}.
 * @typedef {object} RouteResult
 * @property {true} ok
 * @property {RouteOption} decision
 * @property {RouteOption[]} alternativas
 * @property {RouteTask[]} tareas only when there are two or more
 * @property {"modelo" | "pistas"} fuente
 * @property {string | null} error
 * @property {boolean} auto
 * @property {number} cost
 */

export const THRESHOLD = 0.75;
export const SURE = 0.85;
export const ACTIONS = ["enviar_chat", "seguir_hilo", "hilo_nuevo", "retomar", "proyecto_nuevo", "suelto"];
const MAX_CHATS = 25;
const CHAT_HOURS = 48;
const MAX_CATALOG = 14_000;
/**
 * @param {unknown} s
 * @param {number} n
 */
const clip = (s, n) => {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
/** @param {unknown} t */
export const freeSlug = (t) =>
  String(t ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
/**
 * @param {unknown} x
 * @returns {Record<string, unknown> | null}
 */
const rec = (x) =>
  typeof x === "object" && x !== null && !Array.isArray(x) ? /** @type {Record<string, unknown>} */ (x) : null;
/** @param {unknown} x */
const text = (x) => (typeof x === "string" ? x : x == null ? "" : String(x));
/** @param {unknown} ms @returns {number} */
const when = (ms) => Date.parse(String(ms ?? 0)) || 0;

/**
 * First useful line of a section of a markdown.
 * @param {unknown} md
 * @param {string} title
 */
function firstLine(md, title) {
  const s = sections(String(md ?? ""));
  const k = Object.keys(s).find((x) => x.startsWith(title));
  return (k ? (s[k] ?? []) : []).map((l) => l.trim()).find((l) => l && !l.startsWith("|")) ?? "";
}

/**
 * Projects the router may pick (no archived ones; "sueltos" is an action of its own).
 * @param {Catalog | undefined} flujos
 */
export const eligible = (flujos) => (flujos?.projects ?? []).filter((p) => !p.archivado && p.slug !== UNASSIGNED);

/**
 * Compact text of the projects for the model: the recent ones first, cut at MAX_CATALOG.
 * @param {Catalog} flujos
 */
export function catalog(flujos) {
  const ps = [...eligible(flujos)].sort((a, b) => when(b.ficha_mtime) - when(a.ficha_mtime));
  let out = "";
  for (const p of ps) {
    const hilos = (p.hilos ?? []).map((h) => {
      const closed = p.hilos_meta?.[h.name]?.resuelto || /cerrad|resuelt/i.test(String(h.estado ?? ""));
      const goal = firstLine(h.markdown, "objetivo");
      return `  - hilo ${h.name}${closed ? " [cerrado]" : ""}: ${clip(goal || h.estado, 140)}`;
    });
    const stories = /** @type {{ id: number, title?: string }[]} */ (p.historias ?? []);
    const block = [
      `## ${p.slug} — ${clip(p.title, 90)}`,
      p.estado ? `estado: ${clip(p.estado, 220)}` : "",
      p.etiquetas?.length ? `etiquetas: ${p.etiquetas.join(", ")}` : "",
      stories.length ? `historias: ${stories.map((h) => `AB#${h.id} ${clip(h.title, 50)}`).join("; ")}` : "",
      p.proximos?.length
        ? `próximos: ${p.proximos
            .slice(0, 3)
            .map((x) => clip(x, 90))
            .join(" · ")}`
        : "",
      ...hilos,
    ]
      .filter(Boolean)
      .join("\n");
    if (out.length + block.length > MAX_CATALOG) break;
    out += `${block}\n\n`;
  }
  return out.trim();
}

/**
 * Hints by score (suggest.mjs), treating the message as the first message of a session.
 * @param {string} message
 * @param {Catalog} flujos
 */
export function hints(message, flujos) {
  const fake = /** @type {import("./model.mjs").SessionRow} */ (
    /** @type {unknown} */ ({
      session_id: "jefe",
      first_prompt: message,
      title: "",
      repos: [],
      edited_files: [],
      work_items: abIds(message).map((id) => ({ id })),
    })
  );
  const r = suggestAssignments(
    [fake],
    /** @type {ProjectsList} */ (/** @type {unknown} */ ({ projects: eligible(flujos) })),
  );
  const a = r.jefe;
  return (a && "sugerencias" in a ? a.sugerencias : []).filter((s) => s.score >= 3);
}

/**
 * Chats that can be written to now: panel sessions (even asleep: they resume) or live VS Code ones, of the last
 * CHAT_HOURS hours, without the scribe's and without those of another process. `sessions` already went through markEngine.
 * @param {RouterSession[]} [sessions]
 * @param {Catalog} [flujos]
 * @returns {OpenChat[]}
 */
export function openChats(sessions = [], flujos = { projects: [] }) {
  /** @type {Map<string, { proyecto: string, hilo: string | null }>} */
  const of = new Map();
  for (const p of flujos.projects ?? [])
    for (const c of p.chats ?? []) if (!p.sueltos) of.set(c.session_id, { proyecto: p.slug, hilo: c.hilo ?? null });
  const since = Date.now() - CHAT_HOURS * 3600_000;
  return sessions
    .filter(
      (s) =>
        (s.motor === "panel" || (s.motor === "vscode" && s.pid)) &&
        s.state !== "cerrada" &&
        !s.incognito &&
        when(s.last_activity) >= since,
    )
    .sort((a, b) => when(b.last_activity) - when(a.last_activity))
    .slice(0, MAX_CHATS)
    .map((s) => ({
      id: s.session_id,
      id8: s.session_id.slice(0, 8),
      titulo: clip(s.custom_title || s.title || s.auto_title || s.first_prompt, 80),
      estado: s.state,
      motor: s.motor,
      ...(of.get(s.session_id) ?? { proyecto: null, hilo: null }),
    }));
}

export const ROUTER_SYSTEM = `Eres el enrutador de un panel de proyectos. Recibes la lista de proyectos (con sus hilos de trabajo) y un mensaje del usuario. Decides a dónde va ese mensaje. Responde SOLO un objeto JSON, sin texto ni bloque de código.`;

/**
 * @param {string} message
 * @param {string} cat
 * @param {ReturnType<typeof hints>} ps
 * @param {OpenChat[]} [chats]
 */
export function buildRouterPrompt(message, cat, ps, chats = []) {
  return `PROYECTOS
${cat || "(no hay proyectos)"}

CHATS ABIERTOS (se les puede escribir)
${chats.length ? chats.map((c) => `- chat ${c.id8} · ${c.proyecto ? `${c.proyecto}${c.hilo ? `/${c.hilo}` : ""}` : "sin proyecto"} · ${c.estado} · ${c.titulo}`).join("\n") : "(ninguno)"}

PISTAS POR PALABRAS (pueden fallar): ${ps.length ? ps.map((s) => `${s.project}${s.hilo ? `/${s.hilo}` : ""} (${s.motivos.join(", ")})`).join("; ") : "ninguna"}

MENSAJE DEL USUARIO
<<<
${message}
>>>

ACCIONES
- enviar_chat: el mensaje es para un chat que ya está abierto: lo nombra («dile al chat de…», «en el chat de…») o continúa justo lo que ese chat está haciendo y el chat espera turno. Da "chat": su id de 8 caracteres. Si hay duda, prefiere seguir_hilo.
- seguir_hilo: el mensaje continúa un hilo que ya existe (aunque esté cerrado, si es claramente lo mismo). Da "hilo" exacto.
- hilo_nuevo: es del proyecto pero es una línea de trabajo nueva. Da "hilo_nuevo": nombre corto en minúsculas con guiones (2 a 5 palabras, sin el nombre del proyecto).
- retomar: pregunta por el estado general del proyecto («en qué estamos», «qué sigue») sin tarea concreta.
- proyecto_nuevo: es un tema grande que no calza con ningún proyecto. Da "proyecto_nuevo": slug (minúsculas, guiones o _) y "titulo".
- suelto: tarea corta o suelta que no pertenece a ningún proyecto.

FORMATO
{"accion":"…","chat":"id8 o null","proyecto":"slug o null","hilo":"nombre o null","hilo_nuevo":"nombre o null","proyecto_nuevo":"slug o null","titulo":"o null","confianza":0.0,"motivo":"una frase en español","alternativas":[{"accion":"…","chat":"…","proyecto":"…","hilo":"…","hilo_nuevo":"…","motivo":"…"}],"tareas":[]}

REGLAS
1. Usa solo slugs y nombres de hilo que aparecen arriba (salvo hilo_nuevo y proyecto_nuevo).
2. confianza: 0.9 si el mensaje nombra el proyecto o el hilo o el tema es inequívoco; 0.6 si dudas entre dos; 0.3 si casi adivinas.
3. Hasta 2 alternativas distintas de la principal, las más probables.
4. tareas: SOLO si el mensaje pide 2 o más tareas independientes que van a lugares distintos. Entonces cada elemento es {"texto":"la parte del mensaje de esa tarea, completa", "accion":…, "chat":…, "proyecto":…, "hilo":…, "hilo_nuevo":…, "proyecto_nuevo":…, "titulo":…, "motivo":…} y la decisión principal es la de la primera tarea. Si es una sola tarea: [].`;
}

/**
 * The first JSON object of the model's answer.
 * @param {unknown} t
 * @returns {Record<string, unknown> | null}
 */
export function readJson(t) {
  const s = String(t ?? "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  const i = s.indexOf("{");
  const j = s.lastIndexOf("}");
  if (i < 0 || j <= i) return null;
  try {
    return rec(JSON.parse(s.slice(i, j + 1)));
  } catch {
    return null;
  }
}

/**
 * Fits an option to what exists. null when it is not valid.
 * @param {unknown} option
 * @param {Catalog} flujos
 * @param {OpenChat[]} [chats]
 * @returns {RouteOption | null}
 */
export function normalize(option, flujos, chats = []) {
  const o = rec(option);
  if (!o || typeof o.accion !== "string" || !ACTIONS.includes(o.accion)) return null;
  const ps = eligible(flujos);
  /** @type {RouteOption} */
  const base = { accion: o.accion, motivo: clip(o.motivo, 240) };
  if (o.accion === "suelto") return base;
  if (o.accion === "enviar_chat") {
    const k = text(o.chat).trim().toLowerCase();
    const c = k.length >= 6 ? chats.find((x) => x.id.startsWith(k)) : null;
    return c
      ? {
          ...base,
          chat: c.id,
          chat_titulo: c.titulo,
          chat_estado: c.estado,
          motor: c.motor,
          proyecto: c.proyecto,
          hilo: c.hilo,
        }
      : null;
  }
  if (o.accion === "proyecto_nuevo") {
    const slug = freeSlug(o.proyecto_nuevo ?? o.proyecto).replace(/-/g, "_");
    if (!/^[a-z0-9][a-z0-9_-]{2,60}$/.test(slug)) return null;
    if (ps.some((p) => p.slug === slug)) return { ...base, accion: "retomar", proyecto: slug };
    return { ...base, proyecto_nuevo: slug, titulo: clip(o.titulo || slug.replace(/[_-]/g, " "), 80) };
  }
  const p = ps.find((x) => x.slug === o.proyecto);
  if (!p) return null;
  const r = { ...base, proyecto: p.slug };
  if (o.accion === "seguir_hilo") {
    const h = p.hilos.find((x) => x.name === o.hilo) ?? p.hilos.find((x) => freeSlug(x.name) === freeSlug(o.hilo));
    return h ? { ...r, hilo: h.name, hilo_file: h.file } : { ...r, accion: "retomar" };
  }
  if (o.accion === "hilo_nuevo") {
    const n = freeSlug(o.hilo_nuevo ?? o.hilo);
    if (n.length < 3) return { ...r, accion: "retomar" };
    const already = p.hilos.find((x) => freeSlug(x.name) === n);
    return already
      ? { ...r, accion: "seguir_hilo", hilo: already.name, hilo_file: already.file }
      : { ...r, hilo_nuevo: n };
  }
  return r;
}

/** @param {RouteOption} o */
const key = (o) =>
  [o.accion, o.chat ?? "", o.proyecto ?? o.proyecto_nuevo ?? "", o.hilo ?? o.hilo_nuevo ?? ""].join("|");

/**
 * The folder a session runs in: the one of the most recent chat of the project; otherwise the one that holds the
 * projects folder.
 * @param {string | null} slug
 * @param {Catalog} flujos
 * @param {RouterSession[]} [sessions]
 * @returns {string}
 */
export function folderOf(slug, flujos, sessions = []) {
  const p = (flujos?.projects ?? []).find((x) => x.slug === slug);
  const cwd = new Map(sessions.map((s) => [s.session_id, s.cwd]));
  const c = [...(p?.chats ?? [])]
    .sort((a, b) => when(b.last_activity) - when(a.last_activity))
    .find((x) => cwd.get(x.session_id));
  return (c && cwd.get(c.session_id)) || path.dirname(path.resolve(PROJECTS_DIR));
}

/**
 * Whether it launches without asking: only with the model's decision, never to create a project, with confidence >=
 * SURE, or >= THRESHOLD when no alternative points to another existing project (doubting between threads of the same
 * project is minor). Writing to a chat that is working is always confirmed.
 * @param {RouteOption} decision
 * @param {RouteOption[]} alts
 * @param {number} confidence
 * @param {string} source
 */
export function isAutomatic(decision, alts, confidence, source) {
  if (
    source !== "modelo" ||
    decision.accion === "proyecto_nuevo" ||
    (decision.accion === "suelto" && confidence < SURE)
  )
    return false;
  if (decision.accion === "enviar_chat" && decision.chat_estado === "trabajando") return false; // no butting into a running turn
  if (confidence >= SURE) return true;
  return confidence >= THRESHOLD && !alts.some((a) => a.proyecto && a.proyecto !== decision.proyecto);
}

/**
 * Decides where the message goes. `model(prompt, system)` answers { ok, text, cost } (injectable in the tests).
 * @param {unknown} message
 * @param {{ flujos: Catalog, sessions?: RouterSession[], model?: ModelFn }} deps
 * @returns {Promise<RouteResult | { ok: false, reason: string }>}
 */
export async function route(message, { flujos, sessions = [], model }) {
  const msg = String(message ?? "").trim();
  if (msg.length < 3) return { ok: false, reason: "no_text" };
  const ps = hints(msg, flujos);
  const chats = openChats(sessions, flujos);
  /** @type {Record<string, unknown> | null} */
  let j = null;
  let cost = 0;
  /** @type {string | null} */
  let error = null;
  if (model) {
    const r = await model(buildRouterPrompt(msg, catalog(flujos), ps, chats), ROUTER_SYSTEM);
    if (r?.ok) {
      j = readJson(r.text);
      cost = r.cost ?? 0;
      if (!j) error = "respuesta_no_valida";
    } else error = r?.error ?? "modelo";
  }
  let decision = normalize(j, flujos, chats);
  const conf = Math.max(0, Math.min(1, Number(j?.confianza) || 0));
  /** @type {RouteOption[]} */
  const alts = [];
  /** @param {RouteOption | null} o */
  const add = (o) => {
    if (o && (!decision || key(o) !== key(decision)) && !alts.some((a) => key(a) === key(o))) alts.push(o);
  };
  for (const a of Array.isArray(j?.alternativas) ? j.alternativas : []) add(normalize(a, flujos, chats));
  // Hints by words: they complete the alternatives (or stand in for the decision when the model did not answer).
  for (const s of ps)
    add(
      s.hilo
        ? {
            accion: "seguir_hilo",
            proyecto: s.project,
            hilo: s.hilo,
            hilo_file: eligible(flujos)
              .find((p) => p.slug === s.project)
              ?.hilos.find((h) => h.name === s.hilo)?.file,
            motivo: s.motivos.join(", "),
          }
        : { accion: "retomar", proyecto: s.project, motivo: s.motivos.join(", ") },
    );
  const source = decision ? "modelo" : "pistas";
  if (!decision) decision = alts.shift() ?? { accion: "suelto", motivo: "no encontré un proyecto que calce" };
  const confidence = source === "modelo" ? conf : 0.4;
  for (const o of [decision, ...alts]) o.cwd = folderOf(o.proyecto ?? null, flujos, sessions);
  // Several tasks: each with its destination; they are never launched on their own (confirmed together).
  /** @type {RouteTask[]} */
  const tasks = (Array.isArray(j?.tareas) ? j.tareas : [])
    .map((/** @type {unknown} */ t) => {
      const d = normalize(t, flujos, chats);
      const tx = text(rec(t)?.texto).trim();
      return d && tx.length >= 3
        ? { texto: tx, decision: { ...d, cwd: folderOf(d.proyecto ?? null, flujos, sessions) } }
        : null;
    })
    .flatMap((/** @type {RouteTask | null} */ t) => (t ? [t] : []))
    .slice(0, 6);
  const multi = source === "modelo" && tasks.length >= 2;
  return {
    ok: true,
    decision: { ...decision, confianza: confidence },
    alternativas: alts.slice(0, 3),
    tareas: multi ? tasks : [],
    fuente: source,
    error,
    auto: !multi && isAutomatic(decision, alts, confidence, source),
    cost,
  };
}
