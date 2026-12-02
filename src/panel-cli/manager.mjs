/**
 * Panel sessions: the panel owns the `claude -p` process instead of a VS Code tab.
 *
 * Every session has an owner: VS Code (UI Automation, automation/) or the panel (this module). The usual routes (send,
 * answer, close, pending) look at the owner and branch here; the front end hardly tells them apart.
 *
 * Protocol (claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio):
 *   message        -> stdin  {type:"user", message:{role:"user", content}}
 *   permission     <- stdout {type:"control_request", request:{subtype:"can_use_tool", tool_name, input, permission_suggestions}}
 *                  -> stdin  {type:"control_response", response:{subtype:"success", request_id, response:{behavior,...}}}
 *   question       = the permission of AskUserQuestion; approved with updatedInput.answers = { "<question>": "<label>" }
 *   leave plan     = the permission of ExitPlanMode
 *   do not ask     = allow + updatedPermissions (the CLI's suggestions, destination "session"); they are also saved in the
 *                    registry and replayed with --allowedTools on relaunch, so they last the whole conversation
 *   interrupt      -> stdin  control_request {subtype:"interrupt"}
 *   model / mode   -> stdin  control_request {subtype:"set_model", model} | {subtype:"set_permission_mode", mode}
 *   effort         -> no documented control_request: the process is relaunched with --effort (with --resume; on Opus 5.5
 *                    and Sonnet 5.5 changing the effort does not invalidate the cache). Messages that arrive meanwhile
 *                    wait in a queue and go to the new process.
 * The protocol is not a documented public API: everything that depends on its shape lives in this file (tested with the
 * CLI of CLI_SESSIONS.tested; test/panel-cli/manager.test.mjs covers it with a fake CLI).
 *
 * Life cycle: the process lives while it works. Idle (no turn, no permissions) for CLI_SESSIONS.idleMin it closes by
 * itself; the next message relaunches it with --resume. The registry (owner, folder, model, mode) is in panel.db, so
 * restarting the panel only cuts a turn in progress. Every process is a child of this server (never detached): closeAll
 * kills them when the server stops, and nothing is relaunched after it.
 *
 * Field names of the events and of the state (tipo, estado, vivo, pendientes...) and the reasons of the errors are what
 * the page reads over the routes: they stay as upstream wrote them.
 */
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isAutoAccepted, recordPanelAutoAccept } from "../automation/auto-accept.mjs";
import { CLI_SESSIONS, DB_PATH, SCRIBE } from "../config.mjs";
import { errorMessage } from "../errors.mjs";
import { isJarvisSession } from "../projects/jarvis-state.mjs";
import { classifyRequest } from "../sessions/pending.mjs";
import { UUID_RE } from "../sessions/text.mjs";

/** @typedef {import("../sessions/text.mjs").ToolInput} ToolInput */
/**
 * A rule or mode the CLI suggests when it asks for a permission.
 * @typedef {{ type?: string, behavior?: string, destination?: string, mode?: string,
 *   rules?: { toolName?: string, ruleContent?: string }[], [key: string]: unknown }} PermissionSuggestion
 */
/** @typedef {{ type?: string, text?: string, id?: string, name?: string }} StreamBlock */
/** @typedef {{ subtype?: string, tool_name?: string, input?: ToolInput, description?: string, permission_suggestions?: PermissionSuggestion[] }} StreamRequest */
/**
 * One line the CLI writes to stdout (stream-json). Every key is optional: the protocol is not a documented API.
 * @typedef {object} StreamMessage
 * @property {string} [type]
 * @property {string} [subtype]
 * @property {string} [session_id]
 * @property {string} [model]
 * @property {string} [permissionMode]
 * @property {string} [request_id]
 * @property {StreamRequest} [request]
 * @property {{ content?: StreamBlock[] }} [message]
 * @property {boolean} [is_error]
 * @property {string} [result]
 * @property {number} [total_cost_usd]
 */

/**
 * One event of a panel session, in memory (the last MAX_EVENTS), pushed to the page over SSE as { seq, tipo, texto }.
 * @typedef {object} PanelEvent
 * @property {number} seq
 * @property {number} t epoch ms
 * @property {string} tipo inicio | texto | herramienta | fin_turno | permiso | permiso_resuelto | usuario | aviso | error | proceso | cerrada
 * @property {string} [texto]
 * @property {string} [session_id]
 * @property {string} [model]
 * @property {string} [modo]
 * @property {string} [id]
 * @property {string} [nombre]
 * @property {boolean} [ok]
 * @property {string} [subtipo]
 * @property {number} [costo]
 * @property {string} [request_id]
 * @property {string} [herramienta]
 * @property {string} [decision]
 * @property {boolean} [auto]
 * @property {boolean} [recordar]
 * @property {number | null} [codigo]
 * @property {string} [stderr]
 * @property {number | undefined} [pid]
 * @property {boolean} [nueva]
 */
/** @typedef {Omit<PanelEvent, "seq" | "t">} NewEvent */

/**
 * A permission request waiting for the person (kept until answered).
 * @typedef {object} PermissionPrompt
 * @property {string} request_id
 * @property {string} herramienta the tool that asks
 * @property {ToolInput} input
 * @property {string} descripcion
 * @property {PermissionSuggestion[]} sugerencias
 * @property {boolean} decision a decision of the person (AskUserQuestion, ExitPlanMode): auto-accept never answers it
 * @property {string} at ISO time
 */

/**
 * What the page and the routes read about a panel session (null from `state` when the session is not the panel's).
 * @typedef {object} PanelState
 * @property {string} session_id
 * @property {string} cwd
 * @property {string | null} model
 * @property {string} modo
 * @property {string | null} effort
 * @property {boolean} vivo the process runs
 * @property {number | null} pid
 * @property {string} estado trabajando | esperando | permiso | dormida
 * @property {number} costo USD of the turns this panel ran
 * @property {PermissionPrompt[]} pendientes
 * @property {string[]} reglas "do not ask again" rules (for --allowedTools)
 * @property {string | null} ultimo_error why the process last ended badly, while asleep
 */

/**
 * A row of panel_cli_sesiones.
 * @typedef {object} RegistryRow
 * @property {string} session_id
 * @property {string} cwd
 * @property {string | null} model
 * @property {string | null} modo
 * @property {number} iniciada 1 once the transcript exists (it resumes with --resume)
 * @property {string | null} reglas JSON list of "do not ask again" rules
 * @property {string | null} effort
 * @property {string | null} creada
 * @property {string | null} actualizada
 */
/**
 * What `put` accepts: a partial row, merged over the stored one.
 * @typedef {object} RegistryPatch
 * @property {string} session_id
 * @property {string} [cwd]
 * @property {string | null} [model]
 * @property {string | null} [modo]
 * @property {boolean | number} [iniciada]
 * @property {string | null} [reglas]
 * @property {string | null} [effort]
 */
/** @typedef {ReturnType<typeof createRegistry>} Registry */

/**
 * One process of a session in memory.
 * @typedef {object} LiveSession
 * @property {string} sid
 * @property {string} cwd
 * @property {string | null} model
 * @property {string} modo
 * @property {string | null} effort
 * @property {boolean} iniciada
 * @property {string} estado
 * @property {number} costo
 * @property {boolean} reiniciar a relaunch is pending (effort changed)
 * @property {string[]} cola messages waiting for the relaunched process
 * @property {number} seq
 * @property {PanelEvent[]} eventos
 * @property {Map<string, PermissionPrompt>} pendientes
 * @property {import("node:child_process").ChildProcessWithoutNullStreams | null} proc
 * @property {ReturnType<typeof setTimeout> | undefined} idle
 * @property {number} enCurso user messages written to this process whose turn has not ended: the CLI queues a message
 *   sent during a turn and runs it as the next turn, so the end of one turn does not mean the session is waiting
 * @property {ReturnType<typeof setTimeout> | undefined} settle armed when a turn ends with messages still queued
 * @property {number | null} salida exit code of the last process
 * @property {string | null} fallo why the process could not start
 */

const MAX_EVENTS = 500;
/** @type {(s: unknown, n: number) => string} */
const cut = (s, n) => {
  const t = String(s ?? "");
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
/**
 * A normalized session id (the registry keys are lower case).
 * @param {unknown} sid
 */
const key = (sid) => String(sid ?? "").toLowerCase();
/**
 * An error the routes can answer: `reason` is the code the page words, `status` the HTTP code.
 * @param {string} reason
 * @param {string} message
 * @param {number} [status]
 * @returns {Error & { reason: string, status: number }}
 */
const fail = (reason, message, status = 400) => Object.assign(new Error(message), { reason, status });

/** Tools that are the person's decisions: auto-accept never answers them. */
export const DECISIONS = new Set(["AskUserQuestion", "ExitPlanMode"]);
export const MODES = new Set(["default", "acceptEdits", "plan", "bypassPermissions"]);
export const MODELS = new Set(["opus", "sonnet", "haiku", "fable", "opusplan"]);
export const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

/**
 * CLI arguments. nueva: fixes the id (--session-id); otherwise it resumes (--resume).
 * @param {{ sessionId?: string, nueva?: boolean, model?: string | null, permissionMode?: string | null,
 *   effort?: string | null, allowedTools?: string[] }} [opts]
 */
export function cliArgs({ sessionId, nueva = false, model, permissionMode, effort, allowedTools = [] } = {}) {
  const a = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-prompt-tool",
    "stdio",
  ];
  if (sessionId) a.push(nueva ? "--session-id" : "--resume", String(sessionId));
  if (model) a.push("--model", String(model));
  if (permissionMode && MODES.has(permissionMode)) a.push("--permission-mode", permissionMode);
  if (effort && EFFORTS.has(effort)) a.push("--effort", effort);
  if (allowedTools.length) a.push("--allowedTools", ...allowedTools); // variadic: always last
  return a;
}

/**
 * The answer to an AskUserQuestion: { "<question text>": "<chosen label>" }. `chosen` is keyed by question index or
 * text; a list of labels (multi-select) is joined.
 * @param {{ questions?: { question?: string }[] } | undefined} input
 * @param {Record<string, unknown> | undefined} chosen
 * @returns {Record<string, string>}
 */
export function questionAnswers(input, chosen) {
  /** @type {Record<string, string>} */
  const answers = {};
  for (const [i, q] of (input?.questions ?? []).entries()) {
    const text = String(q.question ?? i);
    const v = chosen?.[text] ?? chosen?.[i];
    if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length))
      answers[text] = Array.isArray(v) ? v.join(", ") : String(v);
  }
  return answers;
}

/**
 * The rules the CLI suggested, but only for this session (nothing is written to the repo's settings).
 * @param {unknown} suggestions
 * @returns {PermissionSuggestion[]}
 */
export const sessionRules = (suggestions) =>
  (Array.isArray(suggestions) ? suggestions : [])
    .filter((s) => s && typeof s === "object")
    .map((s) => ({ ...s, destination: "session" }));

/**
 * The "allow" rules of the suggestions, in the --allowedTools format: Tool(content) or Tool.
 * @param {unknown} suggestions
 * @returns {string[]}
 */
export function allowedRules(suggestions) {
  /** @type {string[]} */
  const out = [];
  for (const s of Array.isArray(suggestions) ? suggestions : []) {
    if (s?.type !== "addRules" || (s.behavior && s.behavior !== "allow")) continue;
    for (const r of s.rules ?? [])
      if (r?.toolName) out.push(r.ruleContent ? `${r.toolName}(${r.ruleContent})` : String(r.toolName));
  }
  return out;
}
/** @param {{ reglas?: string | null } | null | undefined} reg */
const readRules = (reg) => {
  try {
    const x = JSON.parse(reg?.reglas ?? "[]");
    return Array.isArray(x) ? x.map(String) : [];
  } catch {
    return [];
  }
};

/**
 * Turns a CLI line into events (without the internal thinking).
 * @param {StreamMessage} m
 * @returns {NewEvent[]}
 */
export function normalizeLine(m) {
  /** @type {NewEvent[]} */
  const out = [];
  if (m.type === "system" && m.subtype === "init")
    out.push({ tipo: "inicio", session_id: m.session_id, model: m.model, modo: m.permissionMode });
  else if (m.type === "assistant") {
    for (const c of m.message?.content ?? []) {
      if (c.type === "text" && c.text) out.push({ tipo: "texto", texto: cut(c.text, 4000) });
      else if (c.type === "tool_use") out.push({ tipo: "herramienta", id: c.id, nombre: c.name });
    }
  } else if (m.type === "result") {
    out.push({
      tipo: "fin_turno",
      ok: !m.is_error,
      subtipo: m.subtype,
      costo: m.total_cost_usd ?? 0,
      texto: m.is_error ? cut(m.result, 500) : undefined,
    });
  }
  return out;
}

// ---------- persistent registry (panel.db) ----------
const REGISTRY_SQL = `
CREATE TABLE IF NOT EXISTS panel_cli_sesiones (
  session_id  TEXT PRIMARY KEY,
  cwd         TEXT NOT NULL,
  model       TEXT,
  modo        TEXT,
  iniciada    INTEGER NOT NULL DEFAULT 0,   -- 1: the transcript exists already (resumed with --resume)
  reglas      TEXT,                         -- JSON: "do not ask again" rules (--allowedTools on relaunch)
  effort      TEXT,                         -- effort (--effort); null = the model's or the configuration's
  creada      TEXT,
  actualizada TEXT
);`;

/**
 * Registry in SQLite. memory: true for the tests.
 * @param {{ memory?: boolean, dbPath?: string }} [opts]
 */
export function createRegistry({ memory = false, dbPath = DB_PATH } = {}) {
  /** @param {RegistryRow | undefined} prev @param {RegistryPatch} r @param {string} now @returns {RegistryRow} */
  const merged = (prev, r, now) => ({
    session_id: r.session_id,
    cwd: String(r.cwd ?? prev?.cwd ?? ""),
    model: r.model === undefined ? (prev?.model ?? null) : r.model,
    modo: r.modo === undefined ? (prev?.modo ?? null) : r.modo,
    iniciada: (r.iniciada === undefined ? prev?.iniciada : r.iniciada) ? 1 : 0,
    reglas: r.reglas === undefined ? (prev?.reglas ?? null) : r.reglas,
    effort: r.effort === undefined ? (prev?.effort ?? null) : r.effort,
    creada: prev?.creada ?? now,
    actualizada: now,
  });
  if (memory) {
    /** @type {Map<string, RegistryRow>} */
    const m = new Map();
    return {
      /** @param {string} sid @returns {RegistryRow | null} */
      get: (sid) => m.get(sid) ?? null,
      /** @returns {RegistryRow[]} */
      list: () => [...m.values()],
      /** @param {RegistryPatch} r */
      put: (r) => {
        m.set(r.session_id, merged(m.get(r.session_id), r, new Date().toISOString()));
      },
      /** @param {string} sid */
      del: (sid) => {
        m.delete(sid);
      },
    };
  }
  const open = () => {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 3000;");
    db.exec(REGISTRY_SQL);
    const cols = db
      .prepare("PRAGMA table_info(panel_cli_sesiones)")
      .all()
      .map((c) => c.name);
    if (!cols.includes("reglas")) db.exec("ALTER TABLE panel_cli_sesiones ADD COLUMN reglas TEXT");
    if (!cols.includes("effort")) db.exec("ALTER TABLE panel_cli_sesiones ADD COLUMN effort TEXT");
    return db;
  };
  /**
   * @template T
   * @param {(db: DatabaseSync) => T} fn
   * @returns {T}
   */
  const withDb = (fn) => {
    const db = open();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  return {
    /** @param {string} sid @returns {RegistryRow | null} */
    get: (sid) =>
      withDb(
        (db) =>
          /** @type {RegistryRow | undefined} */ (
            db.prepare("SELECT * FROM panel_cli_sesiones WHERE session_id = ?").get(sid)
          ) ?? null,
      ),
    /** @returns {RegistryRow[]} */
    list: () => withDb((db) => /** @type {RegistryRow[]} */ (db.prepare("SELECT * FROM panel_cli_sesiones").all())),
    /** @param {RegistryPatch} r */
    put: (r) => {
      withDb((db) => {
        const prev = /** @type {RegistryRow | undefined} */ (
          db.prepare("SELECT * FROM panel_cli_sesiones WHERE session_id = ?").get(r.session_id)
        );
        const x = merged(prev, r, new Date().toISOString());
        db.prepare(
          `INSERT INTO panel_cli_sesiones (session_id, cwd, model, modo, iniciada, reglas, effort, creada, actualizada) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET cwd = excluded.cwd, model = excluded.model, modo = excluded.modo, iniciada = excluded.iniciada, reglas = excluded.reglas, effort = excluded.effort, actualizada = excluded.actualizada`,
        ).run(x.session_id, x.cwd, x.model, x.modo, x.iniciada, x.reglas, x.effort, x.creada, x.actualizada);
      });
    },
    /** @param {string} sid */
    del: (sid) => {
      withDb((db) => db.prepare("DELETE FROM panel_cli_sesiones WHERE session_id = ?").run(sid));
    },
  };
}

/**
 * The panel's manager of sessions. exe and prefix let the tests use a fake CLI (`exe prefix... args`).
 * autoAccept decides, per session, whether a tool permission is approved on its own (its default honours the session's
 * auto_accept flag and the global switch); onAutoAccept reports each automatic approval to the auto-accept outcomes.
 * @param {{ exe?: string, prefix?: string[], env?: NodeJS.ProcessEnv, registry?: Registry,
 *   autoAccept?: (sid: string) => boolean, onAutoAccept?: (sid: string, tool: string, requestId: string) => void,
 *   idleMs?: number, settleMs?: number }} [opts]
 */
export function createManager({
  exe = SCRIBE.claude,
  prefix = [],
  env,
  registry = createRegistry(),
  autoAccept = isAutoAccepted,
  onAutoAccept = recordPanelAutoAccept,
  idleMs = CLI_SESSIONS.idleMin * 60_000,
  // A turn ended while a later message was still queued in the CLI: the next turn is expected at once. If nothing
  // arrives for this long the CLI folded that message into the turn that ended, and the session is waiting after all.
  settleMs = 15_000,
} = {}) {
  /** @type {Map<string, LiveSession>} */
  const live = new Map(); // session_id -> process and state in memory
  const baseEnv =
    env ??
    Object.fromEntries(
      Object.entries(process.env).filter(
        ([k]) =>
          !/^(VSCODE_|ELECTRON_|CHROME_CRASHPAD|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_SSE_PORT)/i.test(
            k,
          ),
      ),
    );
  /** @type {Map<string, Set<(e: PanelEvent) => void>>} */
  const subs = new Map(); // session_id -> live notices for the page (SSE)
  let closing = false; // set by closeAll: nothing is launched or relaunched after the server stops

  /**
   * @param {LiveSession} v
   * @param {NewEvent} ev
   */
  function emit(v, ev) {
    /** @type {PanelEvent} */
    const e = { seq: ++v.seq, t: Date.now(), ...ev };
    v.eventos.push(e);
    if (v.eventos.length > MAX_EVENTS) v.eventos.splice(0, v.eventos.length - MAX_EVENTS);
    for (const fn of subs.get(v.sid) ?? []) {
      try {
        fn(e);
      } catch {
        /* a dropped subscriber */
      }
    }
  }
  /**
   * @param {LiveSession} v
   * @param {object} obj
   */
  const write = (v, obj) => {
    if (v.proc?.stdin.writable) v.proc.stdin.write(`${JSON.stringify(obj)}\n`);
  };
  /**
   * @param {LiveSession} v
   * @param {object} request
   */
  const control = (v, request) => write(v, { type: "control_request", request_id: crypto.randomUUID(), request });
  /**
   * @param {LiveSession} v
   * @param {string} request_id
   * @param {object} response
   */
  const reply = (v, request_id, response) =>
    write(v, { type: "control_response", response: { subtype: "success", request_id, response } });

  // Idle: no turn and no pending permissions for idleMs -> the input closes and the CLI ends.
  /** @param {LiveSession} v */
  function rearm(v) {
    clearTimeout(v.idle);
    if (v.estado === "esperando" && !v.pendientes.size && idleMs > 0) {
      v.idle = setTimeout(() => {
        if (v.estado === "esperando" && !v.pendientes.size) {
          emit(v, { tipo: "aviso", texto: "Proceso dormido por inactividad; el próximo mensaje lo retoma" });
          v.proc?.stdin.end();
        }
      }, idleMs);
      v.idle.unref?.();
    }
  }

  /**
   * @param {LiveSession} v
   * @param {StreamMessage} m
   */
  function onRequest(v, m) {
    const r = m.request ?? {};
    if (r.subtype !== "can_use_tool") {
      // Requests the panel does not handle (SDK hooks, the host's MCP...): an explicit error so the turn does not hang.
      write(v, {
        type: "control_response",
        response: { subtype: "error", request_id: m.request_id, error: `no soportado: ${r.subtype}` },
      });
      emit(v, { tipo: "aviso", texto: `Pedido de control no soportado: ${r.subtype}` });
      return;
    }
    /** @type {PermissionPrompt} */
    const p = {
      request_id: String(m.request_id),
      herramienta: String(r.tool_name),
      input: r.input ?? {},
      descripcion: r.description ?? r.input?.description ?? "",
      sugerencias: r.permission_suggestions ?? [],
      decision: DECISIONS.has(String(r.tool_name)),
      at: new Date().toISOString(),
    };
    if (!p.decision && accepts(v.sid)) {
      reply(v, p.request_id, { behavior: "allow", updatedInput: p.input });
      emit(v, {
        tipo: "permiso_resuelto",
        request_id: p.request_id,
        herramienta: p.herramienta,
        decision: "allow",
        auto: true,
      });
      try {
        onAutoAccept(v.sid, p.herramienta, p.request_id);
      } catch {
        /* the outcome list is a convenience: the approval already went */
      }
      return;
    }
    v.pendientes.set(p.request_id, p);
    v.estado = "permiso";
    clearTimeout(v.idle);
    emit(v, { tipo: "permiso", request_id: p.request_id, herramienta: p.herramienta });
  }
  /** @param {string} sid */
  function accepts(sid) {
    if (isJarvisSession(sid)) return false; // Jarvis is never auto-accepted, whatever the switches say
    try {
      return !!autoAccept(sid);
    } catch {
      return false; // no readable flag: ask the person
    }
  }

  /**
   * @param {LiveSession} v
   * @param {string} line
   */
  function onLine(v, line) {
    /** @type {StreamMessage} */
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    if (m.type === "control_request") return onRequest(v, m);
    if (m.type === "control_response") return;
    if (m.type === "control_cancel_request") {
      // The CLI withdrew a permission (for example after an interrupt).
      if (m.request_id && v.pendientes.delete(m.request_id))
        emit(v, { tipo: "permiso_resuelto", request_id: m.request_id, decision: "cancelado" });
      return;
    }
    for (const ev of normalizeLine(m)) {
      if (v.settle && ev.tipo !== "fin_turno") {
        // The queued message's turn is running: nothing to settle.
        clearTimeout(v.settle);
        v.settle = undefined;
      }
      if (ev.tipo === "inicio") {
        if (ev.session_id && ev.session_id !== v.sid)
          emit(v, { tipo: "aviso", texto: `El CLI abrió otra sesión (${ev.session_id})` });
        v.model = ev.model ?? v.model;
        v.modo = ev.modo ?? v.modo;
        if (!v.iniciada) {
          v.iniciada = true;
          registry.put({ session_id: v.sid, cwd: v.cwd, iniciada: true });
        }
        continue; // repeated every turn: not news
      }
      if (ev.tipo === "fin_turno") {
        v.costo += ev.costo ?? 0;
        v.enCurso = Math.max(0, v.enCurso - 1);
        v.estado = v.pendientes.size ? "permiso" : v.enCurso ? "trabajando" : "esperando";
      }
      emit(v, ev);
      if (ev.tipo === "fin_turno") {
        if (v.enCurso) settleLater(v);
        else afterTurn(v);
      }
    }
  }

  /**
   * The session has no turn left: arm the idle timer, and close the input for a pending relaunch (effort change).
   * @param {LiveSession} v
   */
  function afterTurn(v) {
    rearm(v);
    if (v.reiniciar && !v.pendientes.size) {
      clearTimeout(v.idle);
      v.proc?.stdin.end();
    }
  }

  /**
   * A turn ended with messages still queued in the CLI: their turn should start at once. If it does not within
   * settleMs, the CLI took them into the turn that ended: count none left and treat the session as waiting.
   * @param {LiveSession} v
   */
  function settleLater(v) {
    clearTimeout(v.settle);
    v.settle = setTimeout(() => {
      v.settle = undefined;
      if (!v.proc || !v.enCurso) return;
      v.enCurso = 0;
      if (!v.pendientes.size) v.estado = "esperando";
      afterTurn(v);
    }, settleMs);
    v.settle.unref?.();
  }

  /**
   * Launches the process of a registered session (new: --session-id; otherwise --resume).
   * @param {RegistryRow} reg
   * @param {{ nueva?: boolean }} [opts]
   * @returns {LiveSession}
   */
  function launch(reg, { nueva = false } = {}) {
    if (closing) throw fail("cerrando", "El panel se está cerrando", 503);
    if (!reg.cwd || !fs.existsSync(reg.cwd)) throw fail("cwd", `La carpeta de la sesión no existe: ${reg.cwd}`);
    const before = live.get(reg.session_id);
    /** @type {LiveSession} */
    const v = {
      sid: reg.session_id,
      cwd: reg.cwd,
      model: reg.model ?? null,
      modo: reg.modo ?? "default",
      effort: reg.effort ?? null,
      iniciada: !!reg.iniciada,
      estado: "trabajando",
      costo: before?.costo ?? 0,
      reiniciar: false,
      cola: [],
      seq: before?.seq ?? 0,
      eventos: [],
      pendientes: new Map(),
      proc: null,
      idle: undefined,
      enCurso: 0,
      settle: undefined,
      salida: null,
      fallo: null,
    };
    live.set(v.sid, v);
    const proc = spawn(
      exe,
      [
        ...prefix,
        ...cliArgs({
          sessionId: v.sid,
          nueva,
          model: reg.model,
          permissionMode: reg.modo,
          effort: reg.effort,
          allowedTools: readRules(reg),
        }),
      ],
      { cwd: v.cwd, env: baseEnv, windowsHide: true },
    );
    v.proc = proc;
    let buf = "";
    let stderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d) => {
      buf += d;
      let i = buf.indexOf("\n");
      while (i >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) onLine(v, line);
        i = buf.indexOf("\n");
      }
    });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (d) => {
      stderr = cut(stderr + d, 4000);
    });
    proc.stdin.on("error", () => {
      /* the process ended while we wrote: its close event reports it */
    });
    proc.on("error", (e) => {
      v.estado = "dormida";
      v.fallo = e.message;
      emit(v, { tipo: "error", texto: `No se pudo lanzar el CLI: ${e.message}` });
    });
    proc.on("close", (code) => {
      clearTimeout(v.idle);
      clearTimeout(v.settle);
      v.enCurso = 0;
      v.estado = "dormida";
      v.salida = code;
      v.pendientes.clear();
      v.proc = null;
      emit(v, {
        tipo: "cerrada",
        codigo: code,
        stderr: code ? cut(stderr.replace(/Warning: claude\.ai MCP servers blocked[^\n]*\n?/g, ""), 1000) : undefined,
      });
      // A relaunch was asked for (effort change): the new process resumes the session and gets what stayed queued.
      if (!closing && (v.reiniciar || v.cola.length)) {
        const reg2 = registry.get(v.sid);
        if (reg2 && v.cola.length) {
          try {
            const nv = launch(reg2, { nueva: !reg2.iniciada });
            for (const t of v.cola) {
              write(nv, { type: "user", message: { role: "user", content: t } });
              nv.enCurso++;
            }
          } catch (e) {
            emit(v, { tipo: "error", texto: `No se pudo relanzar: ${errorMessage(e)}` });
          }
        }
        v.cola = [];
        v.reiniciar = false;
      }
      if (!registry.get(v.sid) && live.get(v.sid) === v) live.delete(v.sid); // released: nothing left to show
    });
    emit(v, { tipo: "proceso", pid: proc.pid, nueva });
    return v;
  }

  /** @param {string} sid */
  const alive = (sid) => {
    const v = live.get(key(sid));
    return v?.proc ? v : null;
  };
  /** @param {string} sid */
  function registered(sid) {
    if (!UUID_RE.test(String(sid ?? ""))) throw fail("session_invalida", "id de sesión inválido");
    const reg = registry.get(key(sid));
    if (!reg) throw fail("no_es_del_panel", "Esa sesión no corre con el CLI de este panel", 409);
    return reg;
  }
  /**
   * The process of the session, launched (--resume) when it was asleep.
   * @param {string} sid
   * @returns {LiveSession}
   */
  function ensure(sid) {
    const v = alive(sid);
    if (v) return v;
    const reg = registered(sid);
    return launch(reg, { nueva: !reg.iniciada });
  }

  // ---------- API ----------

  /**
   * A new session: picks the id, registers it, launches the CLI and sends the first message.
   * @param {{ cwd?: string, prompt?: unknown, model?: string, modo?: string, effort?: string, reglas?: string[] }} [opts]
   *   reglas: --allowedTools rules from the start (Jarvis: the reads of the CLI never ask)
   */
  function create({ cwd, prompt, model, modo, effort, reglas = [] } = {}) {
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw fail("cwd", "La carpeta no existe");
    if (!String(prompt ?? "").trim()) throw fail("prompt", "Falta el primer mensaje");
    if (model && !MODELS.has(model)) throw fail("model", "Modelo inválido");
    if (modo && !MODES.has(modo)) throw fail("modo", "Modo inválido");
    if (effort && !EFFORTS.has(effort)) throw fail("effort", "Esfuerzo inválido");
    const sid = crypto.randomUUID();
    registry.put({
      session_id: sid,
      cwd,
      model: model || null,
      modo: modo || "default",
      effort: effort || null,
      iniciada: false,
      reglas: Array.isArray(reglas) && reglas.length ? JSON.stringify(reglas.map(String)) : null,
    });
    try {
      launch(/** @type {RegistryRow} */ (registry.get(sid)), { nueva: true });
    } catch (e) {
      registry.del(sid);
      live.delete(sid);
      throw e;
    }
    message(sid, prompt);
    return { ok: /** @type {const} */ (true), session_id: sid };
  }

  /**
   * Passes an existing session (closed in VS Code) to the panel. Nothing is launched until the next message.
   * @param {string} sid
   * @param {{ cwd?: string | null, model?: string | null }} [opts]
   */
  function adopt(sid, { cwd, model } = {}) {
    if (!UUID_RE.test(String(sid ?? ""))) throw fail("session_invalida", "id de sesión inválido");
    if (!cwd || !fs.existsSync(cwd)) throw fail("cwd", "No sé en qué carpeta corre esa sesión");
    const prev = registry.get(key(sid));
    registry.put({
      session_id: key(sid),
      cwd,
      model: prev?.model ?? (model && MODELS.has(model) ? model : null),
      modo: prev?.modo ?? "default",
      iniciada: true,
    });
    return { ok: /** @type {const} */ (true) };
  }

  /**
   * Stops managing the session: closes its process and drops it from the registry (back to VS Code, or finished).
   * @param {string} sid
   */
  function release(sid) {
    const v = alive(sid);
    if (v) v.proc?.kill();
    else live.delete(key(sid));
    registry.del(key(sid));
    return { ok: /** @type {const} */ (true) };
  }

  /**
   * @param {string} sid
   * @param {unknown} text
   */
  function message(sid, text) {
    const t = String(text ?? "");
    if (!t.trim()) throw fail("no_text", "Mensaje vacío");
    if (t.length > 100_000) throw fail("too_long", "Mensaje demasiado largo");
    const v = ensure(sid);
    if (v.reiniciar) {
      // Being relaunched (effort change): the message waits for the new process.
      v.cola.push(t);
      if (v.estado === "esperando" && !v.pendientes.size) v.proc?.stdin.end();
      emit(v, { tipo: "usuario", texto: cut(t, 300) });
      return { ok: /** @type {const} */ (true), en_cola: true };
    }
    write(v, { type: "user", message: { role: "user", content: t } });
    v.enCurso++;
    clearTimeout(v.settle);
    v.settle = undefined;
    if (v.estado !== "permiso") v.estado = "trabajando";
    clearTimeout(v.idle);
    emit(v, { tipo: "usuario", texto: cut(t, 300) });
    return { ok: /** @type {const} */ (true) };
  }

  /**
   * Answers a pending permission. decision: "allow" | "deny". respuestas: for AskUserQuestion ({index|question: label(s)}).
   * mensaje: the reason of a deny. recordar: do not ask again. An answer is bound to a request id: one that is not
   * pending any more (the prompt changed meanwhile) is refused; no id means the first in line.
   * @param {string} sid
   * @param {string | null} requestId
   * @param {{ decision?: unknown, respuestas?: Record<string, unknown>, mensaje?: unknown, recordar?: boolean }} [opts]
   */
  function decide(sid, requestId, { decision, respuestas, mensaje: reason, recordar = false } = {}) {
    const v = alive(sid);
    if (!v) throw fail("dormida", "La sesión no tiene un permiso en espera", 409);
    const p = (requestId ? v.pendientes.get(requestId) : null) ?? (!requestId ? [...v.pendientes.values()][0] : null);
    if (!p) throw fail("no_pendiente", "Permiso inexistente o ya resuelto", 409);
    /** @type {{ behavior: string, updatedInput?: object, updatedPermissions?: PermissionSuggestion[], message?: string }} */
    let response;
    if (decision === "allow") {
      /** @type {object} */
      let input = p.input;
      if (p.herramienta === "AskUserQuestion") {
        const answers = questionAnswers(p.input, respuestas);
        if (Object.keys(answers).length < (p.input?.questions ?? []).length)
          throw fail("respuestas", "Faltan respuestas");
        input = { ...p.input, answers };
      }
      response = { behavior: "allow", updatedInput: input };
      if (recordar && !p.decision) {
        response.updatedPermissions = sessionRules(p.sugerencias);
        const reg = registry.get(v.sid);
        const fresh = allowedRules(p.sugerencias);
        if (reg && fresh.length)
          registry.put({ ...reg, reglas: JSON.stringify([...new Set([...readRules(reg), ...fresh])].slice(-50)) });
      }
    } else if (decision === "deny") {
      response = { behavior: "deny", message: String(reason || "La persona lo rechazó desde el panel.") };
    } else throw fail("decision", "Decisión inválida");
    reply(v, p.request_id, response);
    v.pendientes.delete(p.request_id);
    if (!v.pendientes.size) v.estado = "trabajando";
    emit(v, {
      tipo: "permiso_resuelto",
      request_id: p.request_id,
      herramienta: p.herramienta,
      decision: String(decision),
      recordar: !!response.updatedPermissions,
    });
    return { ok: /** @type {const} */ (true) };
  }

  /**
   * Adapter for the usual buttons (POST /responder): keys ["1"] approve, ["2"]/["esc"] reject; options [label] answer a
   * single-option question. `expect` is the request id the person reviewed: when the prompt in line is another one,
   * nothing is answered and the reason is "changed" (as for VS Code).
   * @param {string} sid
   * @param {{ keys?: unknown[], options?: unknown[], expect?: string | null }} [opts]
   * @returns {{ ok: true } | { ok: false, reason: string, now?: string | null }}
   */
  function answerAsKeys(sid, { keys, options, expect } = {}) {
    const v = alive(sid);
    const p = v && [...v.pendientes.values()][0];
    if (!p) return { ok: false, reason: "no_dialog" };
    if (expect && p.request_id !== expect)
      return {
        ok: false,
        reason: "changed",
        now: classifyRequest({ id: p.request_id, name: p.herramienta, input: p.input }, p.at).summary,
      };
    try {
      if (Array.isArray(options) && options.length) {
        if (p.herramienta !== "AskUserQuestion") return { ok: false, reason: "no_dialog" };
        decide(sid, p.request_id, { decision: "allow", respuestas: { 0: options.length > 1 ? options : options[0] } });
      } else {
        const ks = (Array.isArray(keys) ? keys : []).map((k) => String(k).toLowerCase());
        if (ks.includes("1") || ks.includes("enter")) decide(sid, p.request_id, { decision: "allow" });
        else if (ks.includes("2") || ks.includes("esc")) decide(sid, p.request_id, { decision: "deny" });
        else return { ok: false, reason: "no_keys" };
      }
      return { ok: true };
    } catch (e) {
      const reason = /** @type {{ reason?: unknown }} */ (e)?.reason;
      return { ok: false, reason: typeof reason === "string" ? reason : "error" };
    }
  }

  /** @param {string} sid */
  function interrupt(sid) {
    const v = alive(sid);
    if (!v) return { ok: false, reason: "dormida" };
    control(v, { subtype: "interrupt" });
    emit(v, { tipo: "aviso", texto: "Interrupción pedida" });
    return { ok: true };
  }

  /**
   * Closes the process (the session stays the panel's and resumes with the next message).
   * @param {string} sid
   * @param {{ force?: boolean }} [opts]
   */
  function sleep(sid, { force = false } = {}) {
    const v = alive(sid);
    if (!v) return { ok: true, ya: true };
    if (force || v.estado === "trabajando" || v.pendientes.size) v.proc?.kill();
    else v.proc?.stdin.end();
    return { ok: true };
  }

  /**
   * Changes model, mode and/or effort: it stays in the registry. If the process lives, model and mode apply at once
   * (control_request); the effort, relaunching the process when the turn in progress ends (or now, if it is waiting).
   * @param {string} sid
   * @param {{ model?: string | null, modo?: string | null, effort?: string | null }} [opts]
   * @returns {PanelState | null}
   */
  function configure(sid, { model, modo, effort } = {}) {
    const reg = registered(sid);
    if (effort !== undefined && effort !== null && effort !== "" && !EFFORTS.has(effort))
      throw fail("effort", "Esfuerzo inválido");
    if (model !== undefined && model !== null && model !== "" && !MODELS.has(model))
      throw fail("model", "Modelo inválido");
    if (modo !== undefined && modo !== null && modo !== "" && !MODES.has(modo)) throw fail("modo", "Modo inválido");
    /** @type {RegistryPatch} */
    const patch = { session_id: reg.session_id };
    if (model) patch.model = model;
    if (modo) patch.modo = modo;
    if (effort) patch.effort = effort;
    registry.put({ ...reg, ...patch });
    const v = alive(sid);
    if (v && effort && effort !== v.effort) {
      v.reiniciar = true;
      v.effort = effort;
      emit(v, {
        tipo: "aviso",
        texto: `Esfuerzo ${effort}: se aplica ${v.estado === "esperando" && !v.pendientes.size ? "ya" : "al terminar este turno"}`,
      });
      if (v.estado === "esperando" && !v.pendientes.size) {
        clearTimeout(v.idle);
        v.proc?.stdin.end();
      }
    }
    if (v) {
      if (model) {
        control(v, { subtype: "set_model", model });
        v.model = model;
      }
      if (modo) {
        control(v, { subtype: "set_permission_mode", mode: modo });
        v.modo = modo;
      }
      emit(v, { tipo: "aviso", texto: `Cambiado${model ? ` · modelo ${model}` : ""}${modo ? ` · modo ${modo}` : ""}` });
    }
    return state(sid);
  }

  /**
   * State of a panel session (null when it is not the panel's).
   * @param {string} sid
   * @returns {PanelState | null}
   */
  function state(sid) {
    const reg = registry.get(key(sid));
    if (!reg) return null;
    const v = live.get(key(sid));
    const active = !!v?.proc;
    const lastClose = v?.eventos.findLast((e) => e.tipo === "cerrada");
    return {
      session_id: reg.session_id,
      cwd: reg.cwd,
      model: (active && v?.model) || reg.model || null,
      modo: (active && v?.modo) || reg.modo || "default",
      effort: reg.effort ?? null,
      vivo: active,
      pid: active ? (v?.proc?.pid ?? null) : null,
      estado: active && v ? v.estado : "dormida",
      costo: Number((v?.costo ?? 0).toFixed(4)),
      pendientes: active && v ? [...v.pendientes.values()] : [],
      reglas: readRules(reg),
      ultimo_error: !active && v?.salida ? (lastClose?.stderr ?? null) : !active ? (v?.fallo ?? null) : null,
    };
  }

  const api = {
    create,
    adopt,
    release,
    message,
    decide,
    answerAsKeys,
    interrupt,
    sleep,
    configure,
    state,
    /** @param {string} sid */
    owns: (sid) => !!registry.get(key(sid)),
    owned: () => registry.list().map((r) => r.session_id),
    /**
     * Events of a session after `since` (a seq).
     * @param {string} sid
     * @param {number} [since]
     */
    events: (sid, since = 0) => (live.get(key(sid))?.eventos ?? []).filter((e) => e.seq > since),
    /**
     * Live notices of a session; returns the function that unsubscribes.
     * @param {string} sid
     * @param {(e: PanelEvent) => void} fn
     */
    subscribe: (sid, fn) => {
      const k = key(sid);
      const set = subs.get(k) ?? new Set();
      subs.set(k, set);
      set.add(fn);
      return () => {
        set.delete(fn);
        if (!set.size && subs.get(k) === set) subs.delete(k);
      };
    },
    /** Kills every process the manager started and refuses new launches (the server is stopping). */
    closeAll: () => {
      closing = true;
      for (const v of live.values()) {
        clearTimeout(v.idle);
        v.proc?.kill();
      }
    },
  };
  created.add(api);
  return api;
}
/** @typedef {ReturnType<typeof createManager>} PanelManager */
/** Every manager this process created: what closeAllPanelProcesses closes. @type {Set<{ closeAll: () => void }>} */
const created = new Set();

/**
 * The installed CLI's version (to warn when it is not the tested one); null when it cannot be read.
 * @param {string} [exe]
 * @returns {Promise<string | null>}
 */
export function cliVersion(exe = SCRIBE.claude) {
  return new Promise((resolve) => {
    execFile(exe, ["--version"], { timeout: 15000, windowsHide: true }, (e, out) =>
      resolve(e ? null : (String(out).match(/\d+\.\d+\.\d+/)?.[0] ?? null)),
    );
  });
}

/** @type {PanelManager | null} */
let instance = null;
/** @returns {PanelManager} */
function shared() {
  instance ??= createManager();
  return instance;
}
/** The server's single manager (lazy: it opens nothing until used). */
export const manager = /** @type {PanelManager} */ (
  new Proxy(/** @type {object} */ ({}), { get: (_, k) => Reflect.get(shared(), k) })
);

/**
 * Kills every process every manager of this process started, and refuses new launches (the server is stopping).
 * Safe to call again.
 */
export function closeAllPanelProcesses() {
  for (const m of created) m.closeAll();
}
/**
 * Makes sure no `claude -p` outlives this process: when it exits, whatever the reason, the processes of the managers
 * are killed (a `process.exit` skips the code that follows it, but never the exit event).
 */
export function killPanelProcessesOnExit() {
  process.once("exit", closeAllPanelProcesses);
}
