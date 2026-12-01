/**
 * Live registry of Claude Code (~/.claude/sessions/<pid>.json): pid, cwd, status, liveness.
 * Read only. Never opens the *.key files (messaging tokens).
 */
import fs from "node:fs";
import path from "node:path";
import { CLAUDE_HOME } from "../config.mjs";
import { errorField } from "../errors.mjs";

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errorField(e, "code") === "EPERM";
  }
}

/** Registro vivo de Claude Code. Solo lee <pid>.json, nunca los *.key. */
export function readLiveRegistry() {
  const dir = path.join(CLAUDE_HOME, "sessions");
  const out = new Map();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return out;
  }
  for (const f of files) {
    try {
      const o = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (!o.sessionId) continue;
      const alive = pidAlive(o.pid);
      const prev = out.get(o.sessionId);
      if (prev?.alive && !alive) continue;
      out.set(o.sessionId, {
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
