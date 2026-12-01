/**
 * Opens Claude Code links (vscode://anthropic.claude-code/open?...) from the server.
 *
 *   ...open?session=<id>[&prompt=...]   an existing session: revealSession (actions.mjs) selects its tab in the window
 *                                       that holds it, or focuses its owner window before sending the link once.
 *                                       Never handed to "whatever window was active": that window answers with a new,
 *                                       empty chat when it does not hold the session.
 *   ...open?prompt=...                  a NEW chat with a prompt: Code.exe --open-url (the active window, which is the
 *                                       intent for a new chat); with send, the worker presses Enter once the new chat
 *                                       window shows up (submitNewChat).
 * A separate VS Code instance (config.vscode.userDataDir) gets --user-data-dir. When no VS Code window is running
 * (no extension lock in <CLAUDE_HOME>/ide), the configured workspace is opened first and the link waits for its lock.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CLAUDE_HOME, VSCODE } from "../config.mjs";
import { errorMessage } from "../errors.mjs";
import { revealSession, submitNewChat } from "./actions.mjs";

const IDE_DIR = path.join(CLAUDE_HOME, "ide");
// argv only (no shell), so a quote is harmless; encodeURIComponent leaves ' unescaped.
const ALLOWED = /^vscode:\/\/anthropic\.claude-code\/open(\?[^\s"<>]*)?$/;
const WORKSPACE = VSCODE.workspace;
const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * A lock file the Claude Code extension writes while its VS Code window runs (<CLAUDE_HOME>/ide/<port>.lock).
 * @typedef {{ pid?: number, ideName?: string }} ExtensionLock
 */

/**
 * The outcome of opening a link: ok or a reason, whether VS Code had to be started, and the reveal reply fields.
 * @typedef {{ ok: boolean, reason?: string, code?: string, started?: boolean, via?: string, sent?: boolean,
 *   send_reason?: string, [field: string]: unknown }} OpenResult
 */

/**
 * Live VS Code windows with the Claude Code extension, from the extension's lock files.
 * @returns {(ExtensionLock | null)[]}
 */
function extensionWindows() {
  /** @type {string[]} */
  let files = [];
  try {
    files = fs.readdirSync(IDE_DIR).filter((f) => f.endsWith(".lock"));
  } catch {
    /* no locks */
  }
  return files
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(IDE_DIR, f), "utf8"));
      } catch {
        return null;
      }
    })
    .filter((l) => l?.pid && alive(l.pid) && (!l.ideName || /code/i.test(l.ideName)));
}

/** @param {string[]} args */
function launch(args) {
  // Started from a VS Code terminal the panel inherits VSCODE_*/ELECTRON_*: with them Code.exe starts as an internal
  // process (or rejects --user-data-dir) instead of the application. They are all removed.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(VSCODE_|ELECTRON_|CHROME_CRASHPAD)/i.test(k)),
  );
  const pre = VSCODE.userDataDir ? ["--user-data-dir", VSCODE.userDataDir] : [];
  spawn(VSCODE.exe, [...pre, ...args], { env, detached: true, stdio: "ignore", windowsHide: false }).unref();
}

/** @returns {Promise<{ started?: boolean, error?: string }>} */
async function ensureVsCode() {
  if (extensionWindows().length) return { started: false };
  launch(WORKSPACE && fs.existsSync(WORKSPACE) ? ["--new-window", WORKSPACE] : ["--new-window"]);
  const until = Date.now() + 45_000;
  while (extensionWindows().length === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 1000));
  if (extensionWindows().length === 0) return { error: `${VSCODE.label} no terminó de abrir (45 s)` };
  await new Promise((r) => setTimeout(r, 2500)); // the extension writes its lock before it accepts links
  return { started: true };
}

/** @type {Promise<unknown>} one at a time: two opens with send would fight over the focus */
let queue = Promise.resolve();
/**
 * Opens a Claude Code link in VS Code (only vscode://anthropic.claude-code/open links are allowed).
 * @param {unknown} url
 * @param {{ send?: boolean }} [opts]
 * @returns {Promise<OpenResult>}
 */
export function openInVsCode(url, { send = false } = {}) {
  const run = () => openNow(url, send);
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

/**
 * @param {unknown} url
 * @param {boolean} send
 * @returns {Promise<OpenResult>}
 */
async function openNow(url, send) {
  if (typeof url !== "string" || !ALLOWED.test(url)) return { ok: false, reason: "url_no_permitida" };
  if (!fs.existsSync(VSCODE.exe)) return { ok: false, reason: "code_no_encontrado", code: VSCODE.exe };
  const q = new URLSearchParams(url.split("?")[1] ?? "");
  const session = q.get("session");
  try {
    const vs = await ensureVsCode();
    if (vs.error) return { ok: false, reason: vs.error };
    if (session) {
      const r = await revealSession(session, { prompt: q.get("prompt") ?? "" });
      // Without UI Automation (keyboard off) the link is the only way left; VS Code picks the window.
      if (r.reason === "keyboard_disabled") {
        launch(["--open-url", url]);
        return { ok: true, started: vs.started, via: "link_unrouted" };
      }
      return { ...r, started: vs.started };
    }
    launch(["--open-url", url]);
    if (send && q.has("prompt")) {
      const r = await submitNewChat();
      return { ok: true, started: vs.started, sent: !!r.ok, send_reason: r.reason };
    }
    return { ok: true, started: vs.started, sent: false };
  } catch (e) {
    return { ok: false, reason: errorMessage(e) };
  }
}
