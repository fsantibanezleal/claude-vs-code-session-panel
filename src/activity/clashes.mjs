/**
 * Choques entre sesiones abiertas, detectados solos (reemplaza a la reserva manual como primera defensa).
 *
 *   archivo  dos o mas sesiones no cerradas editaron el mismo archivo en las ultimas `horas` (core.markConflicts ya
 *            lo marca en cada sesion; aqui se agrupa).
 *   repo     dos o mas sesiones VIVAS editaron archivos del mismo repo en las ultimas `horas`. Comparten el mismo
 *            arbol de trabajo y la misma rama: un commit de una puede llevarse los cambios de la otra.
 *
 * Solo lectura: usa edited_files de cada sesion (lo que Claude escribio con Edit/Write segun su transcripcion).
 */
import path from "node:path";
import { PROJECTS_DIR } from "../config.mjs";
import { locate } from "../sessions/workspace.mjs";

/** @typedef {import("../projects/model.mjs").SessionRow} SessionRow */
/** @typedef {{ session_id: string, title: string, state: string, alive: boolean, open_url: string, git_branch: string | null, archivos: string[] }} ClashSession One session in a clash, with the files it touched. */
/** @typedef {{ nivel: "archivo", repo: string, file: string, sesiones: ClashSession[] } | { nivel: "repo", repo: string, file: null, sesiones: ClashSession[] }} Clash Sessions that edited the same file, or are alive in the same repo (GET /api/choques, `choques` of GET /api/flujos). */
/** @typedef {{ repo: string, with: { session_id: string, title: string, open_url: string, archivos: string[] }[] }} RepoClash The repo clashes of one session (its `repo_choques`). */

export const CLASH_HOURS = 12;

/**
 * Ruta absoluta -> { repo, rel } si esta bajo alguna raiz de trabajo (config.workspaceRoots o aprendidas).
 * @param {string | null | undefined} file
 * @returns {{ repo: string, rel: string } | null}
 */
export function repoOf(file) {
  if (!file) return null;
  const r = locate(String(file));
  return r ? { repo: r.repo, rel: r.rel } : null;
}

const FLUJOS_LOW = path.resolve(PROJECTS_DIR).toLowerCase() + path.sep;
/** La carpeta de proyectos la escriben todas las sesiones a proposito (reservas, hilos): no genera choques. */
/** @param {string} file */
const enFlujos = (file) => path.resolve(String(file)).toLowerCase().startsWith(FLUJOS_LOW);

/**
 * @param {SessionRow} s
 * @param {string[]} archivos
 * @returns {ClashSession}
 */
const resumen = (s, archivos) => ({
  session_id: s.session_id,
  title: s.title,
  state: s.state,
  alive: !!s.pid,
  open_url: s.open_url,
  git_branch: s.git_branch ?? null,
  archivos: archivos.slice(0, 6),
});

/**
 * Lista de choques. `ruta` (opcional) filtra los que tocan ese repo o archivo (para el chequeo previo de un chat).
 * La carpeta de proyectos (config.projectsDir) no cuenta: la escriben todos a proposito (reservas, hilos).
 * @param {SessionRow[]} sessions
 * @param {{ horas?: number, ruta?: string | null }} [opts]
 * @returns {Clash[]}
 */
export function detectClashes(sessions, { horas = CLASH_HOURS, ruta = null } = {}) {
  const limite = Date.now() - horas * 3600e3;
  /** @type {Map<string, Map<string, { s: SessionRow, archivos: string[] }>>} */
  const porRepo = new Map();
  /** @type {Map<string, { file: string, sesiones: Map<string, SessionRow> }>} */
  const porArchivo = new Map();
  for (const s of sessions) {
    if (s.state === "cerrada") continue;
    for (const e of s.edited_files ?? []) {
      if (e.at && Date.parse(e.at) < limite) continue;
      if (!e.file || enFlujos(e.file)) continue;
      // Same file = clash even outside the workspace roots (sessions started in the home folder teach no root:
      // found on a clean VM). Outside the roots it is named "<folder>/<file>" and there is no repo-level clash.
      const located = repoOf(e.file);
      const r = located ?? { repo: path.basename(path.dirname(e.file)), rel: path.basename(e.file) };
      const k = e.file.toLowerCase().replace(/\\/g, "/");
      const entry = porArchivo.get(k) ?? { file: `${r.repo}/${r.rel}`, sesiones: new Map() };
      porArchivo.set(k, entry);
      entry.sesiones.set(s.session_id, s);
      if (!s.pid || !located) continue;
      const m = porRepo.get(r.repo) ?? new Map();
      porRepo.set(r.repo, m);
      const mine = m.get(s.session_id) ?? { s, archivos: [] };
      m.set(s.session_id, mine);
      mine.archivos.push(r.rel);
    }
  }
  /** @type {Clash[]} */
  const out = [];
  for (const { file, sesiones } of porArchivo.values()) {
    if (sesiones.size < 2) continue;
    out.push({
      nivel: "archivo",
      repo: file.split("/")[0],
      file,
      sesiones: [...sesiones.values()].map((s) => resumen(s, [file.split("/").slice(1).join("/")])),
    });
  }
  for (const [repo, m] of porRepo) {
    if (m.size < 2) continue;
    out.push({
      nivel: "repo",
      repo,
      file: null,
      sesiones: [...m.values()].map(({ s, archivos }) => resumen(s, [...new Set(archivos)])),
    });
  }
  return out
    .filter((c) => tocaRuta(c, ruta))
    .sort((a, b) => (a.nivel === "archivo" ? 0 : 1) - (b.nivel === "archivo" ? 0 : 1));
}

/**
 * ¿El choque toca la ruta pedida? Acepta un repo ("my-api"), una ruta absoluta o "repo/ruta/archivo".
 * @param {Clash} c
 * @param {string | null | undefined} ruta
 */
function tocaRuta(c, ruta) {
  if (!ruta) return true;
  const f = String(ruta).toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "");
  const repo = c.repo.toLowerCase();
  const enRepo = f === repo || f.startsWith(`${repo}/`) || f.includes(`/${repo}/`) || f.endsWith(`/${repo}`);
  if (!enRepo) return false;
  if (c.nivel === "repo") return true;
  const rel = c.file.toLowerCase().split("/").slice(1).join("/");
  return f.endsWith(rel) || f === repo || f.endsWith(`/${repo}`);
}

/**
 * Agrega a cada sesion sus choques de repo (los de archivo ya vienen en s.conflicts desde core). The rows are
 * extended in place, so the result is the same array typed with the added field.
 * @template {SessionRow} T
 * @param {T[]} sessions
 * @param {Clash[]} choques
 * @returns {(T & { repo_choques: RepoClash[] })[]}
 */
export function markRepos(sessions, choques) {
  const rows = /** @type {(T & { repo_choques: RepoClash[] })[]} */ (sessions);
  for (const s of rows) s.repo_choques = [];
  const byId = new Map(rows.map((s) => [s.session_id, s]));
  for (const c of choques) {
    if (c.nivel !== "repo") continue;
    for (const x of c.sesiones) {
      byId.get(x.session_id)?.repo_choques.push({
        repo: c.repo,
        with: c.sesiones
          .filter((o) => o.session_id !== x.session_id)
          .map((o) => ({ session_id: o.session_id, title: o.title, open_url: o.open_url, archivos: o.archivos })),
      });
    }
  }
  return rows;
}

/**
 * Otras sesiones abiertas que editaron esa ruta o ese repo (para el chequeo previo de un chat: «¿alguien mas esta
 * tocando esto?»). A diferencia de detectClashes, basta UNA sesion: el choque aun no existe, lo crearia quien pregunta.
 *   ruta     ruta absoluta, "repo", "repo/carpeta" o "repo/carpeta/archivo"
 *   excluir  id (o prefijo) de la sesion que pregunta
 * nivel "archivo": edito esa ruta (o algo dentro de esa carpeta). nivel "repo": esta VIVA y edito otro archivo del repo.
 * @param {SessionRow[]} sessions
 * @param {string | null | undefined} ruta
 * @param {{ horas?: number, excluir?: string | null }} [opts]
 * @returns {(ClashSession & { nivel: "archivo" | "repo" })[]}
 */
export function whoEdits(sessions, ruta, { horas = CLASH_HOURS, excluir = null } = {}) {
  if (!ruta) return [];
  const norm = (/** @type {string} */ p) => String(p).toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "");
  const abs = path.isAbsolute(String(ruta));
  const loc = abs ? repoOf(ruta) : null;
  const target = norm(ruta);
  const repo = abs ? (loc ? loc.repo.toLowerCase() : null) : target.split("/")[0];
  const rel = abs ? (loc ? norm(loc.rel) : null) : target.split("/").slice(1).join("/");
  const ex = excluir ? String(excluir).toLowerCase() : null;
  const limite = Date.now() - horas * 3600e3;
  /** @type {(ClashSession & { nivel: "archivo" | "repo" })[]} */
  const out = [];
  for (const s of sessions) {
    if (s.state === "cerrada" || (ex && s.session_id.toLowerCase().startsWith(ex))) continue;
    /** @type {"archivo" | "repo" | null} */
    let nivel = null;
    const archivos = new Set(),
      delRepo = new Set();
    for (const e of s.edited_files ?? []) {
      if (!e.file || (e.at && Date.parse(e.at) < limite) || enFlujos(e.file)) continue;
      const f = norm(e.file);
      const l = repoOf(e.file);
      const lrepo = l?.repo.toLowerCase() ?? null;
      const lrel = l ? norm(l.rel) : null;
      // Fuera de las raices de trabajo no hay repo conocido: "repo/rel" se busca como segmentos de la ruta absoluta.
      const mismoArchivo =
        (abs && (f === target || f.startsWith(`${target}/`))) ||
        (lrepo && repo && lrepo === repo && rel && lrel && (lrel === rel || lrel.startsWith(`${rel}/`))) ||
        (!l && !abs && rel && (f.endsWith(`/${target}`) || f.includes(`/${target}/`)));
      if (mismoArchivo) {
        nivel = "archivo";
        archivos.add(l ? `${l.repo}/${l.rel}` : e.file);
        continue;
      }
      const mismoRepo = (lrepo && repo && lrepo === repo) || (!l && !abs && repo && f.includes(`/${repo}/`));
      if (mismoRepo && s.pid) {
        nivel ??= "repo";
        delRepo.add(l ? `${l.repo}/${l.rel}` : e.file);
      }
    }
    if (nivel) out.push({ nivel, ...resumen(s, [...(archivos.size ? archivos : delRepo)]) });
  }
  return out.sort((a, b) => (a.nivel === "archivo" ? 0 : 1) - (b.nivel === "archivo" ? 0 : 1));
}
