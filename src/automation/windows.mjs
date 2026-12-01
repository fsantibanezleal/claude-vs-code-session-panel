/**
 * Which VS Code window owns a Claude Code session, from VS Code's own window state (no UI access, no side effects).
 *
 * Why it matters: every VS Code window belongs to ONE Code.exe process, and a vscode://anthropic.claude-code/open
 * link is handed to the LAST ACTIVE window. A window that does not hold the session answers the link with a new,
 * empty chat bound to that id. So the automation only sends a link after bringing the owner window to the front, and
 * never when the owner is unknown.
 *
 * Sources:
 *   <VS Code user data>/User/globalStorage/storage.json  windowsState.openedWindows[] and lastActiveWindow, each with
 *       workspaceIdentifier.configURIPath (a .code-workspace file) or folder (a folder URI)
 *   the .code-workspace file (JSON with comments)          folders[].path (relative to the file) or folders[].uri
 * Window title (VS Code default window.title): "<active editor> - <root name> - Visual Studio Code", where the root
 * name is "<workspace file name> (Workspace)" or the folder name.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Parses JSON with // and /* comments and trailing commas (the .code-workspace format). Throws on invalid JSON.
 * @param {string | null | undefined} text
 * @returns {unknown}
 */
export function parseJsonc(text) {
  const s = String(text ?? "").replace(/^\uFEFF/, "");
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
      out += s.slice(i, j + 1);
      i = j;
    } else if (c === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && s[i + 1] === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/**
 * file:///c%3A/x/y -> C:\x\y (null for anything that is not a local file URI).
 * @param {unknown} uri
 * @returns {string | null}
 */
export function fileUriToPath(uri) {
  if (typeof uri !== "string" || !/^file:\/\//i.test(uri)) return null;
  let p;
  try {
    p = decodeURIComponent(uri.replace(/^file:\/\//i, ""));
  } catch {
    return null;
  }
  if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
  if (/^\/\/?$/.test(p) || !p) return null;
  return path.resolve(p);
}

/** @param {string} p */
const norm = (p) => path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * storage.json default location for the normal VS Code profile, or for a separate --user-data-dir instance.
 * @param {string | null | undefined} [userDataDir]
 * @returns {string}
 */
export function storageFileFor(userDataDir = null) {
  const base = userDataDir ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Code");
  return path.join(base, "User", "globalStorage", "storage.json");
}

/**
 * One open VS Code window.
 * @typedef {object} OpenWindow
 * @property {"workspace" | "folder"} kind
 * @property {string} label the root name in the window title
 * @property {string} [file] the .code-workspace file, for kind workspace
 * @property {string[]} folders absolute paths
 */

/**
 * The parts of VS Code's storage.json this module reads.
 * @typedef {object} StorageState
 * @property {{ openedWindows?: StorageWindow[], lastActiveWindow?: StorageWindow }} [windowsState]
 */

/**
 * @typedef {object} StorageWindow
 * @property {{ configURIPath?: string }} [workspaceIdentifier]
 * @property {string} [folder]
 * @property {string} [folderUri]
 */

/**
 * Open windows from a parsed storage.json: [{ kind: "workspace" | "folder", label, file?, folders: [absolute paths] }].
 * `readText` reads a .code-workspace file (injectable for tests). Unreadable workspace files give a window with no folders.
 * @param {StorageState | null | undefined} state
 * @param {(file: string) => string} [readText]
 * @returns {OpenWindow[]}
 */
export function windowsFromState(state, readText = (f) => fs.readFileSync(f, "utf8")) {
  const ws = state?.windowsState ?? {};
  const entries = [...(Array.isArray(ws.openedWindows) ? ws.openedWindows : []), ws.lastActiveWindow].filter(
    (w) => !!w,
  );
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {OpenWindow[]} */
  const out = [];
  for (const w of entries) {
    const wsFile = fileUriToPath(w.workspaceIdentifier?.configURIPath);
    const folder = fileUriToPath(w.folder ?? w.folderUri);
    const key = wsFile ?? folder;
    if (!key || seen.has(norm(key))) continue;
    seen.add(norm(key));
    if (wsFile) {
      /** @type {string[]} */
      let folders = [];
      try {
        const j = /** @type {{ folders?: { path?: string, uri?: string }[] }} */ (parseJsonc(readText(wsFile)));
        folders = (Array.isArray(j.folders) ? j.folders : [])
          .map((f) =>
            typeof f?.path === "string" ? path.resolve(path.dirname(wsFile), f.path) : fileUriToPath(f?.uri),
          )
          .filter((f) => f !== null);
      } catch {
        /* unreadable workspace file: label only */
      }
      out.push({
        kind: "workspace",
        file: wsFile,
        label: `${path.basename(wsFile).replace(/\.code-workspace$/i, "")} (Workspace)`,
        folders,
      });
    } else {
      out.push({ kind: "folder", label: path.basename(key), folders: [key] });
    }
  }
  return out;
}

/**
 * Open windows read from disk; [] when storage.json is missing or unreadable.
 * @param {string} [storageFile]
 * @returns {OpenWindow[]}
 */
export function readOpenWindows(storageFile = storageFileFor()) {
  try {
    return windowsFromState(JSON.parse(fs.readFileSync(storageFile, "utf8")));
  } catch {
    return [];
  }
}

/**
 * The window whose folders contain `cwd` (deepest folder wins). Null when no window contains it or when two windows
 * contain it equally deep: the caller must not guess, because a wrong guess creates an empty chat.
 * @template {{ folders?: string[] }} W
 * @param {string | null | undefined} cwd
 * @param {W[] | null | undefined} windows
 * @returns {W | null}
 */
export function ownerWindowFor(cwd, windows) {
  if (!cwd) return null;
  const c = norm(cwd);
  /** @type {W[]} */
  let best = [];
  let bestLen = -1;
  for (const w of windows ?? []) {
    for (const f of w.folders ?? []) {
      const n = norm(f);
      if (c !== n && !c.startsWith(`${n}/`)) continue;
      if (n.length > bestLen) {
        best = [w];
        bestLen = n.length;
      } else if (n.length === bestLen && !best.includes(w)) best.push(w);
    }
  }
  return best.length === 1 ? (best[0] ?? null) : null;
}

/**
 * Title without the app name and an optional "[Administrator]"-style suffix.
 * @param {string | null | undefined} title
 * @returns {string}
 */
export function titleCore(title) {
  return String(title ?? "")
    .replace(/\s+\[[^\]]*\]\s*$/, "")
    .replace(/ - Visual Studio Code( - Insiders)?\s*$/, "");
}

/**
 * True when a window title belongs to the window whose root name is `label` (also with a profile name after it).
 * @param {string | null | undefined} title
 * @param {string | null | undefined} label
 * @returns {boolean}
 */
export function titleMatchesLabel(title, label) {
  if (!label) return false;
  const s = titleCore(title);
  return s === label || s.endsWith(` - ${label}`) || s.includes(` - ${label} - `);
}

/**
 * Owner window label for a session working directory, read fresh from VS Code's state (null when unknown).
 * @param {string | null | undefined} cwd
 * @param {string} [storageFile]
 * @returns {string | null}
 */
export function ownerLabelFor(cwd, storageFile = storageFileFor()) {
  return ownerWindowFor(cwd, readOpenWindows(storageFile))?.label ?? null;
}
