/**
 * Unread marks of the VS Code extension, read from VS Code's globalState (state.vscdb).
 * Read only, cached by file mtime.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Sesiones "no leidas" segun la extension de VS Code: la marca pone una sesion cuando
 * termina (busy -> idle) con su pestaña fuera de la vista, y la quita al mirarla. Vive en
 * el globalState de VS Code (state.vscdb, clave Anthropic.claude-code -> sessionUnread:<carpeta>).
 * VS Code escribe ese archivo con unos segundos de retraso. Solo lectura y en cache por mtime.
 */
const VSCODE_STATE_DBS = ["Code", "Code - Insiders"].map((p) =>
  path.join(
    process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"),
    p,
    "User",
    "globalStorage",
    "state.vscdb",
  ),
);
/**
 * @typedef {object} UnreadState
 * @property {string} key the files and mtimes the state was read from
 * @property {Set<string>} ids sessions the extension marks as unread
 * @property {boolean} available whether any VS Code state held the marks
 */

/** @type {UnreadState} */
let unreadCache = { key: "", ids: new Set(), available: false };

/** @returns {UnreadState} */
export function readVscodeUnread() {
  // One stat per file: it can go between an existence check and the stat.
  /** @type {string[]} */
  const files = [];
  /** @type {string[]} */
  const stamps = [];
  for (const f of VSCODE_STATE_DBS) {
    try {
      stamps.push(`${f}:${fs.statSync(f).mtimeMs}`);
      files.push(f);
    } catch {}
  }
  const key = stamps.join("|");
  if (key && key === unreadCache.key) return unreadCache;
  /** @type {Set<string>} */
  const ids = new Set();
  let available = false;
  for (const f of files) {
    let db;
    try {
      db = new DatabaseSync(f, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 500;");
      const row = db.prepare("SELECT value FROM ItemTable WHERE lower(key) = 'anthropic.claude-code'").get();
      if (!row) continue;
      const state = JSON.parse(String(row.value));
      for (const [k, v] of Object.entries(state)) {
        if (!k.startsWith("sessionUnread:") || !Array.isArray(v)) continue;
        available = true;
        for (const id of v) if (typeof id === "string") ids.add(id);
      }
    } catch {
      /* VS Code escribiendo: se usa lo ultimo leido */
      return unreadCache;
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }
  unreadCache = { key, ids, available };
  return unreadCache;
}
