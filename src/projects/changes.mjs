/**
 * Pseudoproyectos — escrituras. Cada funcion escribe en disco y llama a recordChange() (history.mjs), que deja
 * un commit con el actor (panel | escriba | chat | sistema), la accion, el proyecto y el hilo.
 *
 * Funciones (todas devuelven { ok, reason?, ... }):
 *   createProject(slug, title, objetivo, semillas)     ficha estandar + hilos/ vacio
 *   createThread(project, name, objetivo)                 hilos/<name>.md + fila en la tabla de la ficha
 *   saveThread(project, file, markdown, mtime)            guarda si nadie lo cambio desde mtime
 *   moveThread(project, file, destino)                    archivo + fila de la tabla a otro proyecto
 *   archiveThread(project, file)                          a <proyecto>/.archivo/ (recuperable) y fuera de la tabla
 *   releaseReservation(project, line)                       quita una linea de "En curso / reservas"
 *   writeThreadByScribe(project, file, markdown, detalle)  escritura del escribano
 *   writeCardByScribe(project, markdown, detalle)       ficha consolidada por el escribano («Terminar sesion»)
 *   writeFilesByScribe(project, archivos, accion, detalle)  varios archivos del proyecto en un solo commit («sueltos»)
 *   restoreVersion(hash, archivo)                            vuelve una ficha, un hilo o proyecto.json a su version de un commit
 *   setTags(project, etiquetas)                    proyecto.json: reemplaza las etiquetas
 *   linkStory(project, id, info) / unlinkStory(project, id)   proyecto.json: historias de usuario (AB#)
 *   setThreadResolved(project, hilo, resolved)          proyecto.json: marks a thread resolved or reopens it
 *   setSettings(project, { archivado, avisos, perfil }) proyecto.json: archive, alerts and default profile
 *   saveInstructions(project, markdown, mtime)          instrucciones.md: the project's fixed rules
 * El ultimo argumento opcional { actor } cambia el autor registrado (por defecto "panel").
 */
import fs from "node:fs";
import path from "node:path";
import { localDay } from "../sessions/text.mjs";
import { contentAt, recordChange } from "./history.mjs";
import {
  ALERT_MODES,
  assignmentMap,
  cells,
  INSTRUCTIONS_FILE,
  LIMITS,
  META_FILE,
  norm,
  PROJECTS_DIR,
  read,
  readMeta,
  SLUG,
  THREAD_FILE,
} from "./model.mjs";

const HFILE = /^[\w.-]+\.md$/;
const HNAME = /^[a-z0-9][a-z0-9-]{1,60}$/;
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
// The local day, like the reservation dates the cards are read with (model.mjs); the UTC day was the next day in
// the evening west of UTC.
const hoy = () => localDay();
/**
 * Text of a value that must be a string (a request body field can be anything): "" for any other type.
 * @param {unknown} v
 * @returns {string}
 */
const str = (v) => (typeof v === "string" ? v : "");
/**
 * @param {unknown} s
 * @param {number} n
 */
const oneLine = (s, n) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
/** @param {string} project */
const fichaPath = (project) => path.join(PROJECTS_DIR, project, "ficha.md");

/**
 * Ruta del hilo validada (proyecto y archivo simples; el archivo debe existir).
 * @param {unknown} project
 * @param {unknown} file
 * @returns {string | null}
 */
function hiloPath(project, file) {
  if (typeof project !== "string" || !SLUG.test(project) || project.startsWith(".")) return null;
  if (typeof file !== "string" || !HFILE.test(file)) return null;
  const p = path.join(PROJECTS_DIR, project, "hilos", file);
  return fs.existsSync(p) ? p : null;
}

/**
 * Fila de la tabla "## Hilos" que corresponde a un archivo de hilo (por enlace o por nombre).
 * @param {string[]} lines
 * @param {string} file
 * @returns {number} the line index, or -1
 */
function findHiloRow(lines, file) {
  const name = file.replace(/\.md$/, "");
  let inSec = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) {
      inSec = norm(lines[i].replace(/^##\s+/, "")).startsWith("hilos");
      continue;
    }
    if (!inSec || !/^\s*\|/.test(lines[i]) || /^\s*\|\s*-/.test(lines[i])) continue;
    const c = cells(lines[i]);
    if (c[0]?.replace(/[`*]/g, "") === "Hilo") continue;
    const link = (c[3]?.match(/\(([^)]+\.md)\)/) ?? [])[1];
    if ((link && path.basename(link) === file) || c[0]?.replace(/[`*]/g, "") === name) return i;
  }
  return -1;
}

/**
 * Agrega una fila al final de la tabla "## Hilos" (la crea si la ficha no la tiene).
 * @param {string} md
 * @param {string} row
 */
function addHiloRow(md, row) {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => /^##\s+/.test(l) && norm(l.replace(/^##\s+/, "")).startsWith("hilos"));
  if (start < 0)
    return md.replace(/\n*$/, `\n\n## Hilos\n| Hilo | Sesión | Estado | Bitácora |\n|---|---|---|---|\n${row}\n`);
  let last = start;
  for (let i = start + 1; i < lines.length && !/^##\s+/.test(lines[i]); i++) if (/^\s*\|/.test(lines[i])) last = i;
  if (last === start) lines.splice(start + 1, 0, "| Hilo | Sesión | Estado | Bitácora |", "|---|---|---|---|", row);
  else lines.splice(last + 1, 0, row);
  return lines.join("\n");
}

/**
 * @param {string} project
 * @param {string} name
 * @param {string} [estado]
 */
function registerHiloRow(project, name, estado = "Nuevo") {
  const fp = fichaPath(project);
  const md = read(fp);
  const file = `${name}.md`;
  if (md === null || findHiloRow(md.split("\n"), file) >= 0) return false;
  fs.writeFileSync(fp, addHiloRow(md, `| ${name} | — | ${estado} | [hilos/${file}](hilos/${file}) |`), "utf8");
  return true;
}

// ---------------------------------------------------------------------------------------------------------

/**
 * @param {unknown} slug
 * @param {unknown} title
 * @param {unknown} [objetivo]
 * @param {unknown} [semillas] ids de sesiones semilla (an array; anything else counts as none)
 * @param {{ actor?: string, etiquetas?: unknown }} [opts]
 */
export function createProject(slug, title, objetivo = "", semillas = [], { actor = "panel", etiquetas = [] } = {}) {
  const s = String(slug ?? "")
    .trim()
    .toLowerCase();
  const t = oneLine(title, 120);
  if (!/^[a-z0-9][a-z0-9_-]{2,60}$/.test(s) || !t) return { ok: false, reason: "parametros" };
  const ids = [
    ...new Set(
      (Array.isArray(semillas) ? semillas : [])
        .map((x) => String(x).trim().toLowerCase().slice(0, 8))
        .filter((x) => /^[0-9a-f]{8}$/.test(x)),
    ),
  ].slice(0, 20);
  const base = path.join(PROJECTS_DIR, s);
  if (fs.existsSync(path.join(base, "ficha.md"))) return { ok: false, reason: "ya_existe" };
  fs.mkdirSync(path.join(base, "hilos"), { recursive: true });
  const obj = oneLine(objetivo, 600) || "(por definir)";
  const origen = ids.length
    ? `creado desde el panel; se arma desde las sesiones ${ids.join(", ")}`
    : "creado desde el panel";
  fs.writeFileSync(
    path.join(base, "ficha.md"),
    `# Ficha · ${t}

> Estado vivo del pseudoproyecto. **Se reescribe, no se agrega.** Máximo ~1,5k tokens.
> Actualizada: ${hoy()} (${origen}).

## Objetivo
${obj}

## Estado actual
**Nuevo.** ${ids.length ? "Pendiente de armar desde sus sesiones." : "Sin trabajo registrado aún."}

## Decisiones vigentes
- (ninguna)

## Bloqueos
- (ninguno)

## Inconsistencias detectadas
- (ninguna)

## En curso / reservas
- (vacío) Formato: \`- [AAAA-MM-DD HH:MM] hilo · repo/ruta · motivo\` — se libera al cerrar; vence a las 24 h.

## Próximos pasos
1. ${ids.length ? "Armar la ficha y los hilos desde las sesiones semilla." : "Definir el primer hilo de trabajo."}

## Hilos
| Hilo | Sesión | Estado | Bitácora |
|---|---|---|---|
`,
    "utf8",
  );
  const tags = [...new Set((Array.isArray(etiquetas) ? etiquetas : []).map(normalizeTag).filter(Boolean))].slice(0, 15);
  if (tags.length) writeMeta(s, { etiquetas: tags, historias: [] });
  recordChange({
    accion: "crear_proyecto",
    actor,
    proyecto: s,
    detalle: `${t}${ids.length ? ` · semillas ${ids.join(", ")}` : ""}${tags.length ? ` · ${tags.join(", ")}` : ""}`,
    rutas: [s],
  });
  return { ok: true, slug: s, title: t, ficha_path: path.join(base, "ficha.md"), semillas: ids };
}

/**
 * Crea hilos/<nombre>.md vacio y su fila en la tabla (el escribano lo llena desde el primer chat que lo nombre).
 * @param {unknown} project
 * @param {unknown} name
 * @param {unknown} [objetivo]
 * @param {{ actor?: string }} [opts]
 */
export function createThread(project, name, objetivo = "", { actor = "panel" } = {}) {
  const n = String(name ?? "")
    .trim()
    .toLowerCase();
  if (typeof project !== "string" || !SLUG.test(project) || !HNAME.test(n)) return { ok: false, reason: "parametros" };
  const base = path.join(PROJECTS_DIR, project);
  if (!fs.existsSync(path.join(base, "ficha.md"))) return { ok: false, reason: "no_existe" };
  const p = path.join(base, "hilos", `${n}.md`);
  if (fs.existsSync(p)) return { ok: true, existed: true, name: n };
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const obj = oneLine(objetivo, 400) || "(por definir)";
  fs.writeFileSync(
    p,
    `# Hilo: ${n}

- **Sesiones:** (ninguna aún) · **Rango de fechas:** ${hoy()}
- **Estado del hilo:** nuevo

## Objetivo del hilo
${obj}

## Estado al cierre

## Decisiones tomadas

## Hallazgos y datos clave

## Pendientes y bloqueos

## Qué toca este hilo

## Dónde buscar detalle exacto
`,
    "utf8",
  );
  registerHiloRow(project, n);
  recordChange({
    accion: "crear_hilo",
    actor,
    proyecto: project,
    hilo: n,
    detalle: obj,
    rutas: [p, fichaPath(project)],
  });
  return { ok: true, existed: false, name: n };
}

/**
 * Guarda el texto de un hilo editado a mano. mtime = el que tenia al abrir el editor: si cambio desde entonces
 * (el escribano lo reescribio), no se pisa y se devuelve "cambiado" con la version actual.
 * @param {unknown} project
 * @param {unknown} file
 * @param {unknown} markdown
 * @param {unknown} mtime
 * @param {{ actor?: string }} [opts]
 */
export function saveThread(project, file, markdown, mtime, { actor = "panel" } = {}) {
  const p = hiloPath(project, file);
  if (!p) return { ok: false, reason: "no_existe" };
  if (typeof markdown !== "string" || !markdown.trim()) return { ok: false, reason: "vacio" };
  if (markdown.length > 50_000) return { ok: false, reason: "demasiado_largo" };
  const cur = fs.statSync(p).mtime.toISOString();
  if (mtime && cur !== mtime) return { ok: false, reason: "cambiado", mtime: cur, markdown: read(p) };
  const before = read(p) ?? "";
  fs.writeFileSync(p, markdown.replace(/\r/g, ""), "utf8");
  recordChange({
    accion: "editar_hilo",
    actor,
    proyecto: str(project),
    hilo: str(file).replace(/\.md$/, ""),
    detalle: `${before.length} → ${markdown.length} caracteres`,
    rutas: [p],
  });
  return {
    ok: true,
    chars: markdown.length,
    over: markdown.length > LIMITS.hilo,
    mtime: fs.statSync(p).mtime.toISOString(),
  };
}

/**
 * Mover un hilo a otro proyecto, con su fila de la tabla (la sesion origen viaja con ella).
 * @param {unknown} project
 * @param {unknown} file
 * @param {unknown} destino
 * @param {{ actor?: string }} [opts]
 */
export function moveThread(project, file, destino, { actor = "panel" } = {}) {
  const p = hiloPath(project, file);
  if (!p) return { ok: false, reason: "no_existe" };
  // hiloPath only accepts strings, so these are the same values as text.
  const proj = str(project);
  const fil = str(file);
  if (typeof destino !== "string" || !SLUG.test(destino) || destino === proj || destino.startsWith("."))
    return { ok: false, reason: "destino" };
  const dfp = fichaPath(destino);
  if (!fs.existsSync(dfp)) return { ok: false, reason: "destino_no_existe" };
  const dest = path.join(PROJECTS_DIR, destino, "hilos", fil);
  if (fs.existsSync(dest)) return { ok: false, reason: "ya_existe_en_destino" };
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // La ficha de origen se lee antes de mover para no perder la fila si algo falla a medio camino.
  const fp = fichaPath(proj);
  const md = read(fp) ?? "";
  const lines = md.split("\n");
  const i = findHiloRow(lines, fil);
  const name = fil.replace(/\.md$/, "");
  let row = i >= 0 ? lines[i] : `| ${name} | — | (movido desde ${proj}) | [hilos/${fil}](hilos/${fil}) |`;
  if (i >= 0) {
    const c = cells(row);
    c[2] = `${c[2] ?? ""} (desde ${proj})`.trim();
    c[3] = `[hilos/${fil}](hilos/${fil})`;
    row = `| ${c.join(" | ")} |`;
  }
  fs.renameSync(p, dest);
  if (i >= 0) {
    lines.splice(i, 1);
    fs.writeFileSync(fp, lines.join("\n"), "utf8");
  }
  const dmd = read(dfp) ?? "";
  if (findHiloRow(dmd.split("\n"), fil) < 0) fs.writeFileSync(dfp, addHiloRow(dmd, row), "utf8");
  recordChange({
    accion: "mover_hilo",
    actor,
    proyecto: destino,
    hilo: name,
    detalle: `${proj} → ${destino}`,
    rutas: [p, dest, fp, dfp],
    extra: { Desde: `${proj}/hilos/${fil}` },
  });
  return { ok: true, moved_to: dest };
}

/**
 * Sacar un hilo: el archivo pasa a <proyecto>/.archivo/ (recuperable) y su fila sale de la tabla de la ficha.
 * @param {unknown} project
 * @param {unknown} file
 * @param {{ actor?: string }} [opts]
 */
export function archiveThread(project, file, { actor = "panel" } = {}) {
  const p = hiloPath(project, file);
  if (!p) return { ok: false, reason: "no_existe" };
  // hiloPath only accepts strings, so these are the same values as text.
  const proj = str(project);
  const fil = str(file);
  const dir = path.join(PROJECTS_DIR, proj, ".archivo");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${fil.replace(/\.md$/, "")}.${stamp()}.md`);
  fs.renameSync(p, dest);
  const fp = fichaPath(proj);
  const md = read(fp);
  /** @type {string | null} */
  let row = null;
  if (md !== null) {
    const lines = md.split("\n");
    const i = findHiloRow(lines, fil);
    if (i >= 0) {
      row = lines[i];
      lines.splice(i, 1);
      fs.writeFileSync(fp, lines.join("\n"), "utf8");
    }
  }
  recordChange({
    accion: "sacar_hilo",
    actor,
    proyecto: proj,
    hilo: fil.replace(/\.md$/, ""),
    detalle: `a ${path.basename(dir)}/${path.basename(dest)}`,
    rutas: [p, dest, fp],
  });
  return { ok: true, archived_to: dest, row };
}

/**
 * Quita una reserva exacta (misma linea) de la seccion "En curso / reservas".
 * @param {unknown} project
 * @param {unknown} line
 * @param {{ actor?: string }} [opts]
 */
export function releaseReservation(project, line, { actor = "panel" } = {}) {
  if (typeof project !== "string" || !SLUG.test(project) || typeof line !== "string" || !line.trim())
    return { ok: false, reason: "parametros" };
  const p = fichaPath(project);
  const md = read(p);
  if (md === null) return { ok: false, reason: "no_existe" };
  const lines = md.split("\n");
  let inSec = false,
    idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) inSec = norm(lines[i].replace(/^##\s+/, "")).startsWith("en curso");
    else if (inSec && /^\s*-\s+/.test(lines[i]) && lines[i].replace(/^\s*-\s+/, "").trim() === line.trim()) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return { ok: false, reason: "no_encontrada" };
  lines.splice(idx, 1);
  fs.writeFileSync(p, lines.join("\n"), "utf8");
  recordChange({ accion: "liberar_reserva", actor, proyecto: project, detalle: line.trim(), rutas: [p] });
  return { ok: true };
}

// ---------- proyecto.json: etiquetas e historias de usuario ----------
/** @param {string} project */
const metaPath = (project) => path.join(PROJECTS_DIR, project, META_FILE);
/**
 * @param {string} project
 * @param {Partial<import("./model.mjs").ProjectMeta>} meta
 */
function writeMeta(project, meta) {
  const p = metaPath(project);
  /** @type {Record<string, unknown>} */
  const out = { etiquetas: meta.etiquetas ?? [], historias: meta.historias ?? [], chats: meta.chats ?? [] };
  // Optional fields: written only when they hold a value (proyecto.json stays as it was if they are not used).
  if (meta.hilos && Object.keys(meta.hilos).length) out.hilos = meta.hilos;
  if (meta.archivado) out.archivado = meta.archivado;
  if (meta.avisos && meta.avisos !== "normal") out.avisos = meta.avisos;
  if (meta.perfil) out.perfil = meta.perfil;
  fs.writeFileSync(p, `${JSON.stringify(out, null, 2)}\n`, "utf8");
  return p;
}
/** "Tracking DCH " -> "tracking-dch". Letras (con tildes), numeros, _ y -; hasta 30 caracteres. */
/** @param {unknown} t */
export function normalizeTag(t) {
  return String(t ?? "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
}
/** "AB#82637", "82637" o la URL del work item -> 82637. */
/**
 * @param {unknown} v
 * @returns {number | null}
 */
export function parseWorkItemId(v) {
  const m = String(v ?? "").match(/(?:AB#|_workitems\/edit\/|^)\s*(\d{4,7})\b/i);
  return m ? Number(m[1]) : null;
}

/**
 * Reemplaza las etiquetas del proyecto (normalizadas, sin duplicados, maximo 15).
 * @param {unknown} project
 * @param {unknown} etiquetas
 * @param {{ actor?: string }} [opts]
 */
export function setTags(project, etiquetas, { actor = "panel" } = {}) {
  if (typeof project !== "string" || !SLUG.test(project) || !Array.isArray(etiquetas))
    return { ok: false, reason: "parametros" };
  if (!fs.existsSync(fichaPath(project))) return { ok: false, reason: "no_existe" };
  const meta = readMeta(project);
  const nuevas = [...new Set(etiquetas.map(normalizeTag).filter(Boolean))].slice(0, 15);
  if (JSON.stringify(nuevas) === JSON.stringify(meta.etiquetas))
    return { ok: true, etiquetas: nuevas, sin_cambios: true };
  const quitadas = meta.etiquetas.filter((t) => !nuevas.includes(t)),
    puestas = nuevas.filter((t) => !meta.etiquetas.includes(t));
  const p = writeMeta(project, { ...meta, etiquetas: nuevas });
  recordChange({
    accion: "etiquetas",
    actor,
    proyecto: project,
    detalle: [puestas.length ? `+${puestas.join(" +")}` : "", quitadas.length ? `-${quitadas.join(" -")}` : ""]
      .filter(Boolean)
      .join(" "),
    rutas: [p],
  });
  return { ok: true, etiquetas: nuevas };
}

/**
 * Vincula un work item (normalmente una User Story) al proyecto. `info` = lo leido de ADO, para el registro.
 * @param {unknown} project
 * @param {unknown} id
 * @param {Record<string, unknown>} [info] what ADO returned (title, type...)
 * @param {{ actor?: string }} [opts]
 */
export function linkStory(project, id, info = {}, { actor = "panel" } = {}) {
  const n = parseWorkItemId(id);
  if (typeof project !== "string" || !SLUG.test(project) || !n) return { ok: false, reason: "parametros" };
  if (!fs.existsSync(fichaPath(project))) return { ok: false, reason: "no_existe" };
  const meta = readMeta(project);
  if (meta.historias.some((h) => h.id === n)) return { ok: false, reason: "ya_vinculada" };
  const p = writeMeta(project, { ...meta, historias: [...meta.historias, { id: n, vinculada: hoy() }] });
  recordChange({
    accion: "vincular_historia",
    actor,
    proyecto: project,
    detalle: `AB#${n}${info.title ? ` · ${oneLine(info.title, 120)}` : ""}${info.type ? ` (${info.type})` : ""}`,
    rutas: [p],
  });
  return { ok: true, id: n };
}

/**
 * @param {unknown} project
 * @param {unknown} id
 * @param {{ actor?: string }} [opts]
 */
export function unlinkStory(project, id, { actor = "panel" } = {}) {
  const n = parseWorkItemId(id);
  if (typeof project !== "string" || !SLUG.test(project) || !n) return { ok: false, reason: "parametros" };
  const meta = readMeta(project);
  if (!meta.historias.some((h) => h.id === n)) return { ok: false, reason: "no_vinculada" };
  const p = writeMeta(project, { ...meta, historias: meta.historias.filter((h) => h.id !== n) });
  recordChange({ accion: "desvincular_historia", actor, proyecto: project, detalle: `AB#${n}`, rutas: [p] });
  return { ok: true, id: n };
}

/**
 * Vincula varias de una vez (un solo commit). `infos` = { id: info de ADO } para el registro.
 * @param {unknown} project
 * @param {unknown} ids
 * @param {Record<string, Record<string, unknown> | undefined>} [infos]
 * @param {{ actor?: string }} [opts]
 */
export function linkStories(project, ids, infos = {}, { actor = "panel" } = {}) {
  if (typeof project !== "string" || !SLUG.test(project) || !Array.isArray(ids))
    return { ok: false, reason: "parametros" };
  if (!fs.existsSync(fichaPath(project))) return { ok: false, reason: "no_existe" };
  const meta = readMeta(project);
  // filter(Boolean) drops the nulls (and the id 0); the cast tells the checker so.
  const parsed = /** @type {number[]} */ (ids.map(parseWorkItemId).filter(Boolean));
  const nuevas = [...new Set(parsed)].filter((n) => !meta.historias.some((h) => h.id === n)).slice(0, 40);
  if (!nuevas.length) return { ok: true, ids: [], sin_cambios: true };
  const p = writeMeta(project, {
    ...meta,
    historias: [...meta.historias, ...nuevas.map((id) => ({ id, vinculada: hoy() }))],
  });
  recordChange({
    accion: "vincular_historia",
    actor,
    proyecto: project,
    detalle: nuevas.map((n) => `AB#${n}${infos[n]?.title ? ` ${oneLine(infos[n]?.title, 60)}` : ""}`).join(" · "),
    rutas: [p],
  });
  return { ok: true, ids: nuevas };
}

// ---------- asignacion de sesiones (chats) a un proyecto/hilo ----------
const SID = /^[0-9a-f-]{36}$/i;

/**
 * Asigna una sesion a un proyecto (y opcionalmente a un hilo). Una sesion pertenece a un solo proyecto: si estaba
 * en otro, sale de alli en el mismo commit. Con hilo, el escribano empieza a resumirla en ese hilo.
 * @param {unknown} project
 * @param {unknown} sessionId
 * @param {unknown} [hilo]
 * @param {{ actor?: string, titulo?: string }} [opts]
 */
export function assignSession(project, sessionId, hilo = null, { actor = "panel", titulo = "" } = {}) {
  const sid = String(sessionId ?? "").toLowerCase();
  if (typeof project !== "string" || !SLUG.test(project) || !SID.test(sid)) return { ok: false, reason: "parametros" };
  if (!fs.existsSync(fichaPath(project))) return { ok: false, reason: "no_existe" };
  const h = hilo ? String(hilo).trim() : null;
  if (
    h &&
    ((!HNAME.test(h) && !/^[\w.-]+$/.test(h)) ||
      (!fs.existsSync(path.join(PROJECTS_DIR, project, "hilos", `${h}.md`)) &&
        findHiloRow((read(fichaPath(project)) ?? "").split("\n"), `${h}.md`) < 0))
  )
    return { ok: false, reason: "hilo_no_existe" };
  /** @type {string[]} */
  const rutas = [];
  /** @type {string | null} */
  let desde = null;
  for (const [otro, a] of assignmentMap()) {
    if (otro !== sid || a.project === project) continue;
    const m = readMeta(a.project);
    rutas.push(writeMeta(a.project, { ...m, chats: m.chats.filter((c) => c.id.toLowerCase() !== sid) }));
    desde = a.project;
  }
  const meta = readMeta(project);
  const prev = meta.chats.find((c) => c.id.toLowerCase() === sid);
  if (prev && (prev.hilo ?? null) === h && !desde) return { ok: true, sin_cambios: true };
  const chats = meta.chats.filter((c) => c.id.toLowerCase() !== sid).concat({ id: sid, hilo: h, asignada: hoy() });
  rutas.push(writeMeta(project, { ...meta, chats }));
  recordChange({
    accion: "asignar_sesion",
    actor,
    proyecto: project,
    hilo: h,
    detalle: `chat ${sid.slice(0, 8)}${titulo ? ` «${oneLine(titulo, 80)}»` : ""}${desde ? ` (antes en ${desde})` : ""}`,
    rutas,
  });
  return { ok: true, project, hilo: h, desde };
}

/**
 * @param {unknown} sessionId
 * @param {{ actor?: string }} [opts]
 */
export function unassignSession(sessionId, { actor = "panel" } = {}) {
  const sid = String(sessionId ?? "").toLowerCase();
  const a = assignmentMap().get(sid);
  if (!a) return { ok: false, reason: "no_asignada" };
  const m = readMeta(a.project);
  const p = writeMeta(a.project, { ...m, chats: m.chats.filter((c) => c.id.toLowerCase() !== sid) });
  recordChange({
    accion: "desasignar_sesion",
    actor,
    proyecto: a.project,
    hilo: a.hilo,
    detalle: `chat ${sid.slice(0, 8)}`,
    rutas: [p],
  });
  return { ok: true, project: a.project };
}

/**
 * Escritura del escribano (ya valido el texto y que nadie lo cambio mientras resumia).
 * @param {string} project
 * @param {string} file
 * @param {string} markdown
 * @param {string} [detalle]
 */
export function writeThreadByScribe(project, file, markdown, detalle = "") {
  // Never outside <projects>/<project>/hilos/: the project and the file come from ficha.md, which a chat can edit.
  if (!SLUG.test(String(project)) || String(project).startsWith(".") || !THREAD_FILE.test(String(file)))
    throw new Error(`invalid thread path: ${project}/hilos/${file}`);
  const hilosDir = path.resolve(PROJECTS_DIR, project, "hilos");
  const p = path.resolve(hilosDir, file);
  if (path.dirname(p) !== hilosDir) throw new Error(`invalid thread path: ${project}/hilos/${file}`);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, markdown, "utf8");
  recordChange({
    accion: "resumen_escriba",
    actor: "escriba",
    proyecto: project,
    hilo: file.replace(/\.md$/, ""),
    detalle,
    rutas: [p],
  });
}

/**
 * Escritura de la ficha por el escribano («Terminar sesion»; ya valido reservas, tabla de hilos y mtime).
 * @param {string} project
 * @param {string} markdown
 * @param {string} [detalle]
 */
export function writeCardByScribe(project, markdown, detalle = "") {
  const p = fichaPath(project);
  fs.writeFileSync(p, markdown, "utf8");
  recordChange({ accion: "consolidar_ficha", actor: "escriba", proyecto: project, detalle, rutas: [p] });
}

/**
 * Escritura del escribano en varios archivos del proyecto en un solo commit («sueltos» y aprendizajes). Solo la ficha,
 * instrucciones.md y archivos de hilos/ con un nombre simple; lo demas se ignora.
 * @param {unknown} project
 * @param {{ rel: string, text: string }[]} files
 * @param {string} accion the action recorded in the history
 * @param {string} [detalle]
 * @returns {{ ok: false, reason: string } | { ok: true, paths: string[] }}
 */
export function writeFilesByScribe(project, files, accion, detalle = "") {
  if (typeof project !== "string" || !SLUG.test(project) || project.startsWith("."))
    return { ok: false, reason: "parametros" };
  const base = path.resolve(PROJECTS_DIR, project);
  /** @type {string[]} */
  const paths = [];
  for (const { rel, text } of files) {
    const m = rel.match(/^(?:ficha\.md|instrucciones\.md|hilos\/(\S+\.md))$/);
    if (!m || (m[1] !== undefined && !THREAD_FILE.test(m[1]))) continue;
    const p = path.resolve(base, ...rel.split("/"));
    if (path.relative(base, p).startsWith("..")) continue;
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, "utf8");
    paths.push(p);
  }
  if (paths.length) recordChange({ accion, actor: "escriba", proyecto: project, detalle, rutas: paths });
  return { ok: true, paths };
}

/**
 * Restaura una ficha o un hilo a su contenido en un commit (queda como un cambio nuevo, no reescribe la historia).
 * @param {unknown} hash
 * @param {unknown} archivo
 * @param {{ actor?: string }} [opts]
 */
export async function restoreVersion(hash, archivo, { actor = "panel" } = {}) {
  if (typeof archivo !== "string") return { ok: false, reason: "ruta" };
  const m = archivo.match(/^([\w.-]+)\/(ficha\.md|proyecto\.json|instrucciones\.md|hilos\/[\w.-]+\.md)$/);
  if (!m || m[1].startsWith(".")) return { ok: false, reason: "ruta" };
  if (!fs.existsSync(fichaPath(m[1]))) return { ok: false, reason: "proyecto_no_existe" };
  const text = await contentAt(hash, archivo);
  if (text === null) return { ok: false, reason: "no_esta_en_ese_commit" };
  const p = path.join(PROJECTS_DIR, ...archivo.split("/"));
  const isHilo = m[2].startsWith("hilos/");
  const existed = fs.existsSync(p);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, "utf8");
  const rutas = [p];
  if (isHilo && !existed && registerHiloRow(m[1], path.basename(p, ".md"), "Restaurado")) rutas.push(fichaPath(m[1]));
  recordChange({
    accion: "restaurar",
    actor,
    proyecto: m[1],
    hilo: isHilo ? path.basename(p, ".md") : null,
    detalle: `${archivo} desde ${String(hash).slice(0, 10)}`,
    rutas,
  });
  return { ok: true, chars: text.length, archivo };
}

// ---------- thread state, settings and instructions (Projects v2) ----------
const nowIso = () => new Date().toISOString();
/**
 * A request value that names a project or a thread: plain text, no folder part, no leading dot ("..", ".hidden").
 * @param {unknown} v
 * @returns {v is string}
 */
const isPlainName = (v) => typeof v === "string" && SLUG.test(v) && !v.startsWith(".");

/**
 * Marks a thread resolved (resolved = true) or reopens it (false). See thread-states.mjs.
 * @param {unknown} project
 * @param {unknown} hilo
 * @param {unknown} resolved
 * @param {{ actor?: string }} [opts]
 */
export function setThreadResolved(project, hilo, resolved, { actor = "panel" } = {}) {
  if (!isPlainName(project) || !isPlainName(hilo)) return { ok: false, reason: "parametros" };
  if (!fs.existsSync(fichaPath(project))) return { ok: false, reason: "no_existe" };
  const meta = readMeta(project);
  const prev = meta.hilos[hilo];
  const hilos = { ...meta.hilos };
  if (resolved) hilos[hilo] = { resuelto: nowIso(), reabierto: null };
  else if (prev?.resuelto || resolved === false) hilos[hilo] = { resuelto: null, reabierto: nowIso() };
  const p = writeMeta(project, { ...meta, hilos });
  recordChange({
    accion: resolved ? "resolver_hilo" : "reabrir_hilo",
    actor,
    proyecto: project,
    hilo,
    detalle: hilo,
    rutas: [p],
  });
  return { ok: true, hilo, resuelto: !!resolved };
}

/**
 * Project settings. Only the keys present change: archivado (bool), avisos (ALERT_MODES), perfil (an id or null).
 * @param {unknown} project
 * @param {unknown} [changes]
 * @param {{ actor?: string }} [opts]
 */
export function setSettings(project, changes = {}, { actor = "panel" } = {}) {
  if (!isPlainName(project) || typeof changes !== "object" || changes === null)
    return { ok: false, reason: "parametros" };
  if (!fs.existsSync(fichaPath(project))) return { ok: false, reason: "no_existe" };
  const want = /** @type {Record<string, unknown>} */ (changes);
  const meta = readMeta(project);
  const next = { ...meta };
  /** @type {string[]} */
  const detail = [];
  if ("archivado" in want) {
    next.archivado = want.archivado ? (meta.archivado ?? hoy()) : null;
    detail.push(want.archivado ? "archivado" : "desarchivado");
  }
  if ("avisos" in want) {
    const mode = ALERT_MODES.find((a) => a === want.avisos);
    if (!mode) return { ok: false, reason: "avisos" };
    next.avisos = mode;
    detail.push(`avisos ${mode}`);
  }
  if ("perfil" in want) {
    const profile = want.perfil;
    if (profile !== null && !(typeof profile === "string" && /^[a-z]{2,20}$/.test(profile)))
      return { ok: false, reason: "perfil" };
    next.perfil = profile || null;
    detail.push(`perfil ${profile || "automático"}`);
  }
  if (!detail.length) return { ok: true, sin_cambios: true };
  const p = writeMeta(project, next);
  recordChange({ accion: "ajustes", actor, proyecto: project, detalle: detail.join(" · "), rutas: [p] });
  return { ok: true, archivado: next.archivado, avisos: next.avisos, perfil: next.perfil };
}

/**
 * Saves instrucciones.md if nobody changed it since `mtime` (null = it did not exist). Empty text deletes it.
 * @param {unknown} project
 * @param {unknown} markdown
 * @param {unknown} [mtime]
 * @param {{ actor?: string }} [opts]
 */
export function saveInstructions(project, markdown, mtime = null, { actor = "panel" } = {}) {
  if (!isPlainName(project) || typeof markdown !== "string") return { ok: false, reason: "parametros" };
  if (!fs.existsSync(fichaPath(project))) return { ok: false, reason: "no_existe" };
  const text = markdown.replace(/\r/g, "");
  if (text.length > LIMITS.instrucciones) return { ok: false, reason: "muy_largo", max: LIMITS.instrucciones };
  const p = path.join(PROJECTS_DIR, project, INSTRUCTIONS_FILE);
  /** @type {string | null} */
  let cur = null;
  try {
    cur = fs.statSync(p).mtime.toISOString();
  } catch {}
  if (cur !== (mtime ?? null)) return { ok: false, reason: "cambio_en_disco", mtime: cur };
  if (!text.trim()) {
    if (!cur) return { ok: true, sin_cambios: true };
    fs.rmSync(p);
    recordChange({ accion: "instrucciones", actor, proyecto: project, detalle: "borradas", rutas: [p] });
    return { ok: true, borrado: true };
  }
  fs.writeFileSync(p, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  recordChange({
    accion: "instrucciones",
    actor,
    proyecto: project,
    detalle: `${text.length} caracteres`,
    rutas: [p],
  });
  return { ok: true, chars: text.length, mtime: fs.statSync(p).mtime.toISOString() };
}
