/**
 * The id of the Jarvis session, kept in <data>/jarvis.json (upstream feat/jefe 168db17). A leaf module (no panel
 * imports besides the config) so that the auto-accept rules, the routes and the CLI can all ask "is this Jarvis?"
 * without importing the Jarvis session itself.
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../config.mjs";

/** @typedef {{ session_id?: string | null, creada?: string, anterior?: string | null, reiniciada?: string }} JarvisFile jarvis.json, exactly as upstream writes it. */

const STATE_FILE = path.join(DATA_DIR, "jarvis.json");

/** @returns {JarvisFile} */
export function readJarvisFile() {
  try {
    const x = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return x && typeof x === "object" && !Array.isArray(x) ? x : {};
  } catch {
    return {};
  }
}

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
 * Whether this session is the Jarvis one.
 * @param {unknown} sid
 */
export function isJarvisSession(sid) {
  const j = jarvisSessionId();
  return !!j && String(sid ?? "").toLowerCase() === j;
}
