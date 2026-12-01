/**
 * Transcripts (~/.claude/projects/<slug>/<sessionId>.jsonl): locate, head and tail slice
 * reads, summary extraction (cached by size and mtime) and the incremental whole-file scan
 * of written files. Read only. Owns the transcript cache (trCache) and the write-scan cache (writeScan).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLAUDE_HOME, DEPRIORITIZED_REPOS } from "../config.mjs";
import { actionLabel, clip, humanPrompt, normPath, setCapped, textOf, UUID_RE, utf8Window } from "./text.mjs";
import { reposIn, roots } from "./workspace.mjs";

/** @typedef {import("./text.mjs").TranscriptRecord} TranscriptRecord */

const HEAD_BYTES = 256 * 1024;
export const TAIL_BYTES = 768 * 1024;

/**
 * A file the session wrote or edited, or one the assistant mentioned (`mention`).
 * @typedef {object} WrittenFile
 * @property {string} path
 * @property {string} op creado | editado | mencionado
 * @property {string | null} [at] ISO time of the last write
 * @property {boolean} [mention]
 */

/**
 * A pull request cited in the conversation.
 * @typedef {object} CitedPr
 * @property {"ado" | "github"} provider
 * @property {string} [org] Azure DevOps organization URL
 * @property {string} repo
 * @property {number} id
 * @property {string} [url]
 */

/**
 * What the monitor takes from a transcript (summarizeTranscript). Keys after `model` appear when the transcript
 * has the data, except the ones every summary ends with (todos, edited_files, written, work_items, prs, asks_question).
 * @typedef {object} TranscriptSummary
 * @property {string} transcript_path
 * @property {string} transcript_mtime ISO time
 * @property {number} size_mb
 * @property {string | null} title
 * @property {string | null} first_prompt
 * @property {string | null} last_prompt
 * @property {string | null} last_response
 * @property {string | null} last_activity ISO time
 * @property {string | null} cwd
 * @property {string | null} git_branch
 * @property {string[]} repos
 * @property {string | null} model
 * @property {string} [custom_title]
 * @property {string | null} [pending_question]
 * @property {boolean} [ends_with_tool]
 * @property {string} [last_prompt_live] only while the scan runs
 * @property {string} [last_assistant_at]
 * @property {number} [context_tokens]
 * @property {number} [context_pct]
 * @property {{ tool: string | undefined, label: string | null, at: string | null }} [last_action]
 * @property {{ text: string | null, status: string | undefined }[]} todos
 * @property {boolean} asks_question
 * @property {{ file: string, at: string | null }[]} edited_files
 * @property {WrittenFile[]} written
 * @property {number[]} work_items
 * @property {CitedPr[]} prs
 */

/**
 * @param {string} file
 * @param {number} start
 * @param {number} length
 * @returns {string}
 */
export function readSlice(file, start, length) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The JSON lines of a text, skipping empty and cut ones.
 * @param {string} text
 * @param {{ dropFirst?: boolean, dropLast?: boolean }} [opts]
 * @returns {TranscriptRecord[]}
 */
export function parseLines(text, { dropFirst = false, dropLast = false } = {}) {
  const lines = text.split("\n");
  if (dropFirst) lines.shift();
  if (dropLast) lines.pop();
  /** @type {TranscriptRecord[]} */
  const out = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      /* linea cortada */
    }
  }
  return out;
}

const AB_RE = /\bAB#(\d{4,7})\b/g;
// Pull requests citados en la conversacion: Azure DevOps (con su organizacion) y GitHub.
const PR_RE = /https:\/\/dev\.azure\.com\/([\w-]+)\/[^\s)"'`]+?\/_git\/([^\s/)"'`]+)\/pullrequest\/(\d+)/g;
const GH_PR_RE = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
// Enlace markdown a un archivo local, o ruta entre backticks, con extension de documento.
const MENTION_RE =
  /\]\((?!https?:|vscode:|#)([^)\s]+\.(?:html?|md|pdf|pptx|xlsx|docx|svg|png))\)|`([^`\s]+\.(?:html?|md|pdf|pptx|xlsx|docx|svg|png))`/gi;

/** @type {Map<string, { key: string, info: TranscriptSummary }>} */
const trCache = new Map();

/**
 * Igual que readTranscript, pero reutiliza el resultado si el archivo no cambio (el panel consulta cada pocos segundos).
 * @param {string} file
 * @returns {TranscriptSummary | null} null when the file cannot be read
 */
export function summarizeTranscript(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  // Las raices aprendidas cambian que repos se reconocen: la cache se invalida si aparece una nueva.
  const key = `${st.size}:${st.mtimeMs}:${roots().length}`;
  const hit = trCache.get(file);
  if (hit && hit.key === key) {
    setCapped(trCache, file, hit);
    return hit.info;
  }
  const info = readTranscript(file, st);
  setCapped(trCache, file, { key, info });
  return info;
}

/**
 * Lee cabeza y cola de un transcript y extrae lo necesario para el monitor.
 * @param {string} file
 * @param {fs.Stats} st
 * @returns {TranscriptSummary}
 */
function readTranscript(file, st) {
  const size = st.size;
  const head = parseLines(readSlice(file, 0, Math.min(size, HEAD_BYTES)), { dropLast: size > HEAD_BYTES });
  const tailStart = Math.max(0, size - TAIL_BYTES);
  const tail =
    size <= HEAD_BYTES ? head : parseLines(readSlice(file, tailStart, size - tailStart), { dropFirst: tailStart > 0 });

  /** @type {TranscriptSummary} */
  const info = {
    transcript_path: file,
    transcript_mtime: st.mtime.toISOString(),
    size_mb: Math.round((size / 1048576) * 10) / 10,
    title: null,
    first_prompt: null,
    last_prompt: null,
    last_response: null,
    last_activity: null,
    cwd: null,
    git_branch: null,
    repos: [],
    model: null,
    todos: [],
    asks_question: false,
    edited_files: [],
    written: [],
    work_items: [],
    prs: [],
  };

  for (const r of head) {
    const p = humanPrompt(r);
    if (p) {
      info.first_prompt = p;
      break;
    }
  }
  /** @type {Map<string, number>} */
  const repoCount = new Map();
  /** @type {Map<string, string | null>} archivo -> ultima vez que esta sesion lo edito */
  const edited = new Map();
  /** @type {Map<string, WrittenFile>} archivo (normalizado) -> { path, op, at }: base de "archivos generados" */
  const written = new Map();
  /** @type {Set<number>} */
  const workItems = new Set();
  /** @type {Map<string, CitedPr>} url -> { repo, id } */
  const prs = new Map();
  for (const r of tail) {
    if (r.type === "user" || r.type === "assistant") {
      const raw = textOf(r.message?.content);
      for (const m of raw.matchAll(AB_RE)) workItems.add(Number(m[1]));
      for (const m of raw.matchAll(PR_RE))
        prs.set(m[0], {
          provider: "ado",
          org: `https://dev.azure.com/${m[1]}`,
          repo: decodeURIComponent(m[2]),
          id: Number(m[3]),
        });
      for (const m of raw.matchAll(GH_PR_RE)) prs.set(m[0], { provider: "github", repo: m[1], id: Number(m[2]) });
    }
    if (r.type === "ai-title" && r.aiTitle) info.title = r.aiTitle;
    else if (r.type === "custom-title" && r.customTitle) info.custom_title = r.customTitle;
    else if (r.type === "last-prompt" && r.lastPrompt) info.last_prompt = r.lastPrompt;
    if (r.timestamp && (r.type === "user" || r.type === "assistant")) info.last_activity = r.timestamp;
    if (r.cwd) info.cwd = r.cwd;
    if (r.gitBranch) info.git_branch = r.gitBranch;
    if (r.type === "user" && !r.isSidechain) {
      info.pending_question = null;
      info.ends_with_tool = false;
      const p = humanPrompt(r);
      if (p) info.last_prompt_live = p;
    }
    if (r.type === "assistant" && !r.isSidechain) {
      const content = r.message?.content ?? [];
      if (r.timestamp) info.last_assistant_at = r.timestamp;
      if (r.message?.model) info.model = r.message.model;
      const u = r.message?.usage;
      if (u) {
        // Lo que ocupa la conversacion en la ventana de contexto en la ultima llamada.
        info.context_tokens =
          (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      }
      const t = textOf(content).trim();
      if (t) info.last_response = t;
      // Archivos que Claude menciona al responder ([x](ruta.html) o `ruta.md`): asi entran tambien los
      // generados por scripts (archify, pptx...) y no solo los escritos con Write. Se validan en assetsOf.
      for (const m of t.matchAll(MENTION_RE)) {
        const raw = (m[1] ?? m[2]).replace(/#.*$/, "");
        const abs = path.isAbsolute(raw) ? raw : path.resolve(r.cwd ?? info.cwd ?? os.homedir(), raw);
        const key = normPath(abs);
        if (!written.has(key))
          written.set(key, { path: abs, op: "mencionado", at: r.timestamp ?? null, mention: true });
      }
      info.ends_with_tool = Array.isArray(content) && content.some((c) => c?.type === "tool_use");
      if (Array.isArray(content) && content.some((c) => c?.type === "tool_use" && c.name === "AskUserQuestion")) {
        const q = content.find((c) => c?.name === "AskUserQuestion")?.input?.questions?.[0]?.question;
        info.pending_question = q ?? "Te hizo una pregunta con opciones";
      }
      for (const c of Array.isArray(content) ? content : []) {
        if (c?.type !== "tool_use") continue;
        info.last_action = { tool: c.name, label: actionLabel(c), at: r.timestamp ?? null };
        if (c.name === "TodoWrite" && Array.isArray(c.input?.todos)) {
          info.todos = c.input.todos.map((t) => ({ text: clip(t.content ?? t.activeForm, 160), status: t.status }));
        }
        const fp = c.input?.file_path ?? c.input?.notebook_path;
        // Los archivos temporales (scratchpad, %TEMP%) no son del proyecto: ni se listan ni generan conflictos.
        if (
          c.name &&
          EDIT_TOOLS.has(c.name) &&
          typeof fp === "string" &&
          !/[\\/](temp|tmp|scratchpad)[\\/]/i.test(fp)
        ) {
          const key = normPath(fp);
          edited.set(key, r.timestamp ?? null);
          // "creado" si la sesion lo escribio con Write antes que nada; si no, "editado".
          const op = written.get(key)?.op ?? (c.name === "Write" ? "creado" : "editado");
          written.set(key, { path: fp.replace(/^\/([a-z])\//i, "$1:/"), op, at: r.timestamp ?? null });
        }
        for (const name of reposIn(JSON.stringify(c.input ?? {}))) repoCount.set(name, (repoCount.get(name) ?? 0) + 1);
      }
    }
  }
  if (info.custom_title) info.title = info.custom_title;
  // "¿...?" al final de la ultima respuesta: Claude te pregunto algo, no solo termino.
  const tailText = (info.last_response ?? "").replace(/[\s*_`>)\]]+$/g, "");
  // Mira solo el ultimo parrafo: "¿Lo subo?" al cierre, no una pregunta citada al medio.
  const lastPara = tailText.split(/\n\s*\n/).pop() ?? "";
  info.asks_question = !!info.pending_question || /[?？]$/.test(tailText) || /¿[^?]{3,200}\?/.test(lastPara);
  info.last_prompt = info.last_prompt_live ?? info.last_prompt;
  delete info.last_prompt_live;
  // Repos de control (config.deprioritizedRepos): casi todo pasa por ahi, asi que van al final.
  const peso = (/** @type {[string, number]} */ [n, c]) => (DEPRIORITIZED_REPOS.has(n.toLowerCase()) ? c / 1000 : c);
  info.repos = [...repoCount.entries()]
    .sort((a, b) => peso(b) - peso(a))
    .slice(0, 3)
    .map(([n]) => n);
  info.todos = info.todos ?? [];
  info.edited_files = [...edited.entries()].map(([file, at]) => ({ file, at }));
  info.written = [...written.values()];
  info.work_items = [...workItems].filter((n) => n > 1000).slice(-6);
  info.prs = [...prs.entries()].map(([url, p]) => ({ url, ...p })).slice(-4);
  if (info.context_tokens) {
    // Sin dato del modelo: si ya paso de 200k, la sesion corre con ventana de 1M.
    const windowTokens = /\[1m\]/i.test(info.model ?? "") || info.context_tokens > 200_000 ? 1_000_000 : 200_000;
    info.context_pct = Math.min(100, Math.round((info.context_tokens / windowTokens) * 100));
  }
  return info;
}

/** @param {string} cwd */
export function projectSlug(cwd) {
  return path.resolve(cwd).replace(/[^A-Za-z0-9]/g, "-");
}

/**
 * Ubica el transcript de una sesion (por cwd y, si no, buscando en todos los proyectos).
 * @param {string} sessionId
 * @param {string | null | undefined} cwd
 * @param {string | null | undefined} hint a known path, used when it exists
 * @returns {string | null}
 */
export function findTranscript(sessionId, cwd, hint) {
  if (hint && fs.existsSync(hint)) return hint;
  const base = path.join(CLAUDE_HOME, "projects");
  if (cwd) {
    for (const slug of [projectSlug(cwd), projectSlug(cwd).toLowerCase()]) {
      const p = path.join(base, slug, `${sessionId}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
  }
  try {
    for (const d of fs.readdirSync(base)) {
      const p = path.join(base, d, `${sessionId}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
  } catch {
    /* sin proyectos */
  }
  return null;
}

/**
 * Transcripts modified in the last `hours` hours.
 * @param {number} hours
 * @returns {{ sessionId: string, path: string }[]}
 */
export function recentTranscripts(hours) {
  const base = path.join(CLAUDE_HOME, "projects");
  const limit = Date.now() - hours * 3600e3;
  /** @type {{ sessionId: string, path: string }[]} */
  const out = [];
  /** @type {string[]} */
  let dirs = [];
  try {
    dirs = fs.readdirSync(base);
  } catch {
    return out;
  }
  for (const d of dirs) {
    if (d.includes("AppData-Local-Temp") || d.includes("scratch")) continue;
    let files = [];
    try {
      files = fs.readdirSync(path.join(base, d));
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      const sessionId = f.slice(0, -6).toLowerCase();
      if (!UUID_RE.test(sessionId)) continue;
      const p = path.join(base, d, f);
      try {
        if (fs.statSync(p).mtimeMs >= limit) out.push({ sessionId, path: p });
      } catch {}
    }
  }
  return out;
}

const FIRST_EVENT_BYTES = 256 * 1024;
/** @type {Map<string, { size: number, at: number | null }>} */
const firstEvent = new Map();
/**
 * Time (ms) of the earliest timestamped record in the head of a transcript, or null when the head has none. A
 * transcript only grows, so the value is kept until the file shrinks (rewritten). A resumed session copies the old
 * records with their own timestamps, so this is never later than the first event the file holds.
 * @param {string} file
 * @returns {number | null}
 */
export function firstEventAt(file) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return null;
  }
  const hit = firstEvent.get(file);
  if (hit && size >= hit.size && hit.at !== null) {
    setCapped(firstEvent, file, hit);
    return hit.at;
  }
  /** @type {number | null} */
  let at = null;
  const head = readSlice(file, 0, Math.min(size, FIRST_EVENT_BYTES));
  for (const r of parseLines(head, { dropLast: size > FIRST_EVENT_BYTES })) {
    const t = Date.parse(r?.timestamp ?? "");
    if (Number.isFinite(t) && (at === null || t < at)) at = t;
  }
  setCapped(firstEvent, file, { size, at });
  return at;
}

/** Entries of each cache, for the cap tests. */
export const cacheSizes = () => ({ trCache: trCache.size, writeScan: writeScan.size, firstEvent: firstEvent.size });

// ---------- Archivos generados ----------
/**
 * Escrituras de archivos en TODO el transcript (no solo en la cola), por regex sobre el texto crudo.
 * Incremental: recuerda hasta donde leyo y la proxima vez solo procesa lo agregado.
 */
const WRITE_RE =
  /"name":"(Write|Edit|MultiEdit|NotebookEdit)","input":\{"(?:file_path|notebook_path)":"((?:[^"\\]|\\.)+)"/g;
/** @type {Map<string, { offset: number, map: Map<string, WrittenFile> }>} transcript -> { offset, map: Map(norm -> { path, op }) } */
const writeScan = new Map();

/**
 * Files written or edited anywhere in a transcript (incremental).
 * @param {string} file
 * @returns {WrittenFile[]}
 */
export function scanWrites(file) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return [];
  }
  let st = writeScan.get(file);
  if (!st || size < st.offset) st = { offset: 0, map: new Map() };
  if (size > st.offset) {
    const start = Math.max(0, st.offset - 4096); // solape por si un registro quedo cortado
    const fd = fs.openSync(file, "r");
    try {
      const CHUNK = 8 * 1048576;
      for (let pos = start; pos < size; pos += CHUNK - 4096) {
        const len = Math.min(CHUNK, size - pos);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, pos);
        for (const m of utf8Window(buf, { first: pos === 0, last: pos + len >= size }).matchAll(WRITE_RE)) {
          let fp;
          try {
            fp = JSON.parse(`"${m[2]}"`);
          } catch {
            continue;
          }
          if (/[\\/](temp|tmp|scratchpad)[\\/]/i.test(fp)) continue;
          const key = normPath(fp);
          if (!st.map.has(key))
            st.map.set(key, { path: fp.replace(/^\/([a-z])\//i, "$1:/"), op: m[1] === "Write" ? "creado" : "editado" });
        }
        if (pos + len >= size) break;
      }
    } finally {
      fs.closeSync(fd);
    }
    st.offset = size;
  }
  setCapped(writeScan, file, st);
  return [...st.map.values()];
}
