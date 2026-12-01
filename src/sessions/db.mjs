/**
 * Panel database (panel.db): hook-written agent_sessions, person-written agent_session_meta,
 * schema creation and migration, meta writes (setSessionMeta) and read-only table reads.
 * Reads and writes DB_PATH only.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "../config.mjs";
import { clip, nowIso } from "./text.mjs";

export const AGENT_SESSIONS_SQL = `
CREATE TABLE IF NOT EXISTS agent_sessions (
  session_id      TEXT PRIMARY KEY,
  cwd             TEXT,
  transcript_path TEXT,
  state           TEXT,          -- iniciada | trabajando | necesita_input | esperando | cerrada
  state_detail    TEXT,          -- mensaje de la notificacion o motivo de cierre
  first_prompt    TEXT,
  last_prompt     TEXT,
  last_summary    TEXT,          -- ultima respuesta (recortada) al terminar el turno
  turn_started_at TEXT,
  last_turn_secs  INTEGER,
  started_at      TEXT,
  ended_at        TEXT,
  last_event      TEXT,
  last_event_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_sessions_event ON agent_sessions(last_event_at DESC);

-- Lo que decide la persona desde el panel: no lo tocan los hooks.
CREATE TABLE IF NOT EXISTS agent_session_meta (
  session_id   TEXT PRIMARY KEY,
  pinned       INTEGER NOT NULL DEFAULT 0,
  archived_at  TEXT,             -- se vuelve a mostrar sola si hay actividad posterior
  note         TEXT,
  note_kind    TEXT,             -- estado del proyecto: bloqueo | validacion | listo | info
  auto_accept  INTEGER NOT NULL DEFAULT 0,  -- aprobar solos los permisos de esta sesion (menos las preguntas)
  custom_title TEXT,
  seen_at      TEXT,             -- "visto" marcado desde el panel (o al abrirla desde ahi)
  updated_at   TEXT
);
`;

/**
 * A row of agent_sessions, written by the Claude Code hooks (see AGENT_SESSIONS_SQL).
 * @typedef {object} HookRow
 * @property {string} session_id
 * @property {string | null} cwd
 * @property {string | null} transcript_path
 * @property {string | null} state iniciada | trabajando | necesita_input | esperando | cerrada
 * @property {string | null} state_detail
 * @property {string | null} first_prompt
 * @property {string | null} last_prompt
 * @property {string | null} last_summary
 * @property {string | null} turn_started_at
 * @property {number | null} last_turn_secs
 * @property {string | null} started_at
 * @property {string | null} ended_at
 * @property {string | null} last_event
 * @property {string | null} last_event_at
 */

/**
 * A row of agent_session_meta, written from the panel (see AGENT_SESSIONS_SQL).
 * @typedef {object} MetaRow
 * @property {string} session_id
 * @property {number} pinned 0 or 1
 * @property {string | null} archived_at
 * @property {string | null} note
 * @property {string | null} note_kind one of NOTE_KINDS, or null
 * @property {number} auto_accept 0 or 1
 * @property {string | null} custom_title
 * @property {string | null} seen_at
 * @property {string | null} updated_at
 */

/**
 * What setSessionMeta accepts; only the keys present are written.
 * @typedef {object} SessionMetaPatch
 * @property {boolean} [seen]
 * @property {boolean} [archived]
 * @property {boolean} [pinned]
 * @property {string | null} [note]
 * @property {string | null} [custom_title]
 * @property {string | null} [note_kind]
 * @property {boolean} [auto_accept]
 */

/**
 * Columnas agregadas despues de la primera version: ALTER idempotente.
 * @param {DatabaseSync} db
 */
function migrate(db) {
  const cols = db
    .prepare("PRAGMA table_info(agent_session_meta)")
    .all()
    .map((c) => c.name);
  if (!cols.includes("seen_at")) db.exec("ALTER TABLE agent_session_meta ADD COLUMN seen_at TEXT");
  if (!cols.includes("note_kind")) db.exec("ALTER TABLE agent_session_meta ADD COLUMN note_kind TEXT");
  if (!cols.includes("auto_accept"))
    db.exec("ALTER TABLE agent_session_meta ADD COLUMN auto_accept INTEGER NOT NULL DEFAULT 0");
}

/** Estados de nota admitidos (el resto se guarda como null = nota sin estado). */
export const NOTE_KINDS = ["bloqueo", "validacion", "listo", "info"];

/**
 * Guarda fijar / archivar / nota / titulo propio de una sesion. `patch` solo trae lo que cambia.
 * @param {string} sessionId
 * @param {SessionMetaPatch} patch
 * @returns {MetaRow}
 */
export function setSessionMeta(sessionId, patch) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error("session_id inválido");
  const db = openSessionsDb();
  try {
    db.prepare(
      "INSERT INTO agent_session_meta (session_id, updated_at) VALUES (?, ?) ON CONFLICT(session_id) DO NOTHING",
    ).run(sessionId, nowIso());
    /** @type {Record<string, ((v: unknown) => string | number | null) | null>} */
    const cols = {
      pinned: (v) => (v ? 1 : 0),
      archived: null,
      note: (v) => clip(/** @type {string | null | undefined} */ (v), 500) || null,
      custom_title: (v) => clip(/** @type {string | null | undefined} */ (v), 120) || null,
      note_kind: (v) => (typeof v === "string" && NOTE_KINDS.includes(v) ? v : null),
      auto_accept: (v) => (v ? 1 : 0),
    };
    if ("seen" in patch) {
      db.prepare("UPDATE agent_session_meta SET seen_at = ?, updated_at = ? WHERE session_id = ?").run(
        patch.seen ? nowIso() : null,
        nowIso(),
        sessionId,
      );
    }
    for (const [k, fn] of Object.entries(cols)) {
      if (!(k in patch)) continue;
      if (k === "archived") {
        db.prepare("UPDATE agent_session_meta SET archived_at = ?, updated_at = ? WHERE session_id = ?").run(
          patch.archived ? nowIso() : null,
          nowIso(),
          sessionId,
        );
      } else if (fn) {
        db.prepare(`UPDATE agent_session_meta SET ${k} = ?, updated_at = ? WHERE session_id = ?`).run(
          fn(/** @type {Record<string, unknown>} */ (patch)[k]),
          nowIso(),
          sessionId,
        );
      }
    }
    return /** @type {MetaRow} */ (db.prepare("SELECT * FROM agent_session_meta WHERE session_id = ?").get(sessionId));
  } finally {
    db.close();
  }
}

/**
 * @overload
 * @param {{ readOnly: true }} opts
 * @returns {DatabaseSync | null} null when panel.db does not exist yet
 */
/**
 * @overload
 * @param {{ readOnly?: false }} [opts]
 * @returns {DatabaseSync} created and migrated when missing
 */
/**
 * @param {{ readOnly?: boolean }} [opts]
 * @returns {DatabaseSync | null}
 */
export function openSessionsDb({ readOnly = false } = {}) {
  if (!fs.existsSync(DB_PATH) && readOnly) return null;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH, readOnly ? { readOnly: true } : {});
  db.exec("PRAGMA busy_timeout = 3000;");
  if (!readOnly) {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec(AGENT_SESSIONS_SQL);
    migrate(db);
  }
  return db;
}

/**
 * Every row of a panel.db table by session id; empty when the database or the table does not exist yet.
 * @template {{ session_id: string }} R
 * @param {string} table
 * @returns {Map<string, R>}
 */
export function readTable(table) {
  const db = (() => {
    try {
      return openSessionsDb({ readOnly: true });
    } catch {
      return null;
    }
  })();
  /** @type {Map<string, R>} */
  const out = new Map();
  if (!db) return out;
  try {
    for (const r of /** @type {R[]} */ (db.prepare(`SELECT * FROM ${table}`).all())) out.set(r.session_id, r);
  } catch {
    /* tabla aun no creada */
  } finally {
    db.close();
  }
  return out;
}
/** @returns {Map<string, HookRow>} */
export const readHookRows = () => readTable("agent_sessions");

/** @returns {Map<string, MetaRow>} */
export const readMetaRows = () => readTable("agent_session_meta");
