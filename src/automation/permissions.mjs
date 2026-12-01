/**
 * Aprobacion remota de permisos desde el panel de sesiones.
 *
 * Flujo: el hook PermissionRequest (mcp/hooks/permission-request.mjs) consulta si el modo esta
 * encendido. Apagado -> sale al instante sin decidir (dialogo normal). Encendido -> registra el pedido
 * aqui, espera la decision de la persona en el panel (hasta WAIT_SECS) y la devuelve a Claude Code.
 * Si nadie decide, expira y se muestra el dialogo normal. Nada se aprueba sin un clic.
 */
import crypto from "node:crypto";
import { PERMISSION_WAIT_S } from "../config.mjs";
import { clip, openSessionsDb } from "../sessions/index.mjs";

export const WAIT_SECS = PERMISSION_WAIT_S;

/** @typedef {import("../sessions/text.mjs").ToolInput} ToolInput */

/** A row of permission_requests as stored (see PERMISOS_SQL). */
/** @typedef {Omit<PermissionRequestView, "tool_input" | "risky" | "file" | "preview"> & { tool_input: string | null, risky: number }} PermissionRow */

/**
 * What the PermissionRequest hook sends: the tool call that asks for permission and where it runs.
 * @typedef {object} PermissionCall
 * @property {string} [tool_name]
 * @property {ToolInput} [tool_input]
 * @property {string} [session_id]
 * @property {string} [cwd]
 * @property {string} [agent_type]
 */

/**
 * Whether remote approval is on, and until when.
 * @typedef {{ on: boolean, until: string | null }} PermissionMode
 */

/**
 * What noteHookCall records about the hook's calls.
 * @typedef {object} HookSeen
 * @property {number} count
 * @property {string} first_at ISO time
 * @property {string} last_at ISO time
 * @property {string | null} last_tool
 * @property {string | null} last_session
 * @property {boolean} last_mode_on
 */

/**
 * A request as listRequests serves it (a row of permission_requests without its stored input, plus a preview).
 * @typedef {object} PermissionRequestView
 * @property {string} id
 * @property {string | null} session_id
 * @property {string | null} cwd
 * @property {string | null} agent
 * @property {string | null} tool_name
 * @property {string | null} summary
 * @property {boolean} risky
 * @property {string | null} risk_reason
 * @property {string | null} created_at
 * @property {string | null} expires_at
 * @property {string} status pending | allow | deny | expired
 * @property {string | null} decided_at
 * @property {undefined} tool_input
 * @property {string | null} file
 * @property {{ old?: string, new?: string, content?: string, command?: string }} preview
 */

export const PERMISOS_SQL = `
CREATE TABLE IF NOT EXISTS permission_requests (
  id            TEXT PRIMARY KEY,
  session_id    TEXT,
  cwd           TEXT,
  agent         TEXT,
  tool_name     TEXT,
  tool_input    TEXT,             -- JSON recortado (para mostrar el detalle / diff)
  summary       TEXT,
  risky         INTEGER NOT NULL DEFAULT 0,
  risk_reason   TEXT,
  created_at    TEXT,
  expires_at    TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | allow | deny | expired
  decided_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_perm_status ON permission_requests(status, created_at);
CREATE TABLE IF NOT EXISTS monitor_flags (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT
);
`;

const now = () => new Date().toISOString();

/**
 * @overload
 * @param {true} readOnly
 * @returns {import("node:sqlite").DatabaseSync | null} null when panel.db does not exist yet
 */
/**
 * @overload
 * @param {false} [readOnly]
 * @returns {import("node:sqlite").DatabaseSync}
 */
/** @param {boolean} [readOnly] */
function db(readOnly = false) {
  if (readOnly) return openSessionsDb({ readOnly: true });
  const d = openSessionsDb();
  d.exec(PERMISOS_SQL);
  return d;
}

// ---------- Modo ----------
/**
 * { on, until } — se apaga solo al pasar `until`.
 * @returns {PermissionMode}
 */
export function getMode() {
  /** @type {import("node:sqlite").DatabaseSync | null | undefined} */
  let d;
  try {
    d = db(true);
    if (!d) return { on: false, until: null };
    const row = d.prepare("SELECT value FROM monitor_flags WHERE key = 'aprobacion_remota'").get();
    const v = row ? JSON.parse(String(row.value)) : null;
    const on = !!v?.on && Date.parse(v.until) > Date.now();
    return { on, until: on ? v.until : null };
  } catch {
    return { on: false, until: null };
  } finally {
    try {
      d?.close();
    } catch {}
  }
}

/**
 * @param {unknown} on
 * @param {number} [hours]
 * @returns {PermissionMode}
 */
export function setMode(on, hours = 4) {
  const until = new Date(Date.now() + Math.min(24, Math.max(0.25, hours)) * 3600e3).toISOString();
  const d = db();
  try {
    d.prepare(`INSERT INTO monitor_flags (key, value, updated_at) VALUES ('aprobacion_remota', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(
      JSON.stringify({ on: !!on, until: on ? until : null }),
      now(),
    );
    if (!on) {
      // Al apagar, lo pendiente vuelve al dialogo normal de VS Code.
      d.prepare("UPDATE permission_requests SET status = 'expired', decided_at = ? WHERE status = 'pending'").run(
        now(),
      );
    }
  } finally {
    d.close();
  }
  return getMode();
}

// ---------- Registro de llamadas del hook ----------
/**
 * Anota que Claude Code llamo al hook PermissionRequest (aunque el modo este apagado), para saber si el hook
 * corre de verdad en la extension: { count, last_at, last_tool, last_session, last_mode_on }. Nunca lanza.
 * @param {PermissionCall | null | undefined} p
 * @param {unknown} modeOn
 */
export function noteHookCall(p, modeOn) {
  /** @type {import("node:sqlite").DatabaseSync | null | undefined} */
  let d;
  try {
    d = db();
    if (!d) return;
    const row = d.prepare("SELECT value FROM monitor_flags WHERE key = 'hook_permisos'").get();
    const prev = row ? JSON.parse(String(row.value)) : {};
    const value = {
      count: (prev.count ?? 0) + 1,
      first_at: prev.first_at ?? now(),
      last_at: now(),
      last_tool: p?.tool_name ?? null,
      last_session: p?.session_id ?? null,
      last_mode_on: !!modeOn,
    };
    d.prepare(`INSERT INTO monitor_flags (key, value, updated_at) VALUES ('hook_permisos', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(
      JSON.stringify(value),
      now(),
    );
  } catch {
    /* el registro es solo diagnostico */
  } finally {
    try {
      d?.close();
    } catch {}
  }
}

/**
 * Ultimas llamadas del hook (ver noteHookCall), o null si nunca se llamo.
 * @returns {HookSeen | null}
 */
export function getHookSeen() {
  /** @type {import("node:sqlite").DatabaseSync | null | undefined} */
  let d;
  try {
    d = db(true);
    const row = d?.prepare("SELECT value FROM monitor_flags WHERE key = 'hook_permisos'").get();
    return row ? JSON.parse(String(row.value)) : null;
  } catch {
    return null;
  } finally {
    try {
      d?.close();
    } catch {}
  }
}

// ---------- Riesgo ----------
/** @type {Array<[RegExp, string]>} */
const RISK_RULES = [
  [
    /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b|Remove-Item\b[^|;]*-Recurse|\brmdir\s+\/s|\bdel\s+\/[sq]/i,
    "borrado recursivo",
  ],
  [/\bgit\s+push\b[^|;]*(--force\b|-f\b|--force-with-lease)/i, "git push forzado"],
  [
    /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s|branch\s+-D|push\b[^|;]*--delete)/i,
    "operación git destructiva",
  ],
  [/\bdrop\s+(table|schema|catalog|database|view)\b|\btruncate\s+table\b|\bdelete\s+from\b/i, "SQL destructivo"],
  [
    /\bbundle\s+(deploy|destroy)\b[^|;]*(-t|--target)\s*=?\s*prod|\b(deploy|destroy)\b[^|;]*\bprod(uction)?\b/i,
    "despliegue o destrucción en prod",
  ],
  [
    /\baz\s+(group|resource|keyvault|ad|role)\s+\S*\s*(delete|purge)|\bdatabricks\s+\S+\s+delete\b/i,
    "borrado en la nube",
  ],
  [/--no-verify\b|--dangerously|bypassPermissions/i, "salta resguardos"],
];

/**
 * Why a tool call is risky, or null.
 * @param {string | null | undefined} tool
 * @param {ToolInput | null | undefined} input
 * @returns {string | null}
 */
export function assessRisk(tool, input) {
  const name = String(tool ?? "");
  if (/delete|remove|destroy|purge/i.test(name) && name.startsWith("mcp__")) return "herramienta MCP de borrado";
  const text = name === "Bash" || name === "PowerShell" ? String(input?.command ?? "") : "";
  for (const [re, why] of RISK_RULES) if (text && re.test(text)) return why;
  return null;
}

/**
 * One line that says what a tool call does.
 * @param {string | null | undefined} tool
 * @param {ToolInput} [input]
 * @returns {string | null}
 */
export function summarize(tool, input = {}) {
  const base = (/** @type {string | undefined} */ p) =>
    String(p ?? "")
      .split(/[\\/]/)
      .slice(-3)
      .join("/");
  switch (tool) {
    case "Bash":
    case "PowerShell":
      return clip(input.command, 300) + (input.description ? `  — ${clip(input.description, 120)}` : "");
    case "Edit":
    case "MultiEdit":
      return `Editar ${base(input.file_path)}`;
    case "Write":
      return `Escribir ${base(input.file_path)} (${String(input.content ?? "").split("\n").length} líneas)`;
    case "NotebookEdit":
      return `Editar notebook ${base(input.notebook_path)}`;
    case "WebFetch":
      return `Leer ${clip(input.url, 200)}`;
    default:
      return clip(JSON.stringify(input), 300);
  }
}

// ---------- Pedidos ----------
/**
 * Registers a permission request and returns its id.
 * @param {PermissionCall} p
 * @returns {string}
 */
export function createRequest(p) {
  const id = crypto.randomUUID();
  const input = p.tool_input ?? {};
  const risk = assessRisk(p.tool_name, input);
  const created = now();
  const d = db();
  try {
    d.prepare(`INSERT INTO permission_requests (id, session_id, cwd, agent, tool_name, tool_input, summary, risky, risk_reason, created_at, expires_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id,
      p.session_id ?? null,
      p.cwd ?? null,
      p.agent_type ?? null,
      p.tool_name ?? null,
      JSON.stringify(input).slice(0, 24000),
      summarize(p.tool_name, input) ?? null, // node:sqlite rejects undefined
      risk ? 1 : 0,
      risk,
      created,
      new Date(Date.now() + WAIT_SECS * 1000).toISOString(),
    );
  } finally {
    d.close();
  }
  return id;
}

/**
 * The decision of a request (pending | allow | deny | expired), or null when it does not exist.
 * @param {string} id
 * @returns {string | null}
 */
export function readDecision(id) {
  const d = db(true);
  if (!d) return null; // panel.db not created yet: no request can have been decided
  try {
    const row = /** @type {{ status: string } | undefined} */ (
      d.prepare("SELECT status FROM permission_requests WHERE id = ?").get(id)
    );
    return row?.status ?? null;
  } finally {
    d.close();
  }
}

/** @param {string} id */
export function expire(id) {
  const d = db();
  try {
    d.prepare(
      "UPDATE permission_requests SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'",
    ).run(now(), id);
  } finally {
    d.close();
  }
}

/**
 * Decide uno o varios. Con `skipRisky`, los riesgosos quedan pendientes (solo uno por uno).
 * @param {string[]} ids
 * @param {string} decision allow | deny
 * @param {{ skipRisky?: boolean }} [opts]
 * @returns {number} how many requests changed
 */
export function decide(ids, decision, { skipRisky = false } = {}) {
  if (!["allow", "deny"].includes(decision)) throw new Error("decisión inválida");
  const d = db();
  let changed = 0;
  try {
    const stmt = d.prepare(`UPDATE permission_requests SET status = ?, decided_at = ?
                            WHERE id = ? AND status = 'pending' AND expires_at > ? ${skipRisky ? "AND risky = 0" : ""}`);
    for (const id of ids) changed += Number(stmt.run(decision, now(), id, now()).changes);
  } finally {
    d.close();
  }
  return changed;
}

/** @returns {PermissionRequestView[]} */
export function listRequests() {
  const d = db();
  try {
    d.prepare("UPDATE permission_requests SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?").run(
      now(),
    );
    const rows = /** @type {PermissionRow[]} */ (
      d
        .prepare(`SELECT * FROM permission_requests
                            WHERE status = 'pending' OR decided_at >= ? ORDER BY created_at DESC LIMIT 60`)
        .all(new Date(Date.now() - 3600e3).toISOString())
    );
    return rows.map((r) => {
      /** @type {ToolInput} */
      let input = {};
      try {
        input = JSON.parse(String(r.tool_input));
      } catch {}
      /** @type {PermissionRequestView["preview"]} */
      const preview = {};
      if (input.old_string != null) {
        preview.old = String(input.old_string).slice(0, 4000);
        preview.new = String(input.new_string ?? "").slice(0, 4000);
      }
      if (input.content != null) preview.content = String(input.content).slice(0, 4000);
      if (input.command != null) preview.command = String(input.command).slice(0, 4000);
      return {
        ...r,
        tool_input: undefined,
        risky: !!r.risky,
        file: input.file_path ?? input.notebook_path ?? null,
        preview,
      };
    });
  } finally {
    d.close();
  }
}
