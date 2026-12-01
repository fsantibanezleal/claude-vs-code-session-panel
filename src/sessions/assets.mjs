/**
 * Files a session generated: asset types, secret filter, merge of tail and full scans, sibling
 * deliverables, and resolveServable (what the panel may serve). Reads file metadata only.
 */
import fs from "node:fs";
import path from "node:path";
import { normPath } from "./text.mjs";
import { rootOf, shortPath } from "./workspace.mjs";

/** Tipos que el panel sabe mostrar (o al menos abrir en VS Code). */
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

/** La cola trae hora y menciones; el escaneo completo, lo que quedo atras. Gana la cola. */
export function mergeWrites(tail, full) {
  const m = new Map(full.map((w) => [normPath(w.path), w]));
  for (const w of tail) m.set(normPath(w.path), w);
  return [...m.values()];
}

export function assetsOf(written) {
  const out = [];
  for (const w of written) {
    const ext = w.path.split(".").pop().toLowerCase();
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
  return out.sort((a, b) => Date.parse(b.at ?? 0) - Date.parse(a.at ?? 0));
}

/**
 * Entregables vecinos: si la sesion creo/edito un documento dentro de una carpeta de entregables
 * (p. ej. explicaciones/<fecha>_<tema>/), se agregan los .html/.pdf/.pptx de esa carpeta y de su
 * diagramas/ que cambiaron cerca de esa fecha (los HTML de archify salen de scripts, no de Write).
 * No se recorren raices de repos ni las raices de trabajo.
 */
function addSiblings(out) {
  const seen = new Set(out.map((a) => normPath(a.path)));
  const dirs = new Map();
  for (const a of out) {
    if (!a.exists || !a.servable || a.op === "mencionado") continue;
    const dir = path.dirname(path.resolve(a.path));
    const root = rootOf(dir);
    if (!root || path.resolve(root).toLowerCase() === dir.toLowerCase() || fs.existsSync(path.join(dir, ".git")))
      continue;
    if (!dirs.has(dir)) dirs.set(dir, a.at);
  }
  for (const [dir, at] of dirs) {
    const ref = Date.parse(at ?? 0) || Date.now();
    for (const sub of ["", "diagramas", "exports"]) {
      let names = [];
      try {
        names = fs.readdirSync(path.join(dir, sub));
      } catch {
        continue;
      }
      for (const n of names.slice(0, 200)) {
        const ext = n.split(".").pop().toLowerCase();
        if (!["html", "htm", "pdf", "pptx"].includes(ext)) continue;
        const p = path.join(dir, sub, n);
        if (seen.has(normPath(p)) || SECRET_RE.test(p)) continue;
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
 * ¿Se puede servir este archivo? Solo si alguna sesion lo genero o edito (o, para los recursos de un
 * HTML generado, si esta en su carpeta o debajo), vive bajo una raiz de trabajo, tiene una extension
 * conocida y no parece secreto. Devuelve la ruta real o null.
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
        ar = fs.realpathSync(a.path).toLowerCase();
      } catch {
        continue;
      }
      if (ar === low) return real;
      if (a.type === "html" && low.startsWith(path.dirname(ar) + path.sep)) return real;
    }
  }
  return null;
}
const SERVABLE_EXT = new Set([...Object.keys(ASSET_TYPES), "css", "js", "mjs", "woff", "woff2", "ttf", "ico"]);
