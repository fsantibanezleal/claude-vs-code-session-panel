/**
 * Live registry of Claude Code (~/.claude/sessions/<pid>.json): pid, cwd, status, liveness.
 * Read only. Never opens the *.key files (messaging tokens).
 */
import fs from "node:fs";
import path from "node:path";
import { CLAUDE_HOME } from "../config.mjs";
import { errorField } from "../errors.mjs";
import { procStartCheck } from "./proc-start.mjs";
import { UUID_RE } from "./text.mjs";

/** @param {number | undefined} pid */
function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errorField(e, "code") === "EPERM";
  }
}

/**
 * One live Claude Code session (a ~/.claude/sessions/<pid>.json file).
 * @typedef {object} LiveEntry
 * @property {number | undefined} pid
 * @property {boolean} alive whether the process still exists
 * @property {string | undefined} cwd
 * @property {string | null} status busy | idle | waiting...
 * @property {string | null} waiting_for what the session waits for (permission, input), when it says
 * @property {string | null} status_at ISO time of the last status change
 * @property {string | null} started_at ISO time
 * @property {string | null} entrypoint
 * @property {string | null} name
 * @property {string | null} version
 */

/**
 * Registro vivo de Claude Code. Solo lee <pid>.json, nunca los *.key.
 * @returns {Map<string, LiveEntry>} by session id
 */
export function readLiveRegistry() {
  const dir = path.join(CLAUDE_HOME, "sessions");
  /** @type {Map<string, LiveEntry>} */
  const out = new Map();
  /** @type {string[]} */
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return out;
  }
  for (const f of files) {
    try {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      const o = JSON.parse(text);
      // procStart is a FILETIME beyond 2^53: read it as a string from the raw text, never through JSON.parse.
      const procStart = /"procStart":\s*(\d+)/.exec(text)?.[1];
      if (typeof o.sessionId !== "string" || !UUID_RE.test(o.sessionId)) continue;
      const sid = o.sessionId.toLowerCase();
      const alive = pidAlive(o.pid) && procStartCheck.verdict(o.pid, procStart);
      const prev = out.get(sid);
      if (prev?.alive && !alive) continue;
      out.set(sid, {
        pid: o.pid,
        alive,
        cwd: o.cwd,
        status: o.status ?? null,
        waiting_for: typeof o.waitingFor === "string" && o.waitingFor ? o.waitingFor : null,
        status_at: o.statusUpdatedAt ? new Date(o.statusUpdatedAt).toISOString() : null,
        started_at: o.startedAt ? new Date(o.startedAt).toISOString() : null,
        entrypoint: o.entrypoint ?? null,
        name: o.name ?? null,
        version: o.version ?? null,
      });
    } catch {
      /* archivo a medio escribir */
    }
  }
  return out;
}

/**
 * A live process that has a session open.
 * @typedef {object} SessionProcess
 * @property {number} pid
 * @property {string | null} entrypoint claude-vscode, sdk-cli, cli...
 */

/**
 * Live processes that have a session open: more than one is possible (VS Code and the panel at once split its
 * transcript). Same liveness as readLiveRegistry: the PID exists and its creation time matches `procStart`.
 * @param {string} sessionId
 * @returns {SessionProcess[]}
 */
export function processesOfSession(sessionId) {
  const dir = path.join(CLAUDE_HOME, "sessions");
  const wanted = String(sessionId).toLowerCase();
  /** @type {SessionProcess[]} */
  const out = [];
  /** @type {string[]} */
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return out;
  }
  for (const f of files) {
    try {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      const o = JSON.parse(text);
      if (typeof o.sessionId !== "string" || o.sessionId.toLowerCase() !== wanted) continue;
      const procStart = /"procStart":\s*(\d+)/.exec(text)?.[1];
      if (pidAlive(o.pid) && procStartCheck.verdict(o.pid, procStart))
        out.push({ pid: o.pid, entrypoint: o.entrypoint ?? null });
    } catch {
      /* half-written file */
    }
  }
  return out;
}
