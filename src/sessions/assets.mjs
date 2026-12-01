/**
 * Files a session generated: asset types, secret filter, merge of tail and full scans, sibling
 * deliverables, and resolveServable (what the panel may serve). Reads file metadata only.
 */
import fs from "node:fs";
import path from "node:path";
import { normPath } from "./text.mjs";
import { rootOf, shortPath } from "./workspace.mjs";

/**
 * Tipos que el panel sabe mostrar (o al menos abrir en VS Code): extension -> tipo.
 * @type {Record<string, string>}
 */
export const ASSET_TYPES = {
  md: "markdown",
  markdown: "markdown",
  html: "html",
  htm: "html",
  svg: "imagen",
  png: "imagen",
  jpg: "imagen",
  jpeg: "imagen",
  gif: "imagen",
  webp: "imagen",
  pdf: "pdf",
  pptx: "office",
  xlsx: "office",
  docx: "office",
  csv: "datos",
  json: "datos",
  yml: "datos",
  yaml: "datos",
  txt: "texto",
};
// Nunca se ofrecen ni se sirven archivos con pinta de secreto, aunque esten en la lista.
// Names that usually hold secrets (never previewed): .env*, anything with secret, token, credential, password, api key
// or a key/certificate extension, app settings with connection strings, package-manager and network credentials, SSH
// private keys, kube configs, password databases, and anything inside a folder named secret(s).
export const SECRET_RE = new RegExp(
  [
    String.raw`(^|[\\/])\.env[^\\/]*$`,
    String.raw`(^|[\\/])[^\\/]*(secret|token|credential|password|passwd|api[-_]?key|\.pem|\.key|\.pfx|\.p12|\.jks|\.keystore|\.kdbx)[^\\/]*$`,
    String.raw`(^|[\\/])(appsettings[^\\/]*|local\.settings\.json|[^\\/]*settings\.local[^\\/]*)$`,
    String.raw`(^|[\\/])(\.npmrc|\.pypirc|\.netrc|\.git-credentials|kubeconfig[^\\/]*|id_(rsa|dsa|ecdsa|ed25519)[^\\/]*)$`,
    String.raw`(^|[\\/])secrets?[\\/]`,
  ].join("|"),
  "i",
);

/** @typedef {import("./transcript.mjs").WrittenFile} WrittenFile */

/**
 * A file a session generated, as listed in the session payload.
 * @typedef {object} Asset
 * @property {string} path
 * @property {string} name
 * @property {string} ext lower case, without the dot
 * @property {string} type a value of ASSET_TYPES
 * @property {string} op creado | editado | mencionado | en carpeta
 * @property {string | null} at ISO time
 * @property {boolean} exists
 * @property {number | null} size bytes
 * @property {string | null} mtime ISO time
 * @property {string} rel path relative to its workspace root
 * @property {boolean} servable whether the panel may preview it
 * @property {string} vscode_url
 */

/**
 * La cola trae hora y menciones; el escaneo completo, lo que quedo atras. Gana la cola.
 * @param {WrittenFile[]} tail
 * @param {WrittenFile[]} full
 * @returns {WrittenFile[]}
 */
export function mergeWrites(tail, full) {
  const m = new Map(full.map((w) => /** @type {[string, WrittenFile]} */ ([normPath(w.path), w])));
  for (const w of tail) m.set(normPath(w.path), w);
  return [...m.values()];
}

/**
 * The assets of a session's written files that exist or are worth listing, plus their sibling deliverables.
 * @param {WrittenFile[]} written
 * @returns {Asset[]}
 */
export function assetsOf(written) {
  /** @type {Asset[]} */
  const out = [];
  for (const w of written) {
    const ext = (w.path.split(".").pop() ?? "").toLowerCase();
    const type = ASSET_TYPES[ext];
    if (!type || SECRET_RE.test(w.path)) continue;
    /** @type {fs.Stats | null} */
    let st = null;
    try {
      st = fs.statSync(w.path);
    } catch {
      /* borrado o movido */
    }
    if (w.mention && !st?.isFile()) continue; // una mencion solo cuenta si el archivo existe
    out.push({
      path: w.path,
      name: path.basename(w.path),
      ext,
      type,
      op: w.op,
      at: w.at ?? st?.mtime.toISOString() ?? null,
      exists: !!st,
      size: st?.size ?? null,
      mtime: st?.mtime.toISOString() ?? null,
      rel: shortPath(normPath(w.path)),
      // Solo lo que vive bajo una raiz de trabajo se previsualiza en el panel; lo demas, solo en VS Code.
      servable: !!st && !!rootOf(w.path),
      vscode_url: `vscode://file/${path.resolve(w.path).replace(/\\/g, "/")}`,
    });
  }
  addSiblings(out);
  return out.sort((a, b) => Date.parse(b.at ?? "0") - Date.parse(a.at ?? "0"));
}

/**
 * Entregables vecinos: si la sesion creo/edito un documento dentro de una carpeta de entregables
 * (p. ej. explicaciones/<fecha>_<tema>/), se agregan los .html/.pdf/.pptx de esa carpeta y de su
 * diagramas/ que cambiaron cerca de esa fecha (los HTML de archify salen de scripts, no de Write).
 * No se recorren raices de repos ni las raices de trabajo.
 */
/**
 * A folder that holds one deliverable (and its resources), as opposed to a folder that holds a whole repository or
 * many: under a workspace root, but neither the workspace root itself nor a repository root.
 * @param {string} dir absolute path
 */
function isDeliverableDir(dir) {
  const root = rootOf(dir);
  return !!root && path.resolve(root).toLowerCase() !== dir.toLowerCase() && !fs.existsSync(path.join(dir, ".git"));
}

/** @param {Asset[]} out */
function addSiblings(out) {
  const seen = new Set(out.map((a) => normPath(a.path)));
  /** @type {Map<string, string | null>} */
  const dirs = new Map();
  for (const a of out) {
    if (!a.exists || !a.servable || a.op === "mencionado") continue;
    const dir = path.dirname(path.resolve(a.path));
    if (!isDeliverableDir(dir)) continue;
    if (!dirs.has(dir)) dirs.set(dir, a.at);
  }
  for (const [dir, at] of dirs) {
    const ref = Date.parse(at ?? "0") || Date.now();
    for (const sub of ["", "diagramas", "exports"]) {
      /** @type {string[]} */
      let names = [];
      try {
        names = fs.readdirSync(path.join(dir, sub));
      } catch {
        continue;
      }
      for (const n of names.slice(0, 200)) {
        const ext = (n.split(".").pop() ?? "").toLowerCase();
        if (!["html", "htm", "pdf", "pptx"].includes(ext)) continue;
        const p = path.join(dir, sub, n);
        if (seen.has(normPath(p)) || SECRET_RE.test(p)) continue;
        /** @type {fs.Stats} */
        let st;
        try {
          st = fs.statSync(p);
        } catch {
          continue;
        }
        if (!st.isFile() || Math.abs(st.mtimeMs - ref) > 3 * 864e5) continue;
        seen.add(normPath(p));
        out.push({
          path: p,
          name: n,
          ext,
          type: ASSET_TYPES[ext],
          op: "en carpeta",
          at: st.mtime.toISOString(),
          exists: true,
          size: st.size,
          mtime: st.mtime.toISOString(),
          rel: shortPath(normPath(p)),
          servable: true,
          vscode_url: `vscode://file/${p.replace(/\\/g, "/")}`,
        });
      }
    }
  }
}

/**
 * May the panel serve this file? Only when a session generated or edited it, or it is a resource of a generated
 * HTML page: inside the page's folder or below it, when that folder holds a deliverable (isDeliverableDir). A page
 * written straight into a repository or workspace root opens nothing else: its folder's subtree is the whole
 * repository (every .json, .yml, .md, .txt and .csv in it; review finding D1.5, 2026-11-30). Always under a
 * workspace root, with a known extension, and not looking like a secret. Returns the real path or null.
 * @param {string} requested
 * @param {{ assets?: { path: string, type: string }[] }[]} sessions
 * @returns {string | null}
 */
export function resolveServable(requested, sessions) {
  let real;
  try {
    real = fs.realpathSync(path.resolve(requested));
  } catch {
    return null;
  }
  const low = real.toLowerCase();
  if (!rootOf(real) || SECRET_RE.test(real)) return null;
  const ext = path.extname(real).slice(1).toLowerCase();
  if (!SERVABLE_EXT.has(ext)) return null;
  for (const s of sessions) {
    for (const a of s.assets ?? []) {
      let ar;
      try {
        ar = fs.realpathSync(a.path);
      } catch {
        continue;
      }
      if (ar.toLowerCase() === low) return real;
      const pageDir = path.dirname(ar);
      if (a.type === "html" && low.startsWith(pageDir.toLowerCase() + path.sep) && isDeliverableDir(pageDir))
        return real;
    }
  }
  return null;
}
const SERVABLE_EXT = new Set([...Object.keys(ASSET_TYPES), "css", "js", "mjs", "woff", "woff2", "ttf", "ico"]);
