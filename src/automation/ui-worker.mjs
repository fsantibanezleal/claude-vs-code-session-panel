/**
 * Client of the panel's long-lived UI Automation process (powershell/worker.ps1).
 *
 * One Windows PowerShell (STA) loads UI Automation and the Win32 helpers once (the old design spawned a fresh
 * PowerShell and recompiled C# on every click, about a second each). Requests go one at a time, because focus,
 * clipboard and mouse are shared by every operation; each has a timeout, after which the worker is killed and a new
 * one starts with the next request. The worker starts on first use and stops with the server.
 *
 *   request("approve", { session, titles, owner_label, decision, restore }, { timeoutMs })  ->  { ok, reason, ... }
 *
 * A failure never throws: it resolves to { ok: false, reason: "timeout" | "worker_unavailable" | "worker_exit" ... }.
 * Every pending request and the start handshake belong to one worker process: when an old process exits (for
 * example after a timeout) it only fails its own requests, never those of its replacement.
 * Log: <temp>/claude-session-panel-automation.log (worker lifecycle and timeouts).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { errorMessage } from "../errors.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "powershell", "worker.ps1");
const START_TIMEOUT_MS = 30_000;
export const LOG_FILE = path.join(os.tmpdir(), "claude-session-panel-automation.log");

/**
 * What the worker answers to a request, or what a failure resolves to: { ok, reason, ... } plus the fields of the
 * operation (see worker.ps1).
 * @typedef {{ ok: boolean, id?: number, reason?: string, detail?: string, op?: string, [field: string]: unknown }} WorkerReply
 */

/** @type {{ proc: import("node:child_process").ChildProcessWithoutNullStreams, ready: Promise<unknown> } | null} */
let child = null; // { proc, ready }
let nextId = 1;
/** @type {Map<number, { proc: import("node:child_process").ChildProcess, resolve: (reply: WorkerReply) => void, reject: (e: Error) => void, timer: NodeJS.Timeout }>} id -> { proc, resolve, reject, timer } */
const pending = new Map();
/** @type {Promise<unknown>} */
let queue = Promise.resolve();

/** @param {string} line */
export function log(line) {
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* logging is best effort */
  }
}

// Non-ASCII as \uXXXX: the pipe is pure ASCII whatever the console code page of the worker is.
export const asciiJson = (/** @type {unknown} */ o) =>
  JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

function start() {
  const proc = spawn(
    "powershell.exe",
    ["-STA", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  /** @type {(value: unknown) => void} */
  let resolveReady;
  /** @type {(reason: Error) => void} */
  let rejectReady;
  const ready = new Promise((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  ready.catch(() => {});
  const readyTimer = setTimeout(() => rejectReady(new Error("worker_start_timeout")), START_TIMEOUT_MS);
  const me = { proc, ready };
  child = me;

  let buffer = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (d) => {
    buffer += d;
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line.startsWith("@panel ")) continue;
      let msg;
      try {
        msg = JSON.parse(line.slice(7));
      } catch {
        continue;
      }
      if (msg.id === 0) {
        clearTimeout(readyTimer);
        if (msg.ok) resolveReady(msg);
        else rejectReady(new Error(msg.reason ?? "worker_not_ready"));
        continue;
      }
      const p = pending.get(msg.id);
      if (!p || p.proc !== proc) continue;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      p.resolve(msg);
    }
  });
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (d) => log(`worker stderr: ${String(d).trim().slice(0, 500)}`));
  proc.on("error", (e) => log(`worker error: ${e.message}`));
  proc.on("exit", (code, signal) => {
    clearTimeout(readyTimer);
    rejectReady(new Error("worker_exit"));
    if (child === me) child = null;
    log(`worker exit pid=${proc.pid} code=${code} signal=${signal}`);
    for (const [id, p] of pending) {
      if (p.proc !== proc) continue;
      pending.delete(id);
      clearTimeout(p.timer);
      p.reject(new Error("worker_exit"));
    }
  });
  log(`worker started pid=${proc.pid}`);
  return me;
}

/** Stops the worker (it exits when its stdin closes; it is killed as well in case it is stuck in a UI call). */
export function stopWorker() {
  const c = child;
  child = null;
  if (!c) return;
  try {
    c.proc.stdin.end();
  } catch {
    /* already closed */
  }
  try {
    c.proc.kill();
  } catch {
    /* already gone */
  }
}

/**
 * @param {string} op
 * @param {Record<string, unknown>} args
 * @param {number} timeoutMs
 * @returns {Promise<WorkerReply>}
 */
async function send(op, args, timeoutMs) {
  const w = child ?? start();
  try {
    await w.ready;
  } catch (e) {
    if (child === w) stopWorker();
    return { ok: false, reason: "worker_unavailable", detail: errorMessage(e) };
  }
  if (child !== w) return { ok: false, reason: "worker_exit" };
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      log(`timeout op=${op} after ${timeoutMs} ms: worker pid=${w.proc.pid} restarted`);
      if (child === w) stopWorker();
      resolve({ ok: false, reason: "timeout", op });
    }, timeoutMs);
    pending.set(id, {
      proc: w.proc,
      resolve,
      timer,
      reject: (e) =>
        resolve({
          ok: false,
          reason: e.message === "worker_exit" ? "worker_exit" : "worker_error",
          detail: String(e.message),
        }),
    });
    try {
      w.proc.stdin.write(`${asciiJson({ id, op, args })}\n`);
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      resolve({ ok: false, reason: "worker_error", detail: errorMessage(e) });
    }
  });
}

/**
 * Runs one operation in the worker, after every request queued before it. Never throws.
 * @param {string} op
 * @param {Record<string, unknown>} [args]
 * @param {{ timeoutMs?: number }} [opts]
 * @returns {Promise<WorkerReply>}
 */
export function request(op, args = {}, { timeoutMs = 25_000 } = {}) {
  return runExclusive(() =>
    send(op, args, timeoutMs).catch((e) => ({ ok: false, reason: "worker_error", detail: errorMessage(e) })),
  );
}

/**
 * Runs any UI action in the same single queue as the worker requests: it starts after every earlier request or action
 * ended, and the next one waits for it. For actions that fight over focus without going through the worker (the VS Code
 * rescue runs its own script), so they never race an approval or a send. A rejection is returned to the caller only.
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export function runExclusive(run) {
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

/** True while a worker process is alive (diagnostics). */
export const workerAlive = () => !!child;

process.on("exit", stopWorker);
