/**
 * Auto-accept: approves the permission prompts of the VS Code chats it is switched on for (per session, or every
 * VS Code chat with the global switch), with no confirmation anywhere in the panel.
 *
 * Trigger: Claude Code's live registry (~/.claude/sessions/<pid>.json) says status "waiting" with waitingFor
 * containing "permission". One waiting period (session id + statusUpdatedAt) is one prompt instance.
 * Per instance: up to MAX_ATTEMPTS approvals through the UI worker, each verified (the dialog's own buttons are gone,
 * or the registry left that waiting period), with a backoff between attempts; it ends approved, failed, skipped
 * (a question with options, which has no right answer to pick blindly) or resolved (answered elsewhere).
 * The worker only ever clicks the plain "Yes" of a dialog that shows both Yes and No, and selects the chat's tab
 * through UI Automation (no focus change, no link); the tab the user had selected in that group is selected again.
 *
 * createAutoAccepter(deps) holds the logic with injected I/O (unit tested); startAutoAccept() wires the real
 * registry, database flags and UI worker.
 */
import { CLI_SESSIONS, KEYBOARD_ON, VSCODE } from "../config.mjs";
import { errorMessage } from "../errors.mjs";
import { isJarvisSession } from "../projects/jarvis-state.mjs";
import { openSessionsDb, pendingRequest, readLiveRegistry, sessionRow } from "../sessions/index.mjs";
import { log, request } from "./ui-worker.mjs";
import { ownerLabelFor, storageFileFor } from "./windows.mjs";

export const TICK_MS = 1500;
export const MAX_ATTEMPTS = 3;
export const BACKOFF_MS = [0, 2500, 6000];
export const VERIFY_MS = 5000;
const EVENTS_KEEP = 200;
const ALL_FLAG = "auto_accept_all";
const FLAGS_SQL = "CREATE TABLE IF NOT EXISTS monitor_flags (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);";
const OPEN = new Set(["pending", "retrying"]);

/**
 * True when a live registry entry is a VS Code chat waiting on a permission prompt.
 * @param {LiveEntry | null | undefined} l
 */
export function isPermissionWait(l) {
  return (
    !!l &&
    l.alive !== false &&
    l.entrypoint === "claude-vscode" &&
    l.status === "waiting" &&
    /permission/i.test(l.waiting_for ?? "")
  );
}

/**
 * @param {string} sid
 * @param {LiveEntry | null | undefined} l
 */
const keyOf = (sid, l) => `${sid}|${l?.status_at ?? ""}`;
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
 * deps:
 *   readRegistry()            Map<sessionId, { alive, entrypoint, status, waiting_for, status_at, cwd }>
 *   readFlags()               { all: boolean, sessions: Set<sessionId> }
 *   approve(sid, live)        Promise<{ ok, reason, verified?, via?, window?, button? }>
 *   classify(sid)             "choice" | other kind | null (pending request kind from the transcript)
 *   now(), sleep(ms)          clock (injectable for tests)
 *
 * @typedef {{ alive?: boolean, entrypoint?: string | null, status?: string | null, waiting_for?: string | null,
 *   status_at?: string | null, cwd?: string | null }} LiveEntry
 * @typedef {{ ok: boolean, reason?: string, verified?: boolean, via?: string, window?: string, button?: string,
 *   detail?: string }} ApproveResult
 * @param {{ readRegistry: () => Map<string, LiveEntry>, readFlags: () => { all: boolean, sessions: Set<string> },
 *   approve: (sid: string, live: LiveEntry) => Promise<ApproveResult>, classify?: (sid: string) => string | null,
 *   now?: () => number, sleep?: (ms: number) => Promise<unknown>, verifyMs?: number, maxAttempts?: number,
 *   backoffMs?: number[] }} deps
 *
 * One prompt instance: a waiting period of one session and what the loop did about it.
 * @typedef {{ sid: string, key: string, attempts: number, status: string, next_at: number, since: string,
 *   reason?: string, updated_at?: string }} PromptInstance
 * One outcome the loop recorded (see autoAcceptStatus).
 * @typedef {{ at: string, session_id: string, status: string, reason: string, attempt: number,
 *   [extra: string]: unknown }} AcceptEvent
 */
export function createAutoAccepter({
  readRegistry,
  readFlags,
  approve,
  classify = () => null,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  verifyMs = VERIFY_MS,
  maxAttempts = MAX_ATTEMPTS,
  backoffMs = BACKOFF_MS,
}) {
  /** @type {Map<string, PromptInstance>} */
  const instances = new Map();
  /** @type {AcceptEvent[]} */
  const events = [];
  let busy = false;

  const iso = () => new Date(now()).toISOString();
  /**
   * @param {PromptInstance} inst
   * @param {string} status
   * @param {string} reason
   * @param {Record<string, unknown>} [extra]
   */
  function record(inst, status, reason, extra = {}) {
    inst.status = status;
    inst.reason = reason;
    inst.updated_at = iso();
    events.push({ at: inst.updated_at, session_id: inst.sid, status, reason, attempt: inst.attempts, ...extra });
    if (events.length > EVENTS_KEEP) events.splice(0, events.length - EVENTS_KEEP);
  }
  const stillWaiting = (/** @type {PromptInstance} */ inst) => {
    const l = readRegistry().get(inst.sid);
    return isPermissionWait(l) && keyOf(inst.sid, l) === inst.key;
  };

  /** @param {PromptInstance} inst */
  async function waitLeft(inst) {
    const until = now() + verifyMs;
    while (now() < until) {
      if (!stillWaiting(inst)) return true;
      await sleep(250);
    }
    return !stillWaiting(inst);
  }

  /**
   * @param {PromptInstance} inst
   * @param {LiveEntry} live
   */
  async function attempt(inst, live) {
    inst.attempts++;
    if (safe(() => classify(inst.sid)) === "choice") {
      record(inst, "skipped", "question");
      return;
    }
    /** @type {ApproveResult} */
    let r;
    try {
      r = await approve(inst.sid, live);
    } catch (e) {
      r = { ok: false, reason: "error", detail: errorMessage(e) };
    }
    if (r?.ok && (r.verified || (await waitLeft(inst)))) {
      record(inst, "approved", r.via ?? "clicked", { window: r.window ?? null, button: r.button ?? null });
      return;
    }
    if (!stillWaiting(inst)) {
      record(inst, "resolved", "answered_elsewhere");
      return;
    }
    if (inst.attempts >= maxAttempts) {
      record(inst, "failed", r?.reason ?? "not_verified", { detail: r?.detail ?? null, window: r?.window ?? null });
      return;
    }
    inst.next_at = now() + (backoffMs[inst.attempts] ?? backoffMs.at(-1));
    record(inst, "retrying", r?.reason ?? "not_verified");
  }

  /** One pass: start or continue the open prompt instances of every flagged session, one approval at a time. */
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const flags = readFlags();
      if (!flags.all && flags.sessions.size === 0) {
        instances.clear();
        return;
      }
      const live = readRegistry();
      for (const [key, inst] of instances) {
        const l = live.get(inst.sid);
        if (isPermissionWait(l) && keyOf(inst.sid, l) === key) continue;
        if (OPEN.has(inst.status) && inst.attempts > 0) record(inst, "resolved", "answered_elsewhere");
        instances.delete(key);
      }
      for (const [sid, l] of live) {
        if (!isPermissionWait(l) || !(flags.all || flags.sessions.has(sid))) continue;
        const key = keyOf(sid, l);
        let inst = instances.get(key);
        if (!inst) {
          inst = { sid, key, attempts: 0, status: "pending", next_at: now(), since: iso() };
          instances.set(key, inst);
        }
        if (!OPEN.has(inst.status) || now() < inst.next_at) continue;
        await attempt(inst, l);
      }
    } finally {
      busy = false;
    }
  }

  return {
    tick,
    events: (limit = 50) => events.slice(-limit).reverse(),
    open: () =>
      [...instances.values()].map(({ sid, status, reason, attempts, since, updated_at }) => ({
        session_id: sid,
        status,
        reason,
        attempts,
        since,
        updated_at: updated_at ?? null,
      })),
  };
}

// ---------- production wiring ----------

/** @returns {{ all: boolean, sessions: Set<string> }} */
function readFlags() {
  /** @type {{ all: boolean, sessions: Set<string> }} */
  const out = { all: false, sessions: new Set() };
  /** @type {import("node:sqlite").DatabaseSync | null | undefined} */
  let db;
  try {
    db = openSessionsDb({ readOnly: true });
    if (!db) return out;
    try {
      for (const r of db.prepare("SELECT session_id FROM agent_session_meta WHERE auto_accept = 1").all())
        out.sessions.add(String(r.session_id).toLowerCase());
    } catch {
      /* no table yet */
    }
    try {
      const row = db.prepare("SELECT value FROM monitor_flags WHERE key = ?").get(ALL_FLAG);
      out.all = !!JSON.parse(String(row?.value ?? "false"));
    } catch {
      /* no table yet */
    }
  } catch {
    /* no database yet */
  } finally {
    try {
      db?.close();
    } catch {
      /* closed */
    }
  }
  return out;
}

/**
 * @param {string} sid
 * @param {LiveEntry | undefined} live
 * @returns {Promise<ApproveResult>}
 */
async function approveThroughUi(sid, live) {
  const row = safe(() => sessionRow(sid));
  const titles = [row?.title, row?.auto_title].filter(Boolean);
  const owner = ownerLabelFor(live?.cwd ?? row?.cwd, storageFileFor(VSCODE.userDataDir));
  const r = await request(
    "approve",
    { session: sid, titles, owner_label: owner, decision: "yes", restore: true, wait_ms: 6000 },
    { timeoutMs: 35_000 },
  );
  log(`auto-accept ${sid.slice(0, 8)} -> ${JSON.stringify(r)}`);
  return r;
}

/** @param {string} sid */
function classify(sid) {
  const p = pendingRequest(sid);
  return p?.kind ?? null; // null: nothing pending
}

/** @type {ReturnType<typeof createAutoAccepter> | null} */
let accepter = null;
/** @type {ReturnType<typeof setInterval> | null} */
let timer = null;

/** Starts the auto-accept loop (Windows with the keyboard on only). Idempotent. */
export function startAutoAccept() {
  if (!KEYBOARD_ON || timer) return;
  const loop = createAutoAccepter({ readRegistry: readLiveRegistry, readFlags, approve: approveThroughUi, classify });
  accepter = loop;
  timer = setInterval(() => {
    loop.tick().catch((e) => log(`auto-accept tick: ${e?.message ?? e}`));
  }, TICK_MS);
  timer.unref?.();
}

export function stopAutoAccept() {
  if (timer) clearInterval(timer);
  timer = null;
}

/**
 * Global switch "auto-accept every VS Code chat".
 * @param {unknown} on
 */
export function setAutoAcceptAll(on) {
  const db = openSessionsDb();
  try {
    db.exec(FLAGS_SQL);
    db.prepare(`INSERT INTO monitor_flags (key, value, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(
      ALL_FLAG,
      JSON.stringify(!!on),
      new Date().toISOString(),
    );
  } finally {
    db.close();
  }
  return autoAcceptStatus();
}

// ---------- panel-owned sessions ----------
// A panel-owned session (panel-cli/manager.mjs) answers its permission requests over the protocol: it needs no UI
// worker and no registry polling, so the loop above never sees it. It auto-accepts under the same switches (its own
// auto_accept flag, or the global switch) and records each approval here, so the page lists it with the others.

/** Outcomes of the panel-owned sessions, oldest first. @type {AcceptEvent[]} */
const panelEvents = [];

/**
 * Whether a tool permission of a panel-owned session is approved on its own: its auto_accept flag or the global switch
 * (never for the Jarvis session).
 * @param {string} sid
 */
export function isAutoAccepted(sid) {
  // The Jarvis session is never auto-accepted, by neither switch: whatever it does is answered by the person.
  if (isJarvisSession(sid)) return false;
  const flags = readFlags();
  return flags.all || flags.sessions.has(String(sid).toLowerCase());
}

/**
 * Records one automatic approval of a panel-owned session, in the format of the VS Code outcomes.
 * @param {string} sid
 * @param {string} tool the tool that asked
 * @param {string} requestId
 */
export function recordPanelAutoAccept(sid, tool, requestId) {
  panelEvents.push({
    at: new Date().toISOString(),
    session_id: sid,
    status: "approved",
    reason: "panel_cli",
    attempt: 1,
    tool,
    request_id: requestId,
    window: null,
    button: null,
  });
  if (panelEvents.length > EVENTS_KEEP) panelEvents.splice(0, panelEvents.length - EVENTS_KEEP);
}

/** State for GET /api/autoaccept: switches, open prompt instances and the latest outcomes. */
/** @param {{ limit?: number }} [opts] */
export function autoAcceptStatus({ limit = 50 } = {}) {
  const flags = readFlags();
  const events = [...(accepter?.events(limit) ?? []), ...panelEvents.slice(-limit).reverse()]
    .sort((x, y) => y.at.localeCompare(x.at))
    .slice(0, limit);
  return {
    // The global switch acts on VS Code tabs (UI automation: Windows and the keyboard on) and on the panel's own
    // sessions (no UI needed): it is usable when either is; `keyboard` says whether VS Code tabs are covered.
    available: KEYBOARD_ON || CLI_SESSIONS.on,
    keyboard: KEYBOARD_ON,
    running: !!timer,
    all: flags.all,
    sessions: [...flags.sessions].filter((sid) => !isJarvisSession(sid)),
    open: accepter?.open() ?? [],
    events,
  };
}
