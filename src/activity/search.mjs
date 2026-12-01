/**
 * Busqueda de texto en todas las conversaciones (transcripts completos, no solo la cola).
 *
 * Busca en tus pedidos y en las respuestas de Claude (no en salidas de herramientas). Todas las
 * palabras deben aparecer en el mismo mensaje, sin importar mayusculas ni tildes.
 */
import fs from "node:fs";
import path from "node:path";
import { CLAUDE_HOME, openUrl, summarizeTranscript } from "../sessions/index.mjs";

/** @typedef {{ type?: string, isSidechain?: boolean, timestamp?: string, message?: { content?: unknown } }} TranscriptRecord The fields of a transcript line read here. */
/** @typedef {{ role: string, at: string | null, snippet: string }} SearchHit One matching message ("tú" or "claude"). */
/** @typedef {{ session_id: string, title: string, repos: string[], last_activity: string | null, open_url: string, total: number, hits: SearchHit[] }} SearchResult The matches of one conversation. */
/** @typedef {{ q: string, terms: string[], days: number, scanned: number, read: number, truncated: boolean, ms: number, results: SearchResult[] }} SearchResponse GET /api/buscar. */

/** @param {string} s */
const fold = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/** @param {string} s */
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Regex tolerante a tildes: "umbral" tambien encuentra "úmbral"; "accion" encuentra "acción".
/** @type {Record<string, string>} */
const ACCENTS = { a: "[aáàä]", e: "[eéèë]", i: "[iíìï]", o: "[oóòö]", u: "[uúùü]", n: "[nñ]" };
/** @param {string} t */
const termRe = (t) =>
  new RegExp(
    escRe(t).replace(/[aeioun]/g, (c) => ACCENTS[c]),
    "i",
  );

/**
 * @param {TranscriptRecord} rec
 * @returns {string}
 */
function textOf(rec) {
  const c = rec.message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  if (rec.type === "user" && c.some((x) => x?.type === "tool_result")) return "";
  return c
    .filter((x) => x?.type === "text")
    .map((x) => x.text)
    .join("\n");
}
/** @param {string} t */
const cleanUser = (t) =>
  t
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "")
    .replace(/<\/?pasted_content[^>]*>/g, "")
    .trim();

/**
 * @param {string} text
 * @param {RegExp} re
 */
function snippet(text, re) {
  const one = text.replace(/\s+/g, " ");
  const m = re.exec(one);
  const at = m ? m.index : 0;
  const from = Math.max(0, at - 110);
  return (from > 0 ? "…" : "") + one.slice(from, at + 190) + (at + 190 < one.length ? "…" : "");
}

/**
 * Searches the transcripts of the last `days` days, newest first. Asynchronous: every file is read with
 * fs.promises, so the server keeps answering while a search runs, and the deadline is checked before every file
 * (review D3.2, 2026-11-30: it read every transcript synchronously and only checked its time limit after a hit).
 * Returns { q, terms, days, scanned, read, truncated, ms, results }; truncated = it stopped at the deadline or at
 * `limit` hits before reading every file.
 * @param {string} q
 * @param {{ days?: number, limit?: number, perSession?: number, deadlineMs?: number }} [opts]
 * @returns {Promise<SearchResponse>}
 */
export async function searchTranscripts(q, { days = 14, limit = 80, perSession = 6, deadlineMs = 8000 } = {}) {
  const terms = fold(String(q ?? ""))
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 6);
  if (!terms.length) return { q, terms, days, results: [], scanned: 0, read: 0, truncated: false, ms: 0 };
  const res = terms.map(termRe);
  const since = Date.now() - days * 864e5;
  const base = path.join(CLAUDE_HOME, "projects");
  /** @type {{ p: string, mtime: number }[]} */
  const files = [];
  /** @type {string[]} */
  let dirs = [];
  try {
    dirs = fs.readdirSync(base);
  } catch {
    /* no transcripts folder yet: nothing to search */
  }
  for (const d of dirs) {
    if (/AppData-Local-Temp|scratch/i.test(d)) continue;
    /** @type {string[]} */
    let names = [];
    try {
      names = fs.readdirSync(path.join(base, d));
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const p = path.join(base, d, n);
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs >= since) files.push({ p, mtime: st.mtimeMs });
      } catch {}
    }
  }
  const started = Date.now();
  /** @type {SearchResult[]} */
  const results = [];
  let read = 0;
  let truncated = false;
  for (const f of files.sort((a, b) => b.mtime - a.mtime)) {
    if (Date.now() - started >= deadlineMs) {
      truncated = true;
      break;
    }
    /** @type {string} */
    let raw;
    try {
      raw = await fs.promises.readFile(f.p, "utf8");
    } catch {
      continue;
    }
    read++;
    if (!res.every((re) => re.test(raw))) continue; // descarte rapido del archivo completo
    const sessionId = path.basename(f.p, ".jsonl");
    /** @type {SearchHit[]} */
    const hits = [];
    for (const line of raw.split("\n")) {
      if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
      if (!res.every((re) => re.test(line))) continue;
      /** @type {TranscriptRecord} */
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (rec.isSidechain || (rec.type !== "user" && rec.type !== "assistant")) continue;
      let text = textOf(rec);
      if (rec.type === "user") text = cleanUser(text);
      if (!text || !res.every((re) => re.test(text))) continue;
      hits.push({
        role: rec.type === "user" ? "tú" : "claude",
        at: rec.timestamp ?? null,
        snippet: snippet(text, res[0]),
      });
    }
    if (!hits.length) continue;
    const tr = summarizeTranscript(f.p);
    hits.sort((a, b) => Date.parse(b.at ?? "0") - Date.parse(a.at ?? "0"));
    results.push({
      session_id: sessionId,
      title: tr?.title ?? tr?.first_prompt?.slice(0, 70) ?? sessionId.slice(0, 8),
      repos: tr?.repos ?? [],
      last_activity: tr?.last_activity ?? null,
      open_url: openUrl(sessionId),
      total: hits.length,
      hits: hits.slice(0, perSession),
    });
    if (results.reduce((n, r) => n + r.hits.length, 0) >= limit) {
      truncated = read < files.length;
      break;
    }
  }
  return { q, terms, days, scanned: files.length, read, truncated, ms: Date.now() - started, results };
}
