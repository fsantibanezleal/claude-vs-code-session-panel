/**
 * Jarvis: the other mode of the "Jefe" (upstream feat/jefe 168db17). A panel session (claude -p, Sonnet) that stays alive
 * between messages and runs the panel through the CLI: it answers state questions, hands work to projects, threads and
 * open chats, and does actions (approve, send, archive, resolve threads) confirming first.
 *
 * - It runs at the root of this repository (no CLAUDE.md of its own): its commands are `node <repo>/src/cli/sessions.mjs ...`
 *   (an absolute path, so it does not depend on its folder).
 * - The reads of the CLI go as --allowedTools (they never ask); whatever acts goes through the panel's normal permission
 *   prompt, which is the second confirmation.
 * - It is never auto-accepted (automation/auto-accept.mjs and the manager refuse it) and its permission prompts are never
 *   answered through the panel's own CLI (cli/actions.mjs).
 * - Its id is kept in <data>/jarvis.json (jarvis-state.mjs). "Conversación nueva" ends the previous process, archives
 *   it and forgets it, but keeps its id among the former ones so it is still never auto-accepted.
 * The prompt, the title and the file format are upstream's.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setSessionMeta } from "../sessions/index.mjs";
import { formerIds, JARVIS_PROMPT_HEAD, jarvisSessionId, readJarvisFile, writeJarvisFile } from "./jarvis-state.mjs";

/** @typedef {Pick<import("../panel-cli/manager.mjs").PanelManager, "owns" | "state" | "message" | "create" | "sleep">} JarvisManager What Jarvis needs of the panel's session manager. */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const JARVIS_MODEL = { model: "sonnet", effort: "medium" };
export const TITLE = "Jarvis";

/** The CLI entry as Jarvis runs it: absolute, with forward slashes (quoted when the path has a space). */
const CLI_PATH = path.join(ROOT, "src", "cli", "sessions.mjs").replace(/\\/g, "/");
export const CLI = `node ${/\s/.test(CLI_PATH) ? `"${CLI_PATH}"` : CLI_PATH}`;
// Reads only: they never ask. Everything else (responder, enviar, archivar, hilo, nueva, derivar, terminar,
// vscode mostrar/reiniciar) goes through the panel's permission.
export const JARVIS_RULES = ["sesiones", "pendientes", "proyectos", "ficha", "choques", "vscode estado", "ayuda"]
  .map((o) => `Bash(${CLI} ${o}:*)`)
  .concat(["Read", "Grep", "Glob"]);

export function instructions() {
  return `${JARVIS_PROMPT_HEAD} de sesiones de Claude Code de esta persona. Ella te habla desde el PC o el celular; respóndele corto, en español, como en un chat.

Tu herramienta es la CLI del panel: \`${CLI} <orden> --json\` (\`${CLI} ayuda\` lista todo). Lo principal:
- Estado: \`sesiones --activas\`, \`pendientes\`, \`proyectos\`, \`ficha <proyecto>\`.
- Derivar trabajo: \`derivar "<texto>"\` muestra a qué proyecto, hilo o chat abierto va; \`derivar "<texto>" --lanzar [--opcion N | --todas]\` lo lanza o lo envía.
- Acciones: \`responder <id> --aprobar|--rechazar|--opcion "<etiqueta>" --expect <id del pedido>\`, \`enviar <id> "<texto>"\`, \`archivar <id>\`, \`hilo <proyecto> <hilo> --resuelto|--reabrir\`, \`terminar <id>\`, \`vscode mostrar\`.

Reglas:
1. No hagas tú el trabajo de un proyecto (no edites archivos ni repos, no investigues código): derívalo a su proyecto o chat con \`derivar\`.
2. Antes de algo que cambie el estado (lanzar, enviar, responder, aprobar, archivar, marcar, terminar, reiniciar), di en una línea qué vas a hacer y pide confirmación con AskUserQuestion, salvo que el mensaje ya lo pida de forma explícita. Antes de aprobar un permiso, lee qué pide con \`pendientes\` y pasa a \`responder\` el id de ese pedido con \`--expect\` (sin él la CLI no aprueba; si el pedido cambió, no se aprueba nada y lees el nuevo).
3. \`vscode reiniciar\` solo si la persona lo pide con esas palabras.
4. Cuando lances o escribas en un chat, termina con un enlace para ir: [Abrir chat](/?chat=<id completo>).
5. Si algo falla, di el motivo que devolvió la CLI y qué propones.`;
}

/**
 * The Jarvis session id if the manager still has it registered.
 * @param {JarvisManager} manager
 */
export function jarvisId(manager) {
  const id = jarvisSessionId();
  return id && manager.owns(id) ? id : null;
}

/** @param {JarvisManager} manager */
export function jarvisStatus(manager) {
  const id = jarvisId(manager);
  const st = id ? manager.state(id) : null;
  return { session_id: id, vivo: !!st?.vivo, estado: st?.estado ?? null, ...JARVIS_MODEL };
}

/**
 * Passes a message to Jarvis; when it does not exist, creates it with its instructions.
 * @param {JarvisManager} manager
 * @param {unknown} message
 */
export function talk(manager, message) {
  const t = String(message ?? "").trim();
  if (t.length < 2) return { ok: /** @type {const} */ (false), reason: "no_text" };
  const id = jarvisId(manager);
  if (id) return { ...manager.message(id, t), session_id: id, nueva: false };
  const r = manager.create({
    cwd: ROOT,
    prompt: `${instructions()}\n\n---\nPrimer mensaje:\n${t}`,
    ...JARVIS_MODEL,
    modo: "default",
    reglas: JARVIS_RULES,
  });
  const anteriores = formerIds(readJarvisFile());
  writeJarvisFile({
    session_id: r.session_id,
    creada: new Date().toISOString(),
    ...(anteriores.length ? { anteriores } : {}),
  });
  try {
    setSessionMeta(r.session_id, { custom_title: TITLE, pinned: true });
  } catch {
    /* the title is cosmetic */
  }
  return { ...r, nueva: true };
}

/**
 * New conversation: ends the previous process, archives it and forgets it (the next message creates another). The old
 * id goes into the former ids first, so no moment exists in which the still-running process is not seen as Jarvis.
 * @param {JarvisManager} manager
 */
export function resetJarvis(manager) {
  const id = jarvisId(manager);
  const kept = jarvisSessionId();
  const file = readJarvisFile();
  const anteriores = formerIds({ ...file, anteriores: [...formerIds(file), ...(kept ? [kept] : [])] });
  writeJarvisFile({
    session_id: null,
    anterior: id ?? null,
    ...(anteriores.length ? { anteriores } : {}),
    reiniciada: new Date().toISOString(),
  });
  if (id) {
    try {
      manager.sleep(id, { force: true }); // the old process must not go on running with Jarvis's instructions
    } catch {
      /* already asleep or released */
    }
    try {
      setSessionMeta(id, { archived: true, pinned: false });
    } catch {
      /* no meta */
    }
  }
  return { ok: /** @type {const} */ (true), anterior: id };
}
