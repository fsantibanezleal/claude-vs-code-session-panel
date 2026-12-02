/**
 * Unified session list: joins the live registry, hook rows, meta rows, VS Code unread marks and
 * transcript summaries into one row per session; also conflicts, openUrl, ago and the daily summary.
 */
import path from "node:path";
import { ADO_ORG, CONFLICT_HOURS, STALE_HOURS } from "../config.mjs";
import { assetsOf, mergeWrites } from "./assets.mjs";
import { readHookRows, readMetaRows } from "./db.mjs";
import { readLiveRegistry } from "./registry.mjs";
import { deriveState, rank, waitingText } from "./state.mjs";
import { clip, localDay, ms, nowIso } from "./text.mjs";
import { findTranscript, recentTranscripts, scanWrites, summarizeTranscript } from "./transcript.mjs";
import { readVscodeUnread } from "./vscode-state.mjs";
import { learnFromCwd, rootOf, shortPath } from "./workspace.mjs";

/**
 * One row of the unified session list (what /api/sesiones serves per session).
 * @typedef {object} SessionRow
 * @property {string} session_id
 * @property {string} short_id first 8 characters of the id
 * @property {string} state necesita_input | trabajando | esperando | en_pausa | vacia | cerrada
 * @property {string} title the person's title, else the transcript's, else the first prompt
 * @property {string | null} auto_title
 * @property {boolean} pinned
 * @property {string | null} custom_title the title the person set in the panel (what a continued session inherits)
 * @property {boolean} archived
 * @property {boolean} unseen
 * @property {string | null} finished_at ISO time of the last reply
 * @property {string | null} note
 * @property {string | null} note_kind
 * @property {boolean} auto_accept
 * @property {{ file: string, at: string | null }[]} edited_files
 * @property {import("./assets.mjs").Asset[]} assets
 * @property {{ id: number, url: string }[]} work_items
 * @property {import("./transcript.mjs").CitedPr[]} prs
 * @property {number | null} context_pct
 * @property {number | null} context_tokens what the conversation occupies in the context window at its last call
 * @property {{ text: string | null, status: string | undefined }[]} todos
 * @property {{ tool: string | undefined, label: string | null, at: string | null } | null} last_action
 * @property {SessionConflict[]} conflicts
 * @property {string | null} workspace repo or folder name of the working directory
 * @property {string | null} cwd
 * @property {string[]} repos
 * @property {string | null} git_branch
 * @property {string | null} first_prompt
 * @property {string | null} last_prompt
 * @property {string | null} last_response
 * @property {string | null} needs_input_detail
 * @property {boolean} asks_question
 * @property {string} open_url
 * @property {string | null} turn_started_at
 * @property {number | null} last_turn_secs
 * @property {string | null} last_activity ISO time
 * @property {string | null} started_at
 * @property {number | null | undefined} pid the process id while alive
 * @property {string | null} entrypoint
 * @property {string | null} model
 * @property {number | null} transcript_mb
 * @property {string | null} transcript_path
 * @property {boolean} hooks_active
 * @property {boolean} incognito the first message starts with "[incognito]": kept out of projects and the scribe, deleted once closed (incognito.mjs)
 */

/**
 * Another live session that edited the same file recently.
 * @typedef {object} SessionConflict
 * @property {string} file
 * @property {{ short_id: string, title: string, open_url: string }[]} with
 */

/**
 * The session list with its counters (collectSessions).
 * @typedef {object} SessionList
 * @property {string} generated_at ISO time
 * @property {number} hours
 * @property {number} archived_count
 * @property {boolean} unread_source whether VS Code unread marks were available
 * @property {number} unseen_count
 * @property {SessionRow[]} sessions
 */

/**
 * @param {string | null | undefined} cwd
 * @returns {string | null}
 */
function repoFromCwd(cwd) {
  if (!cwd) return null;
  const root = rootOf(cwd);
  if (!root) return path.basename(cwd);
  const rel = path.relative(root, path.resolve(cwd));
  return rel ? rel.split(path.sep)[0] : path.basename(cwd);
}

/** Enlace que abre la conversacion en la extension de VS Code (handler /open de anthropic.claude-code). */
/** @param {string} id */
export const openUrl = (id) => `vscode://anthropic.claude-code/open?session=${encodeURIComponent(id)}`;

/** Chat incógnito: el primer mensaje empieza con «[incognito]» (incognito.mjs). No entra a proyectos ni al escribano. */
export const INCOGNITO_RE = /^\s*\[inc[oó]gnito\]/i;
/**
 * Whether a session is an incognito chat: its row says so, or its first message starts with the mark.
 * @param {{ incognito?: boolean, first_prompt?: string | null } | null | undefined} s
 * @returns {boolean}
 */
export const isIncognito = (s) => !!s?.incognito || INCOGNITO_RE.test(String(s?.first_prompt ?? ""));

/**
 * Lista unificada de sesiones. `hours`: ventana para incluir sesiones cerradas recientes.
 * @param {{ hours?: number, includeArchived?: boolean, staleHours?: number, conflictHours?: number, only?: string[] | null }} [opts]
 * @returns {SessionList}
 */
export function collectSessions({
  hours = 12,
  includeArchived = false,
  staleHours = STALE_HOURS,
  conflictHours = CONFLICT_HOURS,
  only = null,
} = {}) {
  const live = readLiveRegistry();
  const hooks = readHookRows();
  const metas = readMetaRows();
  const unread = readVscodeUnread();
  // only: solo esas sesiones, sin importar su antiguedad (abrir un chat viejo en el panel).
  const ids = new Set(only ?? [...live.keys()]);
  /** @type {Map<string, string>} */
  const hint = new Map();
  if (!only) {
    for (const t of recentTranscripts(hours)) {
      ids.add(t.sessionId);
      hint.set(t.sessionId, t.path);
    }
    const recentLimit = Date.now() - hours * 3600e3;
    for (const [id, h] of hooks) if (ms(h.last_event_at) >= recentLimit) ids.add(id);
  }

  // Sin raices configuradas, se aprenden de los cwd (padre de cada raiz git) antes de nombrar repos.
  for (const l of live.values()) learnFromCwd(l.cwd);
  for (const h of hooks.values()) learnFromCwd(h.cwd);

  /** @type {SessionRow[]} */
  const rows = [];
  for (const id of ids) {
    const l = live.get(id) ?? null;
    const h = hooks.get(id) ?? null;
    const cwd = l?.cwd ?? h?.cwd ?? null;
    const tp = findTranscript(id, cwd, hint.get(id) ?? h?.transcript_path);
    const tr = tp ? summarizeTranscript(tp) : null;
    if (!l?.alive && !tr?.first_prompt && !tr?.last_prompt && !h?.first_prompt) continue; // ruido: sesiones vacias ya cerradas
    const lastActivity =
      [tr?.last_activity, h?.last_event_at, l?.status_at].filter(Boolean).sort((a, b) => ms(b) - ms(a))[0] ??
      tr?.transcript_mtime ??
      null;
    const state = deriveState(l, h, tr, lastActivity, staleHours);
    const realCwd = tr?.cwd ?? cwd;
    learnFromCwd(realCwd); // tambien de las transcripciones (no solo de los procesos vivos)
    const m = metas.get(id) ?? null;
    // Archivar es "no me la muestres hasta que pase algo nuevo".
    const archived = !!m?.archived_at && ms(lastActivity) <= ms(m.archived_at) + 5000;
    rows.push({
      session_id: id,
      short_id: id.slice(0, 8),
      state,
      title: m?.custom_title ?? tr?.title ?? clip(tr?.first_prompt ?? h?.first_prompt, 70) ?? "(sin título)",
      auto_title: tr?.title ?? null,
      pinned: !!m?.pinned,
      custom_title: m?.custom_title ?? null,
      archived,
      // Terminó y no la viste: marca de la extension, salvo que la marcaras vista en el panel
      // despues de su ultima respuesta (el panel no puede borrar la marca de VS Code).
      unseen:
        unread.ids.has(id) &&
        state !== "trabajando" &&
        state !== "cerrada" &&
        ms(tr?.last_assistant_at ?? lastActivity) > ms(m?.seen_at),
      finished_at: tr?.last_assistant_at ?? null,
      note: m?.note ?? null,
      note_kind: m?.note_kind ?? null,
      auto_accept: !!m?.auto_accept,
      edited_files: tr?.edited_files ?? [],
      assets: assetsOf(mergeWrites(tr?.written ?? [], tp ? scanWrites(tp) : [])),
      work_items: ADO_ORG ? (tr?.work_items ?? []).map((n) => ({ id: n, url: `${ADO_ORG}/_workitems/edit/${n}` })) : [],
      prs: tr?.prs ?? [],
      context_pct: tr?.context_pct ?? null,
      context_tokens: tr?.context_tokens ?? null,
      todos: tr?.todos ?? [],
      last_action: tr?.last_action ?? null,
      conflicts: [],
      workspace: repoFromCwd(realCwd),
      cwd: realCwd ?? null,
      repos: tr?.repos ?? [],
      git_branch: tr?.git_branch ?? null,
      first_prompt: clip(tr?.first_prompt ?? h?.first_prompt ?? tr?.last_prompt, 400),
      last_prompt: clip(tr?.last_prompt ?? h?.last_prompt, 400),
      last_response: clip(
        h?.last_summary && ms(h.last_event_at) >= ms(tr?.last_activity) ? h.last_summary : tr?.last_response,
        600,
      ),
      needs_input_detail: state === "necesita_input" ? waitingText(l, h, tr) : null,
      asks_question: state === "esperando" || state === "en_pausa" ? !!tr?.asks_question : false,
      open_url: openUrl(id),
      turn_started_at: state === "trabajando" ? (h?.turn_started_at ?? l?.status_at ?? null) : null,
      last_turn_secs: h?.last_turn_secs ?? null,
      last_activity: lastActivity,
      started_at: l?.started_at ?? h?.started_at ?? null,
      pid: l?.alive ? l.pid : null,
      entrypoint: l?.entrypoint ?? null,
      model: tr?.model ?? null,
      transcript_mb: tr?.size_mb ?? null,
      transcript_path: tp ?? null,
      hooks_active: !!h,
      incognito: INCOGNITO_RE.test(String(tr?.first_prompt ?? h?.first_prompt ?? "")),
    });
  }
  markConflicts(rows, conflictHours);
  const visible = includeArchived ? rows : rows.filter((r) => !r.archived);
  visible.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      rank(a) - rank(b) ||
      ms(b.finished_at ?? b.last_activity) - ms(a.finished_at ?? a.last_activity),
  );
  return {
    generated_at: nowIso(),
    hours,
    archived_count: rows.length - visible.length,
    unread_source: unread.available,
    unseen_count: visible.filter((r) => r.unseen).length,
    sessions: visible,
  };
}

/**
 * Fila de una sesion cualquiera (aunque sea vieja o este archivada), con el mismo formato que /api/sesiones.
 * @param {string} sessionId
 * @returns {SessionRow | null}
 */
export function sessionRow(sessionId) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error("session_id inválido");
  return collectSessions({ only: [sessionId.toLowerCase()], includeArchived: true }).sessions[0] ?? null;
}

/**
 * Dos sesiones vivas que editaron el mismo archivo en las ultimas CONFLICT_HOURS horas:
 * riesgo de pisarse cambios (o de que una trabaje sobre una version vieja).
 */
/**
 * @param {SessionRow[]} rows
 * @param {number} [conflictHours]
 */
function markConflicts(rows, conflictHours = CONFLICT_HOURS) {
  const limit = Date.now() - conflictHours * 3600e3;
  /** @type {Map<string, SessionRow[]>} */
  const byFile = new Map();
  for (const r of rows) {
    if (r.state === "cerrada") continue;
    for (const f of r.edited_files) {
      if (f.at && ms(f.at) < limit) continue;
      if (!byFile.has(f.file)) byFile.set(f.file, []);
      byFile.get(f.file)?.push(r);
    }
  }
  for (const [file, rs] of byFile) {
    if (rs.length < 2) continue;
    for (const r of rs) {
      r.conflicts.push({
        file: shortPath(file),
        with: rs.filter((o) => o !== r).map((o) => ({ short_id: o.short_id, title: o.title, open_url: o.open_url })),
      });
    }
  }
}

/**
 * Sesiones con actividad hoy, agrupadas por repo: base del resumen del dia.
 * @returns {{ date: string, total: number, groups: [string, SessionRow[]][] }}
 */
export function dailySummary() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const { sessions } = collectSessions({ hours: 24, includeArchived: true });
  const today = sessions.filter((s) => ms(s.last_activity) >= start.getTime());
  /** @type {Map<string, SessionRow[]>} */
  const groups = new Map();
  for (const s of today) {
    const key = s.repos[0] ?? s.workspace ?? "otros";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)?.push(s);
  }
  // The local day (the UTC day of local midnight is the previous day east of UTC).
  return { date: localDay(start), total: today.length, groups: [...groups.entries()] };
}

/**
 * @param {string | null | undefined} iso
 * @returns {string}
 */
export function ago(iso) {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h`;
  return `${Math.round(s / 86400)} d`;
}
