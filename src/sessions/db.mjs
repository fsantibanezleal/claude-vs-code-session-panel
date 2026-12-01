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

/** Columnas agregadas despues de la primera version: ALTER idempotente. */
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

/** Guarda fijar / archivar / nota / titulo propio de una sesion. `patch` solo trae lo que cambia. */
export function setSessionMeta(sessionId, patch) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error("session_id inválido");
  const db = openSessionsDb();
  try {
    db.prepare(
      "INSERT INTO agent_session_meta (session_id, updated_at) VALUES (?, ?) ON CONFLICT(session_id) DO NOTHING",
    ).run(sessionId, nowIso());
    const cols = {
      pinned: (v) => (v ? 1 : 0),
      archived: null,
      note: (v) => clip(v, 500) || null,
      custom_title: (v) => clip(v, 120) || null,
      note_kind: (v) => (NOTE_KINDS.includes(v) ? v : null),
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
          fn(patch[k]),
          nowIso(),
          sessionId,
        );
      }
    }
    return db.prepare("SELECT * FROM agent_session_meta WHERE session_id = ?").get(sessionId);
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

export function readTable(table) {
  const db = (() => {
    try {
      return openSessionsDb({ readOnly: true });
    } catch {
      return null;
    }
  })();
  const out = new Map();
  if (!db) return out;
  try {
    for (const r of db.prepare(`SELECT * FROM ${table}`).all()) out.set(r.session_id, r);
  } catch {
    /* tabla aun no creada */
  } finally {
    db.close();
  }
  return out;
}
export const readHookRows = () => readTable("agent_sessions");

export const readMetaRows = () => readTable("agent_session_meta");
