/**
 * Small text and record helpers shared by the sessions modules: clip, transcript text
 * extraction, human-prompt filter, tool-call labels, path normalising, time helpers.
 * Pure functions; reads and writes nothing.
 */
import path from "node:path";

/** A session id: the UUID Claude Code names its registry files, transcripts and sessions with. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Size cap of a cache of small entries that would otherwise grow for the life of the process. */
export const CACHE_CAP = 2000;

/**
 * Evicts the oldest entries (insertion order) until `map` holds at most `max`.
 * @template K, V
 * @param {Map<K, V>} map
 * @param {number} max
 */
export function capMap(map, max) {
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/**
 * Sets `key` as the newest entry of `map` (a re-set entry moves to the end) and caps the map.
 * @template K, V
 * @param {Map<K, V>} map
 * @param {K} key
 * @param {V} value
 * @param {number} [max]
 */
export function setCapped(map, key, value, max = CACHE_CAP) {
  map.delete(key);
  map.set(key, value);
  capMap(map, max);
}

/**
 * Decodes the part of a chunk read at an arbitrary byte offset that holds whole UTF-8 characters: continuation bytes
 * at the start of a chunk that is not the first, and an incomplete character at the end of one that is not the last,
 * are left out (the next, overlapping read covers them).
 * @param {Buffer} buf
 * @param {{ first: boolean, last: boolean }} edges whether the chunk starts at the file start / ends at the file end
 * @returns {string}
 */
export function utf8Window(buf, { first, last }) {
  let s = 0;
  let e = buf.length;
  if (!first) while (s < e && ((buf[s] ?? 0) & 0xc0) === 0x80) s++;
  if (!last) {
    let i = e - 1;
    while (i > s && ((buf[i] ?? 0) & 0xc0) === 0x80 && e - i < 4) i--;
    const b = buf[i] ?? 0;
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    if (i >= s && need > e - i) e = i;
  }
  return buf.toString("utf8", s, e);
}

/**
 * The input of a tool call in a transcript; each tool sends its own subset of these keys.
 * @typedef {object} ToolInput
 * @property {string} [description]
 * @property {string} [file_path]
 * @property {string} [notebook_path]
 * @property {string} [pattern]
 * @property {string} [skill]
 * @property {string} [command]
 * @property {string} [prompt]
 * @property {string} [url]
 * @property {string} [content] what a Write call writes
 * @property {string} [new_source] what a NotebookEdit call writes
 * @property {string} [old_string]
 * @property {string} [new_string]
 * @property {{ old_string?: string, new_string?: string }[]} [edits] the edits of a MultiEdit call
 * @property {string} [plan] the plan of an ExitPlanMode call
 * @property {{content?: string, activeForm?: string, status?: string}[]} [todos]
 * @property {{ question?: string, header?: string, multiSelect?: boolean,
 *   options?: { label?: string, description?: string }[] }[]} [questions] the questions of an AskUserQuestion call
 */

/**
 * One block of a message's content: text, a tool call (`tool_use`) or a tool result (`tool_result`).
 * @typedef {object} ContentBlock
 * @property {string} [type]
 * @property {string} [text]
 * @property {string} [id] the id of a `tool_use` block
 * @property {string} [name] the tool of a `tool_use` block
 * @property {string} [tool_use_id] the call a `tool_result` block answers
 * @property {ToolInput} [input]
 */

/**
 * One line of a transcript (.jsonl). Every key is optional: lines come from the Claude Code file, which may add or
 * drop fields, and a half-written line is dropped before it gets here.
 * @typedef {object} TranscriptRecord
 * @property {string} [type] user, assistant, ai-title, custom-title, last-prompt...
 * @property {string} [timestamp] ISO time
 * @property {string} [cwd]
 * @property {string} [gitBranch]
 * @property {boolean} [isSidechain]
 * @property {boolean} [isMeta]
 * @property {string} [aiTitle]
 * @property {string} [customTitle]
 * @property {string} [lastPrompt]
 * @property {{content?: string | ContentBlock[], model?: string,
 *   usage?: {input_tokens?: number, cache_read_input_tokens?: number, cache_creation_input_tokens?: number}}} [message]
 */

export const nowIso = () => new Date().toISOString();

const pad2 = (/** @type {number} */ n) => String(n).padStart(2, "0");
/** The machine's local calendar day of `d` as YYYY-MM-DD (not the UTC day of `toISOString`). */
export const localDay = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** The machine's local month of `d` as YYYY-MM. */
export const localMonth = (d = new Date()) => localDay(d).slice(0, 7);
/**
 * The local calendar day of an ISO time as YYYY-MM-DD; "" when it is not a date. A date without a time (YYYY-MM-DD) is
 * a calendar day already and is kept as it is, so the zone never shifts it.
 * @param {unknown} iso
 */
export function localDayOf(iso) {
  const s = String(iso ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return s && !Number.isNaN(d.getTime()) ? localDay(d) : "";
}
/** The local month of an ISO time as YYYY-MM; "" when it is not a date. @param {unknown} iso */
export const localMonthOf = (iso) => localDayOf(iso).slice(0, 7);
/** The machine's local date and time of `d` as YYYY-MM-DD HH:MM. */
export const localMinute = (d = new Date()) => `${localDay(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/**
 * The text of a message content (a string, or the text blocks of a block list).
 * @param {string | ContentBlock[] | undefined} content
 * @returns {string}
 */
export function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c?.type === "text")
    .map((c) => c.text ?? "")
    .join("\n");
}

/**
 * Pedido escrito por la persona (descarta notificaciones, resultados de tools y avisos del sistema).
 * @param {TranscriptRecord} rec
 * @returns {string | null}
 */
export function humanPrompt(rec) {
  if (rec.type !== "user" || rec.isSidechain || rec.isMeta) return null;
  const content = rec.message?.content;
  if (Array.isArray(content) && content.some((c) => c?.type === "tool_result")) return null;
  let t = textOf(content);
  t = t
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "")
    .replace(/<\/?pasted_content[^>]*>/g, "")
    .trim();
  if (
    !t ||
    t.startsWith("<task-notification") ||
    t.startsWith("<local-command") ||
    t.startsWith("<command-") ||
    t.startsWith("[Request interrupted")
  )
    return null;
  return t;
}

/**
 * One-line version of `s` cut to `n` characters; empty input comes back as null (or "").
 * @param {string | null | undefined} s
 * @param {number} [n]
 * @returns {string | null}
 */
export function clip(s, n = 280) {
  if (!s) return s ?? null;
  const one = String(s).replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/**
 * Descripcion corta de una llamada a herramienta: "Edit server.mjs", "Bash: Run tests"...
 * @param {ContentBlock} c a `tool_use` block
 * @returns {string | null}
 */
export function actionLabel(c) {
  const i = c.input ?? {};
  const base = (/** @type {string} */ p) => String(p).split(/[\\/]/).pop() ?? "";
  if (i.description) return clip(i.description, 90);
  if (i.file_path) return base(i.file_path);
  if (i.notebook_path) return base(i.notebook_path);
  if (i.pattern) return clip(`"${i.pattern}"`, 60);
  if (i.skill) return `/${i.skill}`;
  if (i.command) return clip(i.command, 70);
  if (i.prompt) return clip(i.prompt, 70);
  return "";
}
/** @param {string} p */
export const normPath = (p) => path.resolve(p.replace(/^\/([a-z])\//i, "$1:/")).toLowerCase();

/** @param {string | null | undefined} iso */
export const ms = (iso) => (iso ? Date.parse(iso) : 0);
