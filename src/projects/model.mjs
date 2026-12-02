/**
 * Pseudoproyectos — lectura. flujos/<proyecto>/ficha.md + hilos/*.md, cruzados con las sesiones de Claude Code.
 * Las escrituras estan en cambios.mjs (todas pasan por el historial en git).
 * Formato de reserva: "- [AAAA-MM-DD HH:MM] hilo · repo/ruta · motivo". Vence a las RESERVATION_HOURS horas.
 */
import fs from "node:fs";
import path from "node:path";
import { CLAUDE_HOME, LIMITS, PROJECTS_DIR, RESERVATION_HOURS as STALE_H } from "../config.mjs";
import { isIncognito, openUrl, summarizeTranscript } from "../sessions/index.mjs";

/** @typedef {ReturnType<typeof import("../sessions/index.mjs").collectSessions>["sessions"][number]} SessionRow */
/** @typedef {{ raw: string, at: string | null, age_h: number | null, stale: boolean, hilo: string, target: string, motivo: string }} Reservation A line of "En curso / reservas". */
/** @typedef {{ id: number, vinculada?: string }} StoryLink A work item linked to a project (more fields once the route adds the ADO info). */
/** @typedef {{ id: string, hilo?: string | null, asignada?: string | null }} ChatAssignment A session assigned by hand in the panel. */
/** @typedef {{ resuelto: string | null, reabierto: string | null }} ThreadMark The manual marks of one thread (ISO times), see thread-states.mjs. */
/** @typedef {"normal" | "turnos" | "solo_input"} AlertMode Alerts of a project: normal = the browser's own; turnos = also whenever a chat ends a turn; solo_input = only when it needs you. */
/** @typedef {{ etiquetas: string[], historias: StoryLink[], chats: ChatAssignment[], hilos: Record<string, ThreadMark>, archivado: string | null, avisos: AlertMode, perfil: string | null }} ProjectMeta proyecto.json, validated. */
/** @typedef {{ path: string, exists: boolean, chars: number, mtime: string | null, over: boolean, markdown: string }} ProjectInstructions instrucciones.md of a project (the text goes out apart, GET /api/flujos/texto?file=@instrucciones). */
/** @typedef {{ session_id: string, title: string | null, state: string, alive: boolean, open_url: string, last_activity: string | null, via?: string }} SessionInfo The session a thread names as its origin (or its live chat). */
/** @typedef {{ sid: string, project: string, hilo: string, since: string }} ScribeRunning What the scribe is working on now (scribe.mjs). */
/** @typedef {{ on: boolean, last_run: string | null, pending_kb: number, sessions: number, running: boolean, error: string | null, cost_usd: number, passes: number, forced: boolean }} ScribeThreadStatus Added to each thread by annotate(). */
/** @typedef {{ session_id: string, title: string | null, state: string, alive: boolean, open_url: string, last_activity: string | null, hilo: string | null, first_prompt: string, asks_question: boolean, prs: import("../sessions/transcript.mjs").CitedPr[], note: string | null, note_kind: string | null, via: string, via_us: number | null | undefined, tema?: string | null, resumen?: string | null }} ProjectChat A session that belongs to a project (assigned, origin, named or citing a linked story); the chats of "sueltos" add the topic and the summary of the index (unassigned.mjs). */
/** @typedef {{ name: string, session: string, estado: string, file: string, exists: boolean, chars: number, over: boolean, mtime: string | null, markdown: string, session_info: SessionInfo | null, chats: ProjectChat[], escriba?: ScribeThreadStatus, overview?: import("./thread-states.mjs").ThreadOverview }} Thread A thread (hilos/*.md) with its table row and live state; `overview` is its state (annotateStates). */
/** @typedef {{ slug: string, title: string, updated: string | null, estado: string, path: string, ficha_path: string, ficha_chars: number, ficha_over: boolean, ficha_mtime: string | null, markdown: string, bloqueos: string[], inconsistencias: string[], proximos: string[], reservas: Reservation[], hilos: Thread[], chats: ProjectChat[], etiquetas: string[], historias: StoryLink[], asignadas: ChatAssignment[], hilos_meta: Record<string, ThreadMark>, archivado: string | null, avisos: AlertMode, perfil: string | null, instrucciones: ProjectInstructions, us_detectadas: number[], overview?: import("./thread-states.mjs").ProjectOverview, sueltos?: true }} Project One project card (GET /api/flujos, without the markdown after lightening); `overview` counts its threads per state; `sueltos` marks the special project that gathers the chats no other project took. */
/** @typedef {{ dir: string, limits: typeof LIMITS, stale_hours: number, projects: Project[], generated_at: string, escriba?: { on: boolean, model: string, running: ScribeRunning | null, sueltos: import("./unassigned.mjs").UnassignedStatus } }} ProjectsList What listProjects returns (annotate() in scribe.mjs adds `escriba`). */

export { LIMITS, PROJECTS_DIR };
/** The special project that gathers the chats without a project (its index is written by unassigned.mjs). */
export const UNASSIGNED = "sueltos";
export const SLUG = /^[\w.-]+$/;
/** A thread file is a plain name inside hilos/: no folder part, no leading dot (so no "..", nothing outside). */
export const THREAD_FILE = /^[\w-][\w.-]*\.md$/;

/**
 * A text file with the carriage returns removed, or null when it cannot be read.
 * @param {string} p
 * @returns {string | null}
 */
export const read = (p) => {
  try {
    return fs.readFileSync(p, "utf8").replace(/\r/g, "");
  } catch {
    return null;
  }
};

/**
 * Secciones "## Titulo" -> lineas. La clave es el titulo en minuscula sin acentos.
 * @param {string} md
 * @returns {Record<string, string[]>}
 */
export function sections(md) {
  /** @type {Record<string, string[]>} */
  const out = {};
  let cur = "_";
  for (const l of md.split("\n")) {
    const h = l.match(/^##\s+(.+?)\s*$/);
    if (h) {
      cur = norm(h[1]);
      out[cur] = [];
      continue;
    }
    out[cur] ??= [];
    out[cur].push(l);
  }
  return out;
}
/** @param {string} s */
export const norm = (s) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
/**
 * @param {Record<string, string[]>} secs
 * @param {string} prefix
 * @returns {string[]}
 */
const find = (secs, prefix) => {
  const key = Object.keys(secs).find((k) => k.startsWith(prefix));
  return key === undefined ? [] : (secs[key] ?? []);
};
const EMPTY = /^\(?(ningun[oa]s?|vac[ií]o|nada|—)\)?\.?$/i; // "(ninguno)", "(vacío)": marcadores, no elementos
/** @param {string[]} lines */
const bullets = (lines) =>
  lines
    .filter((l) => /^\s*(-|\d+\.)\s+/.test(l))
    .map((l) => l.replace(/^\s*(-|\d+\.)\s+/, "").trim())
    .filter((b) => !EMPTY.test(b));
/** @param {string} row */
export const cells = (row) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

/**
 * A thread as the table names it, before its file is read (listProjects fills in the rest).
 * @param {string} name
 * @param {string} session
 * @param {string} estado
 * @param {string} file
 * @returns {Thread}
 */
const newThread = (name, session, estado, file) => ({
  name,
  session,
  estado,
  file,
  exists: false,
  chars: 0,
  over: false,
  mtime: null,
  markdown: "",
  session_info: null,
  chats: [],
});

/**
 * @param {string[]} lines
 * @returns {Reservation[]}
 */
function parseReservas(lines) {
  const now = Date.now();
  // "(vacío) Formato: …" y "Formato: …" son la linea de ejemplo de la plantilla, no reservas.
  return bullets(lines)
    .filter((b) => !/^\(vac[ií]o\)/i.test(b) && !/^formato\s*:/i.test(b))
    .map((raw) => {
      const m = raw.match(/^\*{0,2}\[?(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})\]?\*{0,2}\s*[·|-]?\s*(.*)$/);
      const at = m ? new Date(`${m[1]}T${m[2]}:00`) : null;
      const parts = (m ? m[3] : raw)
        .split("·")
        .map((s) => s.trim())
        .filter(Boolean);
      const age_h = at && !Number.isNaN(at.getTime()) ? (now - at.getTime()) / 36e5 : null;
      return {
        raw,
        at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
        age_h,
        stale: age_h === null || age_h > STALE_H,
        hilo: parts[0] ?? "",
        target: parts[1] ?? "",
        motivo: parts.slice(2).join(" · "),
      };
    });
}

/**
 * @param {string[]} lines
 * @returns {{ name: string, session: string, estado: string, file: string | null }[]}
 */
function parseHilosTable(lines) {
  const rows = lines.filter((l) => /^\s*\|/.test(l)).map(cells);
  return rows
    .slice(2)
    .filter((r) => r.length >= 3)
    .map((r) => ({
      name: r[0].replace(/[`*]/g, ""),
      session: (r[1].match(/[0-9a-f]{8}/i) ?? [""])[0].toLowerCase(),
      estado: r[2],
      file: (r[3]?.match(/\(([^)]+\.md)\)/) ?? [])[1] ?? null,
    }));
}

/** proyecto.json: metadatos estructurados que maneja el panel (no los reescribe la consolidacion de la ficha). */
export const META_FILE = "proyecto.json";
/**
 * @param {string} slug
 * @returns {ProjectMeta}
 */
export function readMeta(slug) {
  /** @type {Record<string, unknown>} */
  let m = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, slug, META_FILE), "utf8"));
    // A file holding null (or a number) is no metadata: reading a field off it would throw and break every project.
    if (typeof parsed === "object" && parsed !== null) m = parsed;
  } catch {}
  /** @type {string[]} */
  const etiquetas = Array.isArray(m.etiquetas) ? m.etiquetas.filter((t) => typeof t === "string") : [];
  /** @type {StoryLink[]} */
  const historias = Array.isArray(m.historias) ? m.historias.filter((h) => Number.isInteger(h?.id)) : [];
  // Sesiones asignadas a mano desde el panel (una sesion pertenece a un solo proyecto).
  /** @type {ChatAssignment[]} */
  const chats = Array.isArray(m.chats) ? m.chats.filter((c) => SID_RE.test(String(c?.id ?? ""))) : [];
  // Manual marks per thread (resolved / reopened, see thread-states.mjs) and the project's settings. A key that is no
  // plain name is dropped: it can never be a thread.
  /** @type {Record<string, ThreadMark>} */
  const hilos = {};
  const rawThreads = m.hilos;
  if (typeof rawThreads === "object" && rawThreads !== null && !Array.isArray(rawThreads))
    for (const [k, v] of Object.entries(rawThreads)) {
      if (!SLUG.test(k) || typeof v !== "object" || v === null) continue;
      const mark = /** @type {Record<string, unknown>} */ (v);
      hilos[k] = {
        resuelto: typeof mark.resuelto === "string" ? mark.resuelto : null,
        reabierto: typeof mark.reabierto === "string" ? mark.reabierto : null,
      };
    }
  const archivado = typeof m.archivado === "string" ? m.archivado : null;
  const avisos = ALERT_MODES.find((a) => a === m.avisos) ?? "normal";
  const perfil = typeof m.perfil === "string" && /^[a-z]{2,20}$/.test(m.perfil) ? m.perfil : null;
  return { etiquetas, historias, chats, hilos, archivado, avisos, perfil };
}
/** @type {AlertMode[]} The alert modes of a project: normal = the browser's own; turnos = also whenever a chat ends a turn; solo_input = only when it needs you. */
export const ALERT_MODES = ["normal", "turnos", "solo_input"];
/** The project's fixed rules. The scribe only ADDS to "## Reglas aprendidas"; the rest is by hand. The prompts of new chats cite them. */
export const INSTRUCTIONS_FILE = "instrucciones.md";
const SID_RE = /^[0-9a-f-]{36}$/i;
const AB = /\bAB#(\d{4,7})\b/g;
/** @param {unknown} text */
export const abIds = (text) => [...String(text ?? "").matchAll(AB)].map((x) => Number(x[1]));

// Sesiones origen viejas (fuera de la ventana de 7 dias): se buscan por su ID en las transcripciones.
// Indice prefijo -> archivo, refrescado cada 5 minutos (son ~40 carpetas).
/** @type {{ at: number, map: Map<string, string> }} */
let idx = { at: 0, map: new Map() };
function indiceTranscripciones() {
  if (Date.now() - idx.at < 5 * 60_000) return idx.map;
  /** @type {Map<string, string>} */
  const map = new Map();
  const root = path.join(CLAUDE_HOME, "projects");
  /** @type {fs.Dirent[]} */
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {}
  for (const d of dirs) {
    /** @type {string[]} */
    let files = [];
    try {
      files = fs.readdirSync(path.join(root, d.name));
    } catch {
      continue;
    }
    for (const f of files)
      if (/^[0-9a-f-]{36}\.jsonl$/i.test(f)) map.set(f.slice(0, 36).toLowerCase(), path.join(root, d.name, f));
  }
  idx = { at: Date.now(), map };
  return map;
}
/**
 * @param {string} prefix
 * @returns {SessionInfo | null}
 */
function sesionArchivada(prefix) {
  for (const [id, file] of indiceTranscripciones()) {
    if (!id.startsWith(prefix)) continue;
    /** @type {fs.Stats | null} */
    let st = null;
    try {
      st = fs.statSync(file);
    } catch {
      return null;
    }
    /** @type {string | null} */
    let title = null;
    try {
      title = summarizeTranscript(file)?.title ?? null;
    } catch {}
    return {
      session_id: id,
      title,
      state: "cerrada",
      alive: false,
      open_url: openUrl(id),
      last_activity: st.mtime.toISOString(),
      via: "archivo",
    };
  }
  return null;
}

/**
 * sesion (minuscula) -> { project, hilo } de todas las asignaciones hechas en el panel.
 * @param {string[]} [slugs]
 * @returns {Map<string, { project: string, hilo: string | null, asignada: string | null }>}
 */
export function assignmentMap(slugs) {
  if (!slugs) {
    try {
      slugs = fs
        .readdirSync(PROJECTS_DIR, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => d.name);
    } catch {
      slugs = [];
    }
  }
  /** @type {Map<string, { project: string, hilo: string | null, asignada: string | null }>} */
  const map = new Map();
  for (const slug of slugs)
    for (const c of readMeta(slug).chats)
      map.set(c.id.toLowerCase(), { project: slug, hilo: c.hilo ?? null, asignada: c.asignada ?? null });
  return map;
}

/**
 * @param {string} prefix
 * @param {SessionRow[]} sessions
 * @returns {SessionInfo | null}
 */
function sessionInfo(prefix, sessions) {
  if (!prefix) return null;
  const s = sessions.find((x) => x.session_id.toLowerCase().startsWith(prefix));
  if (!s) return sesionArchivada(prefix);
  return {
    session_id: s.session_id,
    title: s.title,
    state: s.state,
    alive: !!s.pid,
    open_url: s.open_url,
    last_activity: s.last_activity,
  };
}

/**
 * One chat of a project's list.
 * @param {SessionRow} s
 * @param {{ hilo: string | null, via: string, via_us: number | null | undefined }} link how it got into the project
 * @returns {ProjectChat}
 */
const chatRow = (s, { hilo, via, via_us }) => ({
  session_id: s.session_id,
  title: s.title ?? s.auto_title,
  state: s.state,
  alive: !!s.pid,
  open_url: s.open_url,
  last_activity: s.last_activity,
  hilo,
  first_prompt: String(s.first_prompt ?? "").slice(0, 160),
  asks_question: !!s.asks_question,
  prs: s.prs ?? [],
  note: s.note ?? null,
  note_kind: s.note_kind ?? null,
  via,
  via_us,
});

/**
 * @param {SessionRow[]} [sessions]
 * @returns {ProjectsList}
 */
export function listProjects(sessions = []) {
  /** @type {fs.Dirent[]} */
  let dirs = [];
  try {
    dirs = fs
      .readdirSync(PROJECTS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && SLUG.test(d.name) && !d.name.startsWith("."));
  } catch {}
  /** @type {Project[]} */
  const projects = [];
  const asignadas = assignmentMap(dirs.map((d) => d.name));
  for (const d of dirs) {
    const base = path.join(PROJECTS_DIR, d.name);
    const ficha = read(path.join(base, "ficha.md"));
    if (ficha === null) continue;
    const secs = sections(ficha);
    const title = (ficha.match(/^#\s+(.+)$/m)?.[1] ?? d.name).replace(/^Ficha\s*·\s*/i, "");
    const updated = ficha.match(/Actualizada:\s*([^\n]+)/)?.[1]?.trim() ?? null;
    const estadoLines = find(secs, "estado actual");
    const estado = (estadoLines.find((l) => l.trim() && !l.trim().startsWith("|")) ?? "").trim();
    const table = parseHilosTable(find(secs, "hilos"));
    // Hilos = los de la tabla + cualquier .md de hilos/ que no este en la tabla.
    /** @type {string[]} */
    let files = [];
    try {
      files = fs.readdirSync(path.join(base, "hilos")).filter((f) => f.endsWith(".md"));
    } catch {}
    const byFile = new Map(files.map((f) => [f, true]));
    // A row whose name cannot be a plain file name (for example "../x") is left out: it can never be backed by a
    // thread file, and turning it into a path let the scribe write outside the project (review D1.1, 2026-11-30).
    /** @type {Thread[]} */
    const hilos = table
      .map((h) => newThread(h.name, h.session, h.estado, h.file ? path.basename(h.file) : `${h.name}.md`))
      .filter((h) => THREAD_FILE.test(h.file));
    for (const f of files)
      if (!hilos.some((h) => h.file === f)) hilos.push(newThread(f.replace(/\.md$/, ""), "", "(fuera de la tabla)", f));
    for (const h of hilos) {
      const p = path.join(base, "hilos", h.file);
      const text = byFile.has(h.file) ? read(p) : null;
      /** @type {string | null} */
      let mtime = null;
      try {
        mtime = fs.statSync(p).mtime.toISOString();
      } catch {}
      Object.assign(h, {
        exists: text !== null,
        chars: text?.length ?? 0,
        over: (text?.length ?? 0) > LIMITS.hilo,
        mtime,
        markdown: text ?? "",
        session_info: sessionInfo(h.session, sessions),
      });
    }
    // Chats del proyecto: sesiones cuyo primer mensaje nombra el proyecto (los prompts que copia el panel lo hacen).
    // Si ademas nombran un hilo, se cuelgan de ese hilo; asi un chat hijo nuevo aparece vivo en su hilo.
    const slugRe = new RegExp(`\\b${d.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    // Tambien cuentan las sesiones que citan una historia de usuario vinculada (AB#), aunque no nombren el slug.
    const meta = readMeta(d.name);
    const usIds = new Set(meta.historias.map((h) => h.id));
    // La asignacion hecha en el panel manda: una sesion asignada a otro proyecto no se cuenta aqui aunque lo nombre.
    // Y las sesiones que la tabla de hilos cita como «sesión origen» (columna Sesión): ya son del proyecto.
    // Si una sesion origina varios hilos, se cuelga del primero que no este cerrado.
    const origenDe = (/** @type {string} */ sid) => {
      const hs = hilos.filter((h) => h.session && h.session.length >= 6 && sid.startsWith(h.session.toLowerCase()));
      return hs.find((h) => !/^cerrad/i.test(String(h.estado ?? "").trim())) ?? hs[0] ?? null;
    };
    /** @type {ProjectChat[]} */
    const chats = [];
    // «sueltos» does not look by name or story: it takes what no other project took (built at the end). An incognito
    // chat enters no project.
    for (const s of d.name === UNASSIGNED ? [] : sessions) {
      if (isIncognito(s)) continue;
      const sid = s.session_id.toLowerCase();
      const asig = asignadas.get(sid);
      if (asig && asig.project !== d.name) continue;
      const fp = String(s.first_prompt ?? "");
      const porUs = (s.work_items ?? []).map((w) => w.id).find((id) => usIds.has(id));
      const origen = asig ? null : origenDe(sid);
      if (!asig && !origen && !slugRe.test(fp) && !porUs) continue;
      const hilo = asig
        ? hilos.find((h) => h.name === asig.hilo)
        : (origen ??
          hilos.find((h) => new RegExp(`\\b${h.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(fp)));
      chats.push(
        chatRow(s, {
          hilo: hilo?.name ?? null,
          via: asig ? "asignada" : origen ? "origen" : slugRe.test(fp) ? "nombre" : "us",
          via_us: asig || origen || slugRe.test(fp) ? null : porUs,
        }),
      );
    }
    chats.sort(
      (a, b) =>
        Number(b.alive) - Number(a.alive) || Date.parse(b.last_activity ?? "0") - Date.parse(a.last_activity ?? "0"),
    );
    for (const h of hilos) {
      h.chats = chats.filter((c) => c.hilo === h.name);
      const live = h.chats.find((c) => c.alive);
      if (live && !h.session_info?.alive) h.session_info = { ...live, via: "chat" };
    }
    /** @type {string | null} */
    let fmtime = null;
    try {
      fmtime = fs.statSync(path.join(base, "ficha.md")).mtime.toISOString();
    } catch {}
    const instructionsPath = path.join(base, INSTRUCTIONS_FILE);
    const instructions = read(instructionsPath);
    /** @type {string | null} */
    let instructionsMtime = null;
    try {
      instructionsMtime = fs.statSync(instructionsPath).mtime.toISOString();
    } catch {}
    projects.push({
      slug: d.name,
      title,
      updated,
      estado,
      path: base,
      ficha_path: path.join(base, "ficha.md"),
      ficha_chars: ficha.length,
      ficha_over: ficha.length > LIMITS.ficha,
      ficha_mtime: fmtime,
      markdown: ficha,
      bloqueos: bullets(find(secs, "bloqueos")),
      inconsistencias: bullets(find(secs, "inconsistencias")),
      proximos: bullets(find(secs, "proximos pasos")),
      reservas: parseReservas(find(secs, "en curso")),
      hilos,
      chats,
      etiquetas: meta.etiquetas,
      historias: meta.historias,
      asignadas: meta.chats,
      hilos_meta: meta.hilos,
      archivado: meta.archivado,
      avisos: meta.avisos,
      perfil: meta.perfil,
      instrucciones: {
        path: instructionsPath,
        exists: instructions !== null,
        chars: instructions?.length ?? 0,
        mtime: instructionsMtime,
        over: (instructions?.length ?? 0) > LIMITS.instrucciones,
        markdown: instructions ?? "",
      },
      // AB# que la ficha o los hilos mencionan y aun no estan vinculados: sugerencias para «Vincular».
      us_detectadas: [...new Set([ficha, ...hilos.map((h) => h.markdown)].flatMap(abIds))]
        .filter((id) => !usIds.has(id))
        .slice(0, 12),
    });
  }
  // «sueltos»: the chats no project took (not by assignment, name, story or origin session), except incognito ones.
  const sp = projects.find((p) => p.slug === UNASSIGNED);
  if (sp) {
    const taken = new Set(projects.filter((p) => p !== sp).flatMap((p) => p.chats.map((c) => c.session_id)));
    sp.chats = sessions
      .filter(
        (s) =>
          !taken.has(s.session_id) &&
          !isIncognito(s) &&
          (asignadas.get(s.session_id.toLowerCase())?.project ?? UNASSIGNED) === UNASSIGNED,
      )
      .map((s) =>
        chatRow(s, {
          hilo: null,
          via: asignadas.has(s.session_id.toLowerCase()) ? "asignada" : "suelto",
          via_us: null,
        }),
      )
      .sort(
        (a, b) =>
          Number(b.alive) - Number(a.alive) || Date.parse(b.last_activity ?? "0") - Date.parse(a.last_activity ?? "0"),
      );
    sp.sueltos = true;
  }
  projects.sort(
    (a, b) =>
      b.reservas.filter((r) => !r.stale).length - a.reservas.filter((r) => !r.stale).length ||
      Date.parse(b.ficha_mtime ?? "0") - Date.parse(a.ficha_mtime ?? "0"),
  );
  return { dir: PROJECTS_DIR, limits: LIMITS, stale_hours: STALE_H, projects, generated_at: new Date().toISOString() };
}
