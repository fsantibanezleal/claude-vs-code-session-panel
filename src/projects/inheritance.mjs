/**
 * Inheritance of attributes on "Seguir desde la ficha": the new session gets what the previous one had (note and its
 * kind, pinned, auto-accept, own title, project and thread), as if it were the same conversation with a fresh cache
 * (upstream 302baab).
 *
 *   registerInheritance({ parent, project, hilo })   before the new session is opened (POST /api/herencia)
 *   tickInheritance()                                every 5 s: looks for the child and copies the attributes
 *
 * How the child is recognised: its first message says "Continúa la sesión <first 8 characters of the parent>"
 * (promptSiguiente in web/js/session-project.js) and it started after the inheritance was registered. The pending
 * ones are kept in <data>/herencias.json (they survive a panel restart) and expire after PENDING_HOURS hours. The file
 * keys (pendientes, hechas, parent, hija...) are the disk format and stay in Spanish.
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../config.mjs";
import { collectSessions, openSessionsDb, sessionRow, setSessionMeta } from "../sessions/index.mjs";
import { SLUG } from "./model.mjs";

/** @typedef {import("./model.mjs").SessionRow} SessionRow */
/** @typedef {{ note: string | null, note_kind: string | null, pinned: boolean, auto_accept: boolean, custom_title: string | null }} Attributes What a continued session inherits. */
/** @typedef {{ parent: string, at: string, project: string | null, hilo: string | null, atributos: Attributes, titulo: string | null }} PendingInheritance An inheritance waiting for its child. */
/** @typedef {{ parent: string, hija: string, at: string, project: string | null, hilo: string | null, heredado: string[], asignada: boolean }} DoneInheritance An inheritance that was applied. */
/** @typedef {(project: string, child: SessionRow, hilo: string | null) => { ok?: boolean }} AssignChild Puts the child in the parent's project and thread. */

export const PENDING_HOURS = 2;
const FILE = path.join(DATA_DIR, "herencias.json");
const SID = /^[0-9a-f-]{36}$/i;
/**
 * The text that ties a child's first message to its parent.
 * @param {string} parent
 */
export const mark = (parent) => `Continúa la sesión ${String(parent).slice(0, 8)}`;
/** @param {string | null | undefined} iso */
const ms = (iso) => Date.parse(iso ?? "") || 0;
/**
 * A request value that names a project or a thread: plain text, no folder part, no leading dot.
 * @param {unknown} v
 * @returns {v is string}
 */
const isPlainName = (v) => typeof v === "string" && SLUG.test(v) && !v.startsWith(".");

/** @returns {{ pendientes: PendingInheritance[], hechas: DoneInheritance[] }} */
function load() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return {
      pendientes: Array.isArray(d.pendientes) ? d.pendientes : [],
      hechas: Array.isArray(d.hechas) ? d.hechas : [],
    };
  } catch {
    return { pendientes: [], hechas: [] };
  }
}
/** @param {{ pendientes: PendingInheritance[], hechas: DoneInheritance[] }} d */
function save(d) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, `${JSON.stringify(d, null, 2)}\n`, "utf8");
  } catch {
    // An unwritable data folder only loses the restart survival: the next tick works from memory of the next load.
  }
}

/**
 * What is inherited from the row of the parent session (the /api/sesiones format).
 * @param {Partial<SessionRow> | null | undefined} row
 * @returns {Attributes}
 */
export function attributesOf(row) {
  return {
    note: row?.note ?? null,
    note_kind: row?.note_kind ?? null,
    pinned: !!row?.pinned,
    auto_accept: !!row?.auto_accept,
    custom_title: row?.custom_title ?? null,
  };
}

/**
 * Registers that the next session carrying the parent's mark inherits from it.
 * @param {{ parent?: unknown, project?: unknown, hilo?: unknown }} [args]
 * @returns {{ ok: boolean, reason?: string, marca?: string }}
 */
export function registerInheritance({ parent, project = null, hilo = null } = {}) {
  const p = String(parent ?? "").toLowerCase();
  if (typeof parent !== "string" || !SID.test(p)) return { ok: false, reason: "parametros" };
  if ((project && !isPlainName(project)) || (hilo && !isPlainName(hilo))) return { ok: false, reason: "parametros" };
  // The attributes come from agent_session_meta (what you decided in the panel); the automatic title, from the session.
  /** @type {Partial<SessionRow> | null} */
  let row = null;
  try {
    row = sessionRow(p);
  } catch {
    // An unreadable session: what there is gets inherited.
  }
  /** @type {import("../sessions/db.mjs").MetaRow | null} */
  let meta = null;
  try {
    const db = openSessionsDb();
    try {
      meta =
        /** @type {import("../sessions/db.mjs").MetaRow | undefined} */ (
          db.prepare("SELECT * FROM agent_session_meta WHERE session_id = ?").get(p)
        ) ?? null;
    } finally {
      db.close();
    }
  } catch {
    // No database: the row is used.
  }
  if (meta)
    row = {
      ...row,
      note: meta.note,
      note_kind: meta.note_kind,
      pinned: !!meta.pinned,
      auto_accept: !!meta.auto_accept,
      custom_title: meta.custom_title,
    };
  const d = load();
  d.pendientes = d.pendientes.filter((x) => x.parent !== p);
  d.pendientes.push({
    parent: p,
    at: new Date().toISOString(),
    project: typeof project === "string" ? project : null,
    hilo: typeof hilo === "string" ? hilo : null,
    atributos: attributesOf(row),
    titulo: row?.title ?? null,
  });
  save(d);
  return { ok: true, marca: mark(p) };
}

/**
 * Finds, among `sessions`, the child of each pending inheritance. No side effects (so it can be tested).
 * @param {PendingInheritance[]} pending
 * @param {SessionRow[]} sessions
 * @returns {{ pending: PendingInheritance, child: SessionRow }[]}
 */
export function pairUp(pending, sessions) {
  /** @type {{ pending: PendingInheritance, child: SessionRow }[]} */
  const out = [];
  /** @type {Set<string>} */
  const used = new Set();
  for (const pend of pending) {
    const m = mark(pend.parent);
    const child = sessions
      .filter(
        (s) =>
          s.session_id !== pend.parent &&
          !used.has(s.session_id) &&
          String(s.first_prompt ?? "").includes(m) &&
          ms(s.started_at ?? s.last_activity) >= ms(pend.at) - 60_000,
      )
      .sort((a, b) => ms(a.started_at ?? a.last_activity) - ms(b.started_at ?? b.last_activity))[0];
    if (child) {
      used.add(child.session_id);
      out.push({ pending: pend, child });
    }
  }
  return out;
}

/**
 * Applies the inheritances found. `sessions` and `assign` (project and thread of the child) can be injected.
 * @param {{ sessions?: SessionRow[] | null, assign?: AssignChild | null, now?: number }} [opts]
 * @returns {{ parent: string, child: string }[]}
 */
export function tickInheritance({ sessions = null, assign = null, now = Date.now() } = {}) {
  const d = load();
  const current = d.pendientes.filter((x) => now - ms(x.at) < PENDING_HOURS * 36e5);
  if (!current.length) {
    if (d.pendientes.length) save({ ...d, pendientes: [] });
    return [];
  }
  const rows = sessions ?? collectSessions({ hours: PENDING_HOURS + 1, includeArchived: true }).sessions;
  const pairs = pairUp(current, rows);
  /** @type {Set<string>} */
  const applied = new Set();
  for (const { pending: p, child } of pairs) {
    const a = p.atributos;
    /** @type {import("../sessions/db.mjs").SessionMetaPatch} */
    const patch = {};
    if (a.note) patch.note = a.note;
    if (a.note_kind) patch.note_kind = a.note_kind;
    if (a.custom_title) patch.custom_title = a.custom_title;
    if (a.pinned) patch.pinned = true;
    if (a.auto_accept) patch.auto_accept = true;
    try {
      if (Object.keys(patch).length) setSessionMeta(child.session_id, patch);
    } catch {
      continue; // database busy: tried again on the next tick
    }
    /** @type {{ ok?: boolean } | null} */
    let assigned = null;
    if (p.project && assign) {
      try {
        assigned = assign(p.project, child, p.hilo);
      } catch {
        assigned = { ok: false };
      }
    }
    applied.add(p.parent);
    d.hechas = [
      {
        parent: p.parent,
        hija: child.session_id,
        at: new Date(now).toISOString(),
        project: p.project,
        hilo: p.hilo,
        heredado: Object.keys(patch),
        asignada: !!assigned?.ok,
      },
      ...d.hechas,
    ].slice(0, 50);
  }
  save({ pendientes: current.filter((x) => !applied.has(x.parent)), hechas: d.hechas });
  return pairs
    .filter((x) => applied.has(x.pending.parent))
    .map((x) => ({ parent: x.pending.parent, child: x.child.session_id }));
}

/**
 * Who each session inherited from (the last 50): { child: parent }.
 * @returns {Record<string, string>}
 */
export function inheritances() {
  return Object.fromEntries(load().hechas.map((h) => [h.hija, h.parent]));
}

/** @type {ReturnType<typeof setInterval> | null} */
let timer = null;
/**
 * Starts the 5 second tick.
 * @param {AssignChild} assign
 */
export function startInheritance(assign) {
  if (timer) return;
  timer = setInterval(() => {
    try {
      tickInheritance({ assign });
    } catch {
      // next round
    }
  }, 5000);
  timer.unref?.();
}
