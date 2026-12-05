/**
 * Chats incógnito: conversaciones que no dejan rastro local.
 *
 * Se marcan con «[incognito]» al comienzo del primer mensaje (el botón «Incógnito» del panel lo antepone; también
 * sirve escribirlo a mano). Mientras están vivas se ven en el panel con su marca, para poder aprobar y responder,
 * pero no entran a ningún proyecto, ni a «sueltos», ni al escribano, ni a «Terminar» (core.esIncognito).
 *
 * Al cerrarse (sin proceso vivo, no es del CLI del panel y lleva GRACIA_S sin actividad) se borra todo lo que Claude
 * Code y el panel guardan de ella:
 *   ~/.claude/projects/<carpeta>/<id>.jsonl y <id>/ (subagentes)   ~/.claude/debug/<id>.txt
 *   ~/.claude/file-history/<id>/   ~/.claude/session-env/<id>/   ~/.claude/todos/<id>*.json
 *   ~/.claude/history.jsonl (las lineas de esa sesion)
 *   <adjuntos del panel>/<id>/   panel.db: agent_sessions, agent_session_meta, panel_cli_sesiones, permission_requests
 * Lo que no se puede borrar desde aqui: lo que la conversacion viajo a la API (igual que cualquier chat) y los
 * archivos que el propio chat haya creado o editado en los repos.
 */
import fs from "node:fs";
import path from "node:path";
import { ADJUNTOS, CLAUDE_HOME } from "./config.mjs";
import { collectSessions, esIncognito, openSessionsDb } from "./core.mjs";

export { esIncognito };
const SID = /^[0-9a-f-]{36}$/i;
const GRACIA_S = 120, TICK_MS = 60_000;
const HISTORIAL_INTENTOS = 5;   // veces que la reescritura de history.jsonl vuelve a empezar si el archivo creció mientras tanto
const ms = (iso) => Date.parse(iso ?? 0) || 0;

/** Borra con reintentos (VS Code puede tener el archivo abierto un momento despues de cerrar la pestaña). */
function quitar(p, borrados) {
  if (!fs.existsSync(p)) return;
  for (let i = 0; i < 3; i++) {
    try { fs.rmSync(p, { recursive: true, force: true }); borrados.push(p); return; } catch { /* reintento */ }
  }
}

/**
 * Quita de history.jsonl las lineas de la sesion (solo reescribe si la contiene). Claude Code agrega lineas a ese archivo
 * mientras corre, asi que la reescritura es optimista: mide tamaño y fecha antes de leer y los vuelve a medir justo antes
 * de renombrar; si cambiaron, descarta el intento y repite con el contenido nuevo (HISTORIAL_INTENTOS veces como mucho;
 * despues deja el archivo como esta). Devuelve false si no pudo reescribirlo.
 */
function limpiarHistorial(sid, borrados) {
  const p = path.join(CLAUDE_HOME, "history.jsonl");
  const tmp = `${p}.tmp-incognito`;
  for (let intento = 0; intento < HISTORIAL_INTENTOS; intento++) {
    let text, visto; try { visto = fs.statSync(p); text = fs.readFileSync(p, "utf8"); } catch { return true; }
    if (!text.includes(sid)) return true;
    const keep = text.split("\n").filter((l) => { try { return JSON.parse(l).sessionId !== sid; } catch { return true; } });
    fs.writeFileSync(tmp, keep.join("\n"), "utf8");
    const ahora = fs.statSync(p);
    if (ahora.size !== visto.size || ahora.mtimeMs !== visto.mtimeMs || Buffer.byteLength(text) !== visto.size) {
      fs.rmSync(tmp, { force: true });   // creció mientras trabajaba: se empieza de nuevo con lo nuevo
      continue;
    }
    fs.renameSync(tmp, p);
    borrados.push(`${p} (lineas de ${sid.slice(0, 8)})`);
    return true;
  }
  return false;
}

function limpiarDb(sid) {
  let db = null;
  try {
    db = openSessionsDb();
    for (const t of ["agent_sessions", "agent_session_meta", "panel_cli_sesiones", "permission_requests"]) {
      try { db.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(sid); } catch { /* tabla que aun no existe */ }
    }
  } catch { /* sin base */ } finally { try { db?.close(); } catch { /* ya cerrada */ } }
}

/**
 * Borra todo rastro local de una sesion. transcript (opcional) acelera la busqueda; si no se da, se busca <id>.jsonl
 * en todas las carpetas de projects/. Solo toca rutas dentro de CLAUDE_HOME con el id de la sesion en el nombre.
 */
export function borrarRastro(sessionId, transcript = null) {
  const sid = String(sessionId ?? "").toLowerCase();
  if (!SID.test(sid)) return { ok: false, reason: "session_invalida" };
  const borrados = [];
  const root = path.join(CLAUDE_HOME, "projects");
  const transcripts = [];
  if (transcript && path.basename(transcript).toLowerCase() === `${sid}.jsonl` && path.resolve(transcript).toLowerCase().startsWith(path.resolve(root).toLowerCase())) transcripts.push(transcript);
  else {
    let dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { /* sin projects */ }
    for (const d of dirs) { const f = path.join(root, d.name, `${sid}.jsonl`); if (fs.existsSync(f)) transcripts.push(f); }
  }
  for (const f of transcripts) { quitar(f, borrados); quitar(f.slice(0, -".jsonl".length), borrados); }
  quitar(path.join(CLAUDE_HOME, "debug", `${sid}.txt`), borrados);
  quitar(path.join(CLAUDE_HOME, "file-history", sid), borrados);
  quitar(path.join(CLAUDE_HOME, "session-env", sid), borrados);
  try { for (const f of fs.readdirSync(path.join(CLAUDE_HOME, "todos"))) if (f.toLowerCase().startsWith(sid)) quitar(path.join(CLAUDE_HOME, "todos", f), borrados); } catch { /* sin todos */ }
  quitar(path.join(ADJUNTOS.dir, sid), borrados);          // adjuntos que el panel le envio
  const historialOk = limpiarHistorial(sid, borrados);
  limpiarDb(sid);
  const pendiente = transcripts.some((f) => fs.existsSync(f));
  return { ok: !pendiente && historialOk, sid, borrados, reason: pendiente ? "transcripcion_en_uso" : historialOk ? undefined : "historial_en_uso" };
}

/** Sesiones incógnito ya cerradas que hay que borrar. esPropia(sid): la maneja el CLI del panel (dormida no es cerrada). */
export function porBorrar(sessions, { esPropia = () => false, ahora = Date.now() } = {}) {
  return sessions.filter((s) => s.incognito && !s.pid && !esPropia(s.session_id) && (ahora - ms(s.last_activity)) / 1000 >= GRACIA_S);
}

let ultimo = { at: null, borradas: [] };
export function barrer({ esPropia } = {}) {
  const sessions = collectSessions({ hours: 168, includeArchived: true }).sessions;
  const borradas = [];
  for (const s of porBorrar(sessions, { esPropia })) {
    const r = borrarRastro(s.session_id, s.transcript_path);
    if (r.ok) borradas.push(s.session_id.slice(0, 8));
  }
  ultimo = { at: new Date().toISOString(), borradas };
  return ultimo;
}
export const estadoIncognito = () => ultimo;

export function startIncognito({ esPropia } = {}) {
  setInterval(() => { try { barrer({ esPropia }); } catch { /* el proximo tick reintenta */ } }, TICK_MS).unref?.();
}
