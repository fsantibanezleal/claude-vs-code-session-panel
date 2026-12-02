/**
 * The id of the Jarvis session, kept in <data>/jarvis.json (upstream feat/jefe 168db17), and the ids of its former
 * conversations. A leaf module (no panel imports besides the config and the session rows) so that the auto-accept
 * rules, the routes and the CLI can all ask "is this Jarvis?" without importing the Jarvis session itself.
 *
 * Safety rules (port review F2):
 *   - "Conversación nueva" forgets the current id but the old process keeps the Jarvis instructions, so the former ids
 *     stay in `anteriores` (bounded to FORMER_MAX, newest last) and every guard still treats them as Jarvis.
 *   - While jarvis.json exists but cannot be read, the state is UNKNOWN. Unknown never means "no Jarvis": a panel
 *     session whose first prompt is the Jarvis prompt (JARVIS_PROMPT_HEAD) is treated as Jarvis, so it is never
 *     auto-accepted. Any other session is not affected. A file that does not exist is a known state (no Jarvis yet).
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../config.mjs";
import { sessionRow } from "../sessions/collect.mjs";

/**
 * jarvis.json as upstream writes it, plus `anteriores` (the former ids, which upstream does not keep).
 * @typedef {{ session_id?: string | null, creada?: string, anterior?: string | null, anteriores?: string[], reiniciada?: string }} JarvisFile
 */

const STATE_FILE = path.join(DATA_DIR, "jarvis.json");
/** The first words of the Jarvis prompt (jarvis.mjs instructions()); a session that began with them ran as Jarvis. */
export const JARVIS_PROMPT_HEAD = "Eres Jarvis: el asistente que maneja el panel";
/** How many former Jarvis ids jarvis.json keeps. */
export const FORMER_MAX = 20;

/**
 * jarvis.json and whether it could be read. A missing file is readable and empty (no Jarvis was ever created here);
 * a file that exists but cannot be read or parsed is not readable.
 * @returns {{ file: JarvisFile, readable: boolean }}
 */
export function readJarvisState() {
  let text;
  try {
    text = fs.readFileSync(STATE_FILE, "utf8");
  } catch (e) {
    return { file: {}, readable: /** @type {{ code?: string }} */ (e)?.code === "ENOENT" };
  }
  try {
    const x = JSON.parse(text);
    if (x && typeof x === "object" && !Array.isArray(x)) return { file: x, readable: true };
  } catch {
    /* falls to unreadable */
  }
  return { file: {}, readable: false };
}

/** @returns {JarvisFile} */
export const readJarvisFile = () => readJarvisState().file;

/** @param {JarvisFile} x */
export function writeJarvisFile(x) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(x, null, 1), "utf8");
}

/** The id kept in jarvis.json (whether or not the manager still knows it), lower case; null when there is none. */
export function jarvisSessionId() {
  const id = readJarvisFile().session_id;
  return typeof id === "string" && id ? id.toLowerCase() : null;
}

/**
 * The former Jarvis ids of a jarvis.json, lower case, oldest first, at most FORMER_MAX.
 * @param {JarvisFile} file
 * @returns {string[]}
 */
export function formerIds(file) {
  const list = Array.isArray(file.anteriores) ? file.anteriores : [];
  const all = [...list, file.anterior].filter((x) => typeof x === "string" && x).map((x) => String(x).toLowerCase());
  return [...new Set(all)].slice(-FORMER_MAX);
}

/**
 * Whether the first prompt of a session is the Jarvis prompt (false when the session cannot be found).
 * @param {string} sid
 */
function ranJarvisPrompt(sid) {
  try {
    return String(sessionRow(sid)?.first_prompt ?? "").startsWith(JARVIS_PROMPT_HEAD);
  } catch {
    return false;
  }
}

/**
 * Whether this session is, or ever was, the Jarvis one (see the rules at the top: former ids count, and an unreadable
 * jarvis.json counts every session that ran the Jarvis prompt).
 * @param {unknown} sid
 */
export function isJarvisSession(sid) {
  const s = String(sid ?? "").toLowerCase();
  if (!s) return false;
  const { file, readable } = readJarvisState();
  if (!readable) return ranJarvisPrompt(s);
  const current = typeof file.session_id === "string" ? file.session_id.toLowerCase() : "";
  return (!!current && current === s) || formerIds(file).includes(s);
}
