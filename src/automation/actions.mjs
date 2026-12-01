/**
 * Actions on the VS Code chat of a session, through the UI worker (powershell/worker.ps1, VsCodeUi.psm1):
 *
 *   revealSession(id)                                   bring its chat to the front in the window that holds it
 *   respondToSession(id, { decision | keys | options, expect })   answer its permission dialog or its question
 *   sendToSession(id, text)                             paste and send a message in its chat
 *   closeSession(id)                                    close its editor tab
 *   locateSession(id), automationSnapshot()             read only: where it is / every window and tab
 *
 * Every action resolves the session's window the same way: its editor tab in ANY VS Code window (selected through
 * UI Automation), or its owner window (windows.mjs, from VS Code's own state) brought to the front before the open
 * link is sent once. A link is never sent blind: VS Code would hand it to the last active window, which answers with
 * a new, empty chat. All actions share the worker's single queue. Disabled outside Windows or with config.keyboard = false.
 */
import { CLAUDE_HOME, KEYBOARD_ON, VSCODE } from "../config.mjs";
import { pendingRequest, sessionRow } from "../sessions/index.mjs";
import { log, request } from "./ui-worker.mjs";
import { ownerLabelFor, storageFileFor } from "./windows.mjs";

const SID_RE = /^[0-9a-f-]{36}$/i;
/** @type {Record<string, "yes" | "no">} */
const KEY_DECISION = { 1: "yes", y: "yes", enter: "yes", 2: "no", n: "no", esc: "no" };
/**
 * The result of `fn`, or null when it throws.
 * @template T
 * @param {() => T} fn
 * @returns {T | null}
 */
const safe = (fn) => {
  try {
    return fn();
  } catch {
    return null;
  }
};

/**
 * Worker arguments that identify a session's chat: id, title candidates and owner window label.
 * @param {Pick<import("../sessions/collect.mjs").SessionRow, "session_id" | "title" | "auto_title" | "cwd">} row
 */
export function sessionTarget(row) {
  return {
    session: row.session_id,
    titles: [row.title, row.auto_title].filter(Boolean),
    owner_label: ownerLabelFor(row.cwd, storageFileFor(VSCODE.userDataDir)),
  };
}

/**
 * The session row and its worker arguments, or { error } when it cannot be targeted. Callers test `args`, which is
 * absent exactly when `error` is set.
 * @param {string} id
 * @param {{ live?: boolean }} [opts]
 * @returns {{ error: string, row?: undefined, args?: undefined } | { error?: undefined, row: NonNullable<ReturnType<typeof sessionRow>>, args: ReturnType<typeof sessionTarget> }}
 */
function resolve(id, { live = true } = {}) {
  if (!SID_RE.test(String(id))) return { error: "invalid_session" };
  const row = safe(() => sessionRow(String(id).toLowerCase()));
  if (!row) return { error: "not_found" };
  if (live && (!row.pid || row.entrypoint !== "claude-vscode")) return { error: "not_open" };
  return { row, args: sessionTarget(row) };
}

const disabled = () => ({ ok: false, reason: "keyboard_disabled" });

/**
 * Decision from an explicit decision or the legacy keys ("1" approve, "2"/"esc" reject).
 * @param {{ decision?: string, keys?: unknown[] }} [answer]
 * @returns {"yes" | "no" | null}
 */
export function decisionOf({ decision, keys } = {}) {
  if (decision === "yes" || decision === "no") return decision;
  for (const k of Array.isArray(keys) ? keys : []) {
    const d = KEY_DECISION[String(k).toLowerCase()];
    if (d) return d;
  }
  return null;
}

/**
 * Answers the session's pending prompt. With `expect` (the pending request id the user reviewed), refuses when the
 * session has moved on to another prompt meanwhile, so a click never approves something nobody read.
 * @param {string} id
 * @param {{ decision?: string, keys?: unknown[], options?: unknown[], expect?: string | null }} [answer]
 */
export async function respondToSession(id, { decision, keys, options, expect } = {}) {
  if (!KEYBOARD_ON) return disabled();
  const opts = (Array.isArray(options) ? options : [])
    .map((o) => String(o))
    .filter((o) => o.trim())
    .slice(0, 8);
  const d = decisionOf({ decision, keys });
  if (!d && !opts.length) return { ok: false, reason: "no_keys" };
  const t = resolve(id);
  if (!t.args) return { ok: false, reason: t.error };
  if (expect) {
    const p = safe(() => pendingRequest(t.row.session_id));
    if (p?.id && p.id !== expect) return { ok: false, reason: "changed", now: p.summary ?? null };
  }
  const out = opts.length
    ? await request("answer", { ...t.args, options: opts }, { timeoutMs: 35_000 })
    : await request("approve", { ...t.args, decision: d, restore: false, wait_ms: 6000 }, { timeoutMs: 35_000 });
  log(
    `respond ${t.row.session_id.slice(0, 8)} ${opts.length ? `options=${opts.join("|")}` : `decision=${d}`} -> ${JSON.stringify(out)}`,
  );
  return out;
}

/**
 * Pastes and sends a message in the session's chat.
 * @param {string} id
 * @param {unknown} text
 */
export async function sendToSession(id, text) {
  if (!KEYBOARD_ON) return disabled();
  const msg = String(text ?? "").trim();
  if (!msg) return { ok: false, reason: "no_text" };
  if (msg.length > 20_000) return { ok: false, reason: "too_long" };
  const t = resolve(id);
  if (!t.args) return { ok: false, reason: t.error };
  const out = await request(
    "send",
    { ...t.args, text: msg, transcript: t.row.transcript_path ?? null },
    { timeoutMs: 45_000 },
  );
  log(`send ${t.row.session_id.slice(0, 8)} -> ${JSON.stringify(out)}`);
  return out;
}

/** @param {string} id */
export async function closeSession(id) {
  if (!KEYBOARD_ON) return disabled();
  const t = resolve(id);
  if (!t.args) return { ok: false, reason: t.error };
  const out = await request("close", t.args, { timeoutMs: 25_000 });
  log(`close ${t.row.session_id.slice(0, 8)} -> ${JSON.stringify(out)}`);
  return out;
}

/**
 * Brings the session's chat to the front. A closed session is reopened through the open link, but only in its owner
 * window (focused first); with no known owner window nothing is sent (reason window_unknown).
 * @param {string} id
 * @param {{ prompt?: unknown }} [opts]
 */
export async function revealSession(id, { prompt = "" } = {}) {
  if (!KEYBOARD_ON) return disabled();
  const t = resolve(id, { live: false });
  if (!t.args) return { ok: false, reason: t.error };
  const out = await request(
    "reveal",
    { ...t.args, prompt: String(prompt ?? "").slice(0, 20_000) },
    { timeoutMs: 25_000 },
  );
  log(`reveal ${t.row.session_id.slice(0, 8)} -> ${JSON.stringify(out)}`);
  return out;
}

/**
 * Read only: where the session's chat is and what an action would do.
 * @param {string} id
 */
export async function locateSession(id) {
  if (!KEYBOARD_ON) return disabled();
  const t = resolve(id, { live: false });
  if (!t.args) return { ok: false, reason: t.error };
  return {
    ...(await request("locate", t.args, { timeoutMs: 20_000 })),
    owner_label: t.args.owner_label,
    titles: t.args.titles,
  };
}

/** Read only: every VS Code window, its editor tabs and whether a permission dialog is visible. */
export async function automationSnapshot() {
  if (!KEYBOARD_ON) return disabled();
  return request("snapshot", {}, { timeoutMs: 30_000 });
}

/** Presses Enter in a new chat the panel opened with a prompt (see open-chat.mjs). */
export function submitNewChat() {
  if (!KEYBOARD_ON) return Promise.resolve(disabled());
  return request("submit_new_chat", { title_pattern: VSCODE.titleRe, claude_home: CLAUDE_HOME }, { timeoutMs: 45_000 });
}
