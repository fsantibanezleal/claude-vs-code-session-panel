/**
 * Chats incógnito: conversations that leave no local trace.
 *
 * A chat is marked with «[incognito]» at the start of its first message (the panel's «Incógnito» button puts it there;
 * writing it by hand works too). While it is alive it shows in the panel with its mark, so it can be answered and its
 * permissions approved, but it never enters a project, the "sueltos" index, the scribe or a thread (isIncognito).
 *
 * Once it is closed (no live process, not owned by the panel and GRACE_S without activity) everything Claude Code and
 * the panel keep of it is deleted:
 *   ~/.claude/projects/<folder>/<id>.jsonl and <id>/ (subagents)   ~/.claude/debug/<id>.txt
 *   ~/.claude/file-history/<id>/   ~/.claude/session-env/<id>/   ~/.claude/todos/<id>*.json
 *   ~/.claude/history.jsonl (the lines of that session)
 *   <panel attachments>/<id>/   panel.db: agent_sessions, agent_session_meta, panel_cli_sesiones, permission_requests
 * What cannot be deleted from here: what the conversation sent to the API (like any chat) and the files the chat
 * itself created or edited in the repositories.
 *
 * This is the one place where the panel removes files it did not write, so the deletion is fenced (deleteTrace):
 *   - the session must be marked incognito, closed and not panel-owned, checked again at the moment of deleting;
 *   - the id must be a UUID, and every path is a direct child, named by that id, of one of the folders above;
 *   - a link (symlink or junction) is removed as a link and never followed;
 *   - the fixed folders themselves (debug, file-history, session-env, todos, the attachments folder and projects) are
 *     resolved with realpath: a folder that is itself a junction or symlink IS followed, and only the entries named by
 *     the session's UUID inside it are reached (nothing else there is listed for removal, and links inside those
 *     entries are never followed);
 *   - a transcript and its folder go only from a projects folder whose own transcript carries the mark in its first
 *     prompt: another copy of the same id elsewhere stays, and the result lists it (`kept`);
 *   - history.jsonl is rewritten through a temporary file in its own folder and renamed over it;
 *   - the transcript, which is what lets a later sweep find the session again, goes last, and only when everything
 *     else could be removed, so a failure is retried by the next sweep.
 */
import fs from "node:fs";
import path from "node:path";
import { ATTACHMENTS, CLAUDE_HOME, DB_PATH } from "../config.mjs";
import { errorField, errorMessage } from "../errors.mjs";
import { collectSessions, INCOGNITO_RE } from "./collect.mjs";
import { openSessionsDb } from "./db.mjs";
import { processesOfSession } from "./registry.mjs";
import { ms, UUID_RE } from "./text.mjs";
import { summarizeTranscript } from "./transcript.mjs";

/** @typedef {import("./collect.mjs").SessionRow} SessionRow */
/**
 * What deleteTrace did. `borrados` lists what it removed (the key is part of the finish job the page reads);
 * `failed` what it could not. reason: session_invalida (not a UUID), no_incognito, sesion_viva, del_panel (a panel
 * process owns it), rastro_en_uso (something else of the trace is in use; the transcript was kept) or
 * transcripcion_en_uso (the transcript itself is in use). `kept` lists the copies of the same id in other projects
 * folders that were left alone because their own transcript does not carry the mark.
 * @typedef {{ ok: boolean, sid: string, borrados: string[], failed: string[], reason?: string, kept?: string[] }} TraceResult
 */
/**
 * What the sweep did last (GET diagnostics may show it).
 * @typedef {{ at: string | null, borradas: string[], error: string | null }} SweepStatus
 */

const GRACE_S = 120;
const TICK_MS = 60_000;
const TRIES = 3;
/** How many times the history.jsonl rewrite starts again when the file grew meanwhile. */
const HISTORY_TRIES = 5;
/** Tables of panel.db that hold rows of a session (their names are part of the database). */
const PANEL_TABLES = ["agent_sessions", "agent_session_meta", "panel_cli_sesiones", "permission_requests"];

/**
 * The real path of a folder, or null when it does not exist.
 * @param {string} p
 * @returns {string | null}
 */
function realFolder(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * Whether an entry exists (a link counts, whatever it points at).
 * @param {string} p
 */
function present(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes a file, a folder tree or a link. A link (symlink or junction) is removed as a link and never followed, so
 * what it points at is untouched; the same holds for links inside a tree.
 * @param {string} target
 */
function removeTree(target) {
  const st = fs.lstatSync(target);
  if (st.isSymbolicLink()) {
    try {
      fs.unlinkSync(target);
    } catch {
      fs.rmdirSync(target); // a directory junction on Windows
    }
  } else if (st.isDirectory()) {
    for (const entry of fs.readdirSync(target)) removeTree(path.join(target, entry));
    fs.rmdirSync(target);
  } else fs.unlinkSync(target);
}

/**
 * Removes `name` from `folder`. Both are checked: `name` is a plain file name and the result is a direct child of
 * `folder`; anything else is refused without touching the disk. Retried a few times (VS Code can hold a file for a
 * moment after the tab closes). An entry that is not there is not an error.
 * @param {string} folder a real path (realFolder)
 * @param {string} name
 * @param {string[]} deleted
 * @param {string[]} failed
 */
function removeNamed(folder, name, deleted, failed) {
  const target = path.join(folder, name);
  if (!name || name === "." || name === ".." || name !== path.basename(name) || path.dirname(target) !== folder) {
    failed.push(`${target} (outside its folder)`);
    return;
  }
  if (!present(target)) return;
  for (let i = 0; i < TRIES; i++) {
    try {
      removeTree(target);
      deleted.push(target);
      return;
    } catch (e) {
      if (errorField(e, "code") === "ENOENT") return;
    }
  }
  failed.push(target);
}

/**
 * The folders of ~/.claude/projects that may hold the session: every folder there, plus the folder of the transcript
 * the caller knows when that folder is a direct child of projects/ (a hint anywhere else is ignored).
 * @param {string | null} hint
 * @returns {string[]} real paths
 */
function projectFolders(hint) {
  const root = realFolder(path.join(CLAUDE_HOME, "projects"));
  if (!root) return [];
  /** @type {Set<string>} */
  const out = new Set();
  /** @type {fs.Dirent[]} */
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    /* no projects folder */
  }
  for (const d of entries) {
    if (!d.isDirectory()) continue; // a link to a folder is never entered
    const real = realFolder(path.join(root, d.name));
    if (real && path.dirname(real) === root) out.add(real);
  }
  if (hint) {
    const real = realFolder(path.dirname(path.resolve(hint)));
    if (real && path.dirname(real) === root) out.add(real);
  }
  return [...out];
}

/**
 * Whether the transcript in `folder` proves the session was incognito: its own first human prompt (read from the head
 * of that file) carries the mark. A transcript that cannot be read, or has no prompt, proves nothing.
 * @param {string} folder a real path (projectFolders)
 * @param {string} sid
 */
function transcriptIsMarked(folder, sid) {
  try {
    const info = summarizeTranscript(path.join(folder, `${sid}.jsonl`));
    return INCOGNITO_RE.test(String(info?.first_prompt ?? ""));
  } catch {
    return false;
  }
}

/**
 * Removes the lines of a session from history.jsonl. The file is only rewritten when it holds a line of the session,
 * through a temporary file in the same folder that is then renamed over it, so a crash or a failure never leaves it
 * truncated. Claude Code appends to this file while it runs, so the rewrite is optimistic: size and mtime are read
 * before the read and checked again just before the rename, and when the file changed meanwhile the attempt is
 * dropped and repeated on the new content (HISTORY_TRIES times at most; then the file is left as it is and reported
 * as failed, and the next sweep tries again). A line appended in the last instant between that check and the rename
 * is the one window left, as with any rename-over without a lock.
 * @param {string} sid
 * @param {string[]} deleted
 * @param {string[]} failed
 * @param {{ beforeRename?: () => void }} [hooks] test seam: runs after the temporary file is written
 */
export function cleanHistory(sid, deleted, failed, { beforeRename } = {}) {
  const file = path.join(CLAUDE_HOME, "history.jsonl");
  const tmp = `${file}.tmp-incognito`;
  for (let attempt = 0; attempt < HISTORY_TRIES; attempt++) {
    /** @type {string} */
    let text;
    /** @type {fs.Stats} */
    let seen;
    try {
      seen = fs.statSync(file);
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (errorField(e, "code") !== "ENOENT") failed.push(file);
      return;
    }
    if (!text.toLowerCase().includes(sid)) return;
    const lines = text.split("\n");
    const keep = lines.filter((l) => {
      try {
        return String(JSON.parse(l)?.sessionId ?? "").toLowerCase() !== sid;
      } catch {
        return true; // not JSON: not ours to judge, kept as it is
      }
    });
    if (keep.length === lines.length) return;
    let written = false;
    try {
      fs.writeFileSync(tmp, keep.join("\n"), "utf8");
      written = true;
      beforeRename?.();
      const now = fs.statSync(file);
      if (now.size !== seen.size || now.mtimeMs !== seen.mtimeMs || Buffer.byteLength(text) !== seen.size) {
        fs.rmSync(tmp, { force: true }); // it grew while we worked: start again from the new content
        continue;
      }
      fs.renameSync(tmp, file);
      deleted.push(`${file} (lineas de ${sid.slice(0, 8)})`);
      return;
    } catch {
      if (written) fs.rmSync(tmp, { force: true });
      failed.push(file);
      return;
    }
  }
  failed.push(file); // it kept changing: left as it is
}

/**
 * Removes the rows of a session from panel.db. Nothing happens without a panel.db; a table that does not exist yet is
 * skipped.
 * @param {string} sid
 * @param {string[]} deleted
 * @param {string[]} failed
 */
function cleanDb(sid, deleted, failed) {
  if (!fs.existsSync(DB_PATH)) return;
  /** @type {import("node:sqlite").DatabaseSync | null} */
  let db = null;
  try {
    db = openSessionsDb();
    let rows = 0;
    for (const t of PANEL_TABLES) {
      try {
        rows += Number(db.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(sid).changes);
      } catch (e) {
        if (!/no such table/i.test(errorMessage(e))) failed.push(`${DB_PATH} (${t})`);
      }
    }
    if (rows) deleted.push(`${DB_PATH} (${rows} filas de ${sid.slice(0, 8)})`);
  } catch {
    failed.push(DB_PATH);
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * @param {boolean} ok
 * @param {string} sid
 * @param {string[]} deleted
 * @param {string[]} failed
 * @param {string} [reason]
 * @returns {TraceResult}
 */
const result = (ok, sid, deleted, failed, reason) => ({ ok, sid, borrados: deleted, failed, reason });

/**
 * Deletes every local trace of an incognito session. Refuses unless the session is marked incognito, has no live
 * process and is not owned by the panel (re-checked here, whoever asks). `transcript` only speeds up the search.
 * @param {unknown} sessionId
 * @param {{ transcript?: string | null, isPanelOwned: (sid: string) => boolean }} opts
 *   isPanelOwned: the panel's own claude -p manager owns the session (a sleeping one is not closed)
 * @returns {TraceResult}
 */
export function deleteTrace(sessionId, { transcript = null, isPanelOwned }) {
  const sid = typeof sessionId === "string" ? sessionId.toLowerCase() : "";
  if (!UUID_RE.test(sid)) return result(false, "", [], [], "session_invalida");
  /** @type {string[]} */
  const deleted = [];
  /** @type {string[]} */
  const failed = [];
  const folders = projectFolders(transcript);
  const hasTranscript = folders.some((f) => present(path.join(f, `${sid}.jsonl`)));
  const row = collectSessions({ only: [sid], includeArchived: true }).sessions[0] ?? null;
  // Without a row and without a transcript there is nothing that proves what the session was, and nothing to remove.
  if (!row && !hasTranscript) return result(true, sid, deleted, failed);
  if (!row?.incognito) return result(false, sid, deleted, failed, "no_incognito");
  if (row.pid || processesOfSession(sid).length) return result(false, sid, deleted, failed, "sesion_viva");
  if (isPanelOwned(sid)) return result(false, sid, deleted, failed, "del_panel");

  // What Claude Code and the panel keep beside the transcript.
  for (const [dir, name] of /** @type {const} */ ([
    ["debug", `${sid}.txt`],
    ["file-history", sid],
    ["session-env", sid],
  ])) {
    const folder = realFolder(path.join(CLAUDE_HOME, dir));
    if (folder) removeNamed(folder, name, deleted, failed);
  }
  const todos = realFolder(path.join(CLAUDE_HOME, "todos"));
  if (todos) {
    /** @type {string[]} */
    let names = [];
    try {
      names = fs.readdirSync(todos);
    } catch {
      /* no todos */
    }
    for (const n of names)
      if (n.toLowerCase().startsWith(sid) && n.toLowerCase().endsWith(".json")) removeNamed(todos, n, deleted, failed);
  }
  const attachments = realFolder(ATTACHMENTS.dir);
  if (attachments) removeNamed(attachments, sid, deleted, failed); // what the panel sent to it
  cleanHistory(sid, deleted, failed);
  cleanDb(sid, deleted, failed);
  // The transcript is the anchor a later sweep finds the session by: it stays while anything else is left.
  if (failed.length) return result(false, sid, deleted, failed, "rastro_en_uso");
  // The fence is per copy: a transcript and its folder go only from a projects folder whose own transcript carries
  // the mark, never on the strength of another copy's row. An unmarked or unreadable copy stays.
  /** @type {string[]} */
  const kept = [];
  /** @type {string[]} */
  const mine = [];
  for (const folder of folders) {
    if (!present(path.join(folder, `${sid}.jsonl`))) continue;
    if (transcriptIsMarked(folder, sid)) mine.push(folder);
    else kept.push(path.join(folder, `${sid}.jsonl`));
  }
  for (const folder of mine) {
    const before = failed.length;
    removeNamed(folder, sid, deleted, failed); // the subagents folder
    if (failed.length === before) removeNamed(folder, `${sid}.jsonl`, deleted, failed);
  }
  const pending = mine.some((f) => present(path.join(f, `${sid}.jsonl`)));
  const res = result(!pending && !failed.length, sid, deleted, failed, pending ? "transcripcion_en_uso" : undefined);
  if (kept.length) res.kept = kept;
  return res;
}

/**
 * Incognito sessions that are closed and must be deleted: no live process, not handled by the panel's own CLI (a
 * sleeping one is not closed) and GRACE_S without activity.
 * @param {SessionRow[]} sessions
 * @param {{ isPanelOwned?: (sid: string) => boolean, now?: number }} [opts]
 * @returns {SessionRow[]}
 */
export function dueForDeletion(sessions, { isPanelOwned = () => false, now = Date.now() } = {}) {
  return sessions.filter(
    (s) => s.incognito && !s.pid && !isPanelOwned(s.session_id) && (now - ms(s.last_activity)) / 1000 >= GRACE_S,
  );
}

/** @type {SweepStatus} */
let last = { at: null, borradas: [], error: null };

/**
 * One pass: deletes the trace of every incognito session that is due. Sessions of the last 7 days are looked at.
 * @param {{ isPanelOwned: (sid: string) => boolean }} opts
 * @returns {SweepStatus}
 */
export function sweep({ isPanelOwned }) {
  const sessions = collectSessions({ hours: 168, includeArchived: true }).sessions;
  /** @type {string[]} */
  const borradas = [];
  for (const s of dueForDeletion(sessions, { isPanelOwned })) {
    const r = deleteTrace(s.session_id, { transcript: s.transcript_path, isPanelOwned });
    if (r.ok) borradas.push(s.session_id.slice(0, 8));
  }
  last = { at: new Date().toISOString(), borradas, error: null };
  return last;
}
/** What the last sweep did. */
export const incognitoStatus = () => last;

/**
 * Starts the minute sweep (the server entry calls it once).
 * @param {{ isPanelOwned: (sid: string) => boolean }} opts
 */
export function startIncognito({ isPanelOwned }) {
  setInterval(() => {
    try {
      sweep({ isPanelOwned });
    } catch (e) {
      last = { ...last, error: errorMessage(e) }; // the next tick tries again
    }
  }, TICK_MS).unref?.();
}
