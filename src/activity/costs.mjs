/**
 * Cost and cache: what spends most in Claude Code is the cache (reading the context on every call and writing it
 * again when it expires). This module gives:
 *   cacheState(row)     per session: whether the cache is still valid, what coming back costs and what each message costs.
 *   analyzeMonth(month) the whole month: which category the cost goes to, how much was lost to re-caching after pauses,
 *                       cost by context size and the most expensive sessions.
 * Costs are USD equivalent to API prices (activity.mjs priceOf); with a subscription it is not what is paid, but the
 * plan's limits follow the same weight.
 *
 * Assumptions (measured in the transcripts of 2026-11):
 *   - Claude Code's cache lasts 1 h from the last call (ephemeral_1h writes); config cacheTtlMinutes.
 *   - One message of yours triggers about 10 calls, and the total cost of a call is about 2 times its cache read (writes
 *     of the growing context plus output). So "each message costs" is about context x read x 20
 *     (Opus 5.5, 272k average context: estimated US$ 1.09, measured US$ 1.18 per message).
 * The JSON field names (vigente, min_restantes, categorias, ...) are what the page reads: they stay as upstream wrote them.
 */
import fs from "node:fs";
import path from "node:path";
import { CACHE_TTL_MIN, CLAUDE_HOME } from "../config.mjs";
import { summarizeTranscript } from "../sessions/index.mjs";
import { localDayOf, localMonthOf, setCapped } from "../sessions/text.mjs";
import { costOf, priceOf, scanEvents } from "./activity.mjs";

export const CALLS_PER_MESSAGE = 10;
export const CALL_FACTOR = 2;
export const CTX_YELLOW = 250_000;
export const CTX_RED = 400_000;
export const CTX_FOLLOW = 150_000; // with the cache expired, from here on it pays to follow from the card
export const START_COST_USD = 0.5; // measured: a new session from the card starts at about US$ 0.50
const MONTH_CACHE_CAP = 24;
const MONTH_TTL_MS = 120_000;
/** @param {number} x */
const r2 = (x) => Math.round(x * 100) / 100;
/** @param {string | null | undefined} iso */
const toMs = (iso) => Date.parse(iso ?? "0") || 0;

/**
 * The fields of a session row that the cache state reads (an item of GET /api/sesiones).
 * @typedef {object} CacheRow
 * @property {number | null} [context_tokens]
 * @property {string} [state]
 * @property {string | null} [model]
 * @property {string | null} [finished_at] ISO time of the last call of the main conversation
 * @property {string | null} [last_activity]
 * @property {CacheState | null} [cache] set by markCache
 */

/**
 * The cache of one session (row.cache of GET /api/sesiones).
 * @typedef {object} CacheState
 * @property {boolean} vigente the cache is still valid (or the session is working)
 * @property {number | null} min_restantes minutes left, when valid
 * @property {number | null} vencida_hace_min minutes since it expired, when expired
 * @property {number} ctx context tokens at the last call
 * @property {number} volver_usd what the next message costs to come back (a read when valid, a rewrite when expired)
 * @property {number} reescribir_usd what rewriting the whole context costs
 * @property {number} mensaje_usd what each message costs at this context size
 * @property {"ok" | "amarillo" | "rojo"} nivel_ctx context size warning level
 * @property {boolean} seguir_ficha following from the project card is worth it
 * @property {number} inicio_usd what a new session from the card costs to start
 */

/**
 * Cache state of a session row (uses finished_at, the last call of the main conversation, plus context_tokens, model
 * and state). null when there is no data.
 * @param {CacheRow} r
 * @param {{ now?: number, ttlMin?: number }} [opts]
 * @returns {CacheState | null}
 */
export function cacheState(r, { now = Date.now(), ttlMin = CACHE_TTL_MIN } = {}) {
  const ctx = r?.context_tokens ?? 0;
  if (!ctx || r.state === "vacia") return null;
  const p = priceOf(r.model);
  const working = r.state === "trabajando";
  const last = toMs(r.finished_at ?? r.last_activity);
  const left = working ? ttlMin : ttlMin - (now - last) / 60000;
  const valid = working || left > 0;
  const read = (ctx * p.read) / 1e6;
  const write = (ctx * p.in * 2) / 1e6;
  return {
    vigente: valid,
    min_restantes: valid ? Math.max(0, Math.floor(left)) : null,
    vencida_hace_min: valid ? null : Math.floor(-left),
    ctx,
    // Your next message: with a valid cache the context is read; expired, all of it is written again.
    volver_usd: r2(valid ? read : write),
    reescribir_usd: r2(write),
    mensaje_usd: r2(read * CALLS_PER_MESSAGE * CALL_FACTOR),
    nivel_ctx: ctx >= CTX_RED ? "rojo" : ctx >= CTX_YELLOW ? "amarillo" : "ok",
    seguir_ficha: (!valid && ctx >= CTX_FOLLOW) || ctx >= CTX_YELLOW,
    inicio_usd: START_COST_USD,
  };
}

/**
 * Adds r.cache to every row. Mutates the rows.
 * @param {CacheRow[]} rows
 * @param {{ now?: number, ttlMin?: number }} [opts]
 * @returns {CacheRow[]}
 */
export function markCache(rows, opts) {
  for (const r of rows) r.cache = cacheState(r, opts);
  return rows;
}

// ---------- month analysis ----------
/**
 * @param {string} dir
 * @param {number} since epoch ms: only files written after it
 * @returns {Generator<string>}
 */
function* transcripts(dir, since) {
  /** @type {fs.Dirent[]} */
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* transcripts(p, since);
    else if (e.name.endsWith(".jsonl")) {
      try {
        if (fs.statSync(p).mtimeMs >= since) yield p;
      } catch {
        /* deleted meanwhile */
      }
    }
  }
}

/** @typedef {{ in: number, out: number, cr: number, cw5: number, cw1: number }} CostParts USD of each category of one call. */
/**
 * One API call of the month, deduplicated across files.
 * @typedef {import("./activity.mjs").MsgEvent & { sid: string, chain: string, cost: number, parts: CostParts,
 *   ctx: number, recache: boolean }} MonthCall
 */
/**
 * @typedef {object} SessionCost
 * @property {string} session_id
 * @property {number} usd
 * @property {number} lectura
 * @property {number} escritura
 * @property {number} salida
 * @property {number} subagentes
 * @property {number} recache
 * @property {number} recache_usd
 * @property {number} ctx_max
 * @property {string} desde
 * @property {string} hasta
 * @property {Record<string, number>} porModelo
 */

/**
 * One of the most expensive sessions of the month.
 * @typedef {object} TopSession
 * @property {string} session_id
 * @property {string | null} titulo
 * @property {number} usd
 * @property {number} mensajes
 * @property {number | null} usd_por_mensaje
 * @property {number} lectura
 * @property {number} escritura
 * @property {number} salida
 * @property {number} subagentes
 * @property {number} recache
 * @property {number} recache_usd
 * @property {number} ctx_max
 * @property {string} desde
 * @property {string} hasta
 */

/**
 * Cost and corrections by the main model of the session.
 * @typedef {object} MainModelCost
 * @property {string} modelo
 * @property {number} sesiones
 * @property {number} mensajes
 * @property {number} usd
 * @property {number | null} usd_por_mensaje
 * @property {number} correcciones
 * @property {number | null} correcciones_pct
 */

/**
 * GET /api/costos?mes=YYYY-MM.
 * @typedef {object} MonthAnalysis
 * @property {string} mes
 * @property {string} generado ISO time
 * @property {number} ttl_min
 * @property {number} total_usd
 * @property {number} mensajes
 * @property {number | null} usd_por_mensaje
 * @property {number} llamadas
 * @property {number} sesiones
 * @property {{ lectura_cache: number, escritura_cache: number, salida: number, entrada: number }} categorias
 * @property {{ eventos: number, usd: number, perdido_usd: number }} recache
 * @property {Record<string, number>} escritura_por_pausa cache writes by the pause before the call: inicio, "≤5 min", "5-60 min", ">60 min"
 * @property {Record<string, { llamadas: number, usd: number }>} por_contexto by context size
 * @property {Record<string, number>} por_dia
 * @property {Record<string, number>} por_modelo
 * @property {TopSession[]} top_sesiones
 * @property {Record<string, { usd: number, mensajes: number, recache_usd: number }>} por_sesion every session of the month, to group them by project and thread (GET /api/flujos/costos)
 * @property {MainModelCost[]} por_modelo_principal
 * @property {number} concentracion_top10_pct
 */

/** @type {Map<string, { at: number, data: MonthAnalysis }>} */
const monthCache = new Map(); // month -> { at, data }

/**
 * Analysis of the month `month` (YYYY-MM, local time of the machine). Recomputed at most every 2 minutes (the
 * transcripts are read incrementally: only what is new).
 * @param {string} month
 * @param {{ root?: string, ttlMin?: number, force?: boolean }} [opts]
 * @returns {MonthAnalysis}
 */
export function analyzeMonth(
  month,
  { root = path.join(CLAUDE_HOME, "projects"), ttlMin = CACHE_TTL_MIN, force = false } = {},
) {
  if (!/^\d{4}-\d{2}$/.test(month ?? "")) throw new Error("mes inválido");
  const prev = monthCache.get(month);
  if (!force && prev && Date.now() - prev.at < MONTH_TTL_MS) return prev.data;
  const since = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1).getTime(); // local start of the month

  /** @type {Map<string, MonthCall>} */
  const calls = new Map(); // message id -> call (deduplicated across files)
  /** @type {Map<string, string[]>} */
  const prompts = new Map(); // session -> [iso]
  /** @type {Map<string, string[]>} */
  const corrections = new Map(); // session -> [iso] (your messages that correct Claude)
  /** @type {Map<string, string>} */
  const files = new Map(); // session -> main transcript
  for (const file of transcripts(root, since)) {
    const st = scanEvents(file);
    if (!st) continue;
    const sub = /[\\/]subagents[\\/]/.test(file);
    const sid = sub ? path.basename(path.dirname(path.dirname(file))) : path.basename(file, ".jsonl");
    if (!sub) {
      files.set(sid, file);
      prompts.set(sid, [...(prompts.get(sid) ?? []), ...st.prompts]);
      corrections.set(sid, [...(corrections.get(sid) ?? []), ...st.correcciones]);
    }
    for (const [id, m] of st.msgs) {
      if (localMonthOf(m.t) !== month || calls.has(id)) continue;
      const side = sub || m.side;
      calls.set(id, {
        ...m,
        sid,
        side,
        chain: sub ? file : `${sid}:${side ? "side" : "main"}`,
        cost: 0,
        parts: { in: 0, out: 0, cr: 0, cw5: 0, cw1: 0 },
        ctx: 0,
        recache: false,
      });
    }
  }

  const cats = { in: 0, out: 0, cr: 0, cw5: 0, cw1: 0 };
  /** @type {Record<string, number>} */
  const perDay = {};
  /** @type {Record<string, number>} */
  const perModel = {};
  /** @type {Map<string, SessionCost>} */
  const perSession = new Map();
  /** @type {Map<string, MonthCall[]>} */
  const chains = new Map();
  for (const c of calls.values()) {
    const p = priceOf(c.model);
    const f = c.speed === "fast" ? 2 : 1;
    const parts = {
      in: (f * c.u.in * p.in) / 1e6,
      out: (f * c.u.out * p.out) / 1e6,
      cr: (f * c.u.cr * p.read) / 1e6,
      cw5: (f * c.u.cw5 * p.in * 1.25) / 1e6,
      cw1: (f * c.u.cw1 * p.in * 2) / 1e6,
    };
    c.cost = costOf(c.model, c.u, c.speed);
    c.parts = parts;
    c.ctx = c.u.in + c.u.cr + c.u.cw5 + c.u.cw1;
    for (const k of /** @type {(keyof CostParts)[]} */ (Object.keys(cats))) cats[k] += parts[k];
    const d = localDayOf(c.t);
    perDay[d] = (perDay[d] ?? 0) + c.cost;
    const mo = (c.model ?? "desconocido").replace(/^claude-/, "");
    perModel[mo] = (perModel[mo] ?? 0) + c.cost;
    const chain = chains.get(c.chain) ?? [];
    chain.push(c);
    chains.set(c.chain, chain);
  }

  // Cache writes by the pause since the previous call of the same conversation; re-cache = almost everything (>60%) of
  // an already large context (>30k) that came from before was written again.
  const byPause = { inicio: 0, "≤5 min": 0, "5-60 min": 0, ">60 min": 0 };
  const recache = { eventos: 0, usd: 0, perdido_usd: 0 };
  for (const list of chains.values()) {
    list.sort((a, b) => toMs(a.t) - toMs(b.t));
    list.forEach((c, i) => {
      const cw = c.parts.cw5 + c.parts.cw1;
      const prevCall = list[i - 1];
      const gap = i && prevCall ? (toMs(c.t) - toMs(prevCall.t)) / 60000 : null;
      byPause[gap === null ? "inicio" : gap <= 5 ? "≤5 min" : gap <= ttlMin ? "5-60 min" : ">60 min"] += cw;
      const cwTok = c.u.cw5 + c.u.cw1;
      if (gap !== null && c.ctx > 30_000 && cwTok / c.ctx > 0.6 && gap > ttlMin) {
        c.recache = true;
        recache.eventos++;
        recache.usd += cw;
        recache.perdido_usd += cw - (cwTok * priceOf(c.model).read) / 1e6; // against having read it with a valid cache
      }
    });
  }

  const bands = /** @type {[string, number][]} */ ([
    ["<100k", 100e3],
    ["100-250k", 250e3],
    ["250-400k", 400e3],
    [">400k", Infinity],
  ]);
  /** @type {Record<string, { llamadas: number, usd: number }>} */
  const byContext = Object.fromEntries(bands.map(([k]) => [k, { llamadas: 0, usd: 0 }]));
  for (const c of calls.values()) {
    if (c.side) continue;
    const band = bands.find(([, limit]) => c.ctx < limit)?.[0] ?? ">400k";
    const slot = byContext[band];
    if (slot) {
      slot.llamadas++;
      slot.usd += c.cost;
    }
  }

  for (const c of calls.values()) {
    let s = perSession.get(c.sid);
    if (!s) {
      s = {
        session_id: c.sid,
        usd: 0,
        lectura: 0,
        escritura: 0,
        salida: 0,
        subagentes: 0,
        recache: 0,
        recache_usd: 0,
        ctx_max: 0,
        desde: c.t,
        hasta: c.t,
        porModelo: {},
      };
      perSession.set(c.sid, s);
    }
    if (!c.side) {
      const mo = (c.model ?? "desconocido").replace(/^claude-/, "");
      s.porModelo[mo] = (s.porModelo[mo] ?? 0) + c.cost;
    }
    s.usd += c.cost;
    s.lectura += c.parts.cr;
    s.escritura += c.parts.cw5 + c.parts.cw1;
    s.salida += c.parts.out;
    if (c.side) s.subagentes += c.cost;
    else s.ctx_max = Math.max(s.ctx_max, c.ctx);
    if (c.recache) {
      s.recache++;
      s.recache_usd += c.parts.cw5 + c.parts.cw1;
    }
    if (c.t < s.desde) s.desde = c.t;
    if (c.t > s.hasta) s.hasta = c.t;
  }
  const total = Object.values(cats).reduce((a, b) => a + b, 0);
  /** Your prompts (or corrections) of a session that fall in the month. @param {Map<string, string[]>} map @param {string} sid */
  const inMonth = (map, sid) => (map.get(sid) ?? []).filter((t) => localMonthOf(t) === month).length;
  const messages = [...prompts.values()].flat().filter((t) => localMonthOf(t) === month).length;
  const sessions = [...perSession.values()].sort((a, b) => b.usd - a.usd);
  const top = sessions.slice(0, 12).map((s) => {
    const f = files.get(s.session_id);
    /** @type {string | null} */
    let title = null;
    try {
      title = f ? (summarizeTranscript(f)?.title ?? null) : null;
    } catch {
      /* unreadable transcript */
    }
    const msgs = inMonth(prompts, s.session_id);
    return {
      session_id: s.session_id,
      titulo: title,
      usd: r2(s.usd),
      mensajes: msgs,
      usd_por_mensaje: msgs ? r2(s.usd / msgs) : null,
      lectura: r2(s.lectura),
      escritura: r2(s.escritura),
      salida: r2(s.salida),
      subagentes: r2(s.subagentes),
      recache: s.recache,
      recache_usd: r2(s.recache_usd),
      ctx_max: s.ctx_max,
      desde: s.desde,
      hasta: s.hasta,
    };
  });

  // By the session's main model (the one that spent most in the main conversation): cost per message and the share of
  // your messages that correct Claude. It shows whether moving work to a cheaper model forces more corrections (if
  // that rises a lot, the saving per message is eaten by the rework).
  /** @type {Record<string, { sesiones: number, mensajes: number, correcciones: number, usd: number }>} */
  const byMain = {};
  for (const s of perSession.values()) {
    const main = Object.entries(s.porModelo).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "desconocido";
    const x = byMain[main] ?? { sesiones: 0, mensajes: 0, correcciones: 0, usd: 0 };
    byMain[main] = x;
    x.sesiones++;
    x.mensajes += inMonth(prompts, s.session_id);
    x.correcciones += inMonth(corrections, s.session_id);
    x.usd += s.usd;
  }

  /** @param {Record<string, number>} o */
  const rounded = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r2(v)]));
  /** @type {MonthAnalysis} */
  const data = {
    mes: month,
    generado: new Date().toISOString(),
    ttl_min: ttlMin,
    total_usd: r2(total),
    mensajes: messages,
    usd_por_mensaje: messages ? r2(total / messages) : null,
    llamadas: calls.size,
    sesiones: perSession.size,
    categorias: {
      lectura_cache: r2(cats.cr),
      escritura_cache: r2(cats.cw5 + cats.cw1),
      salida: r2(cats.out),
      entrada: r2(cats.in),
    },
    recache: { eventos: recache.eventos, usd: r2(recache.usd), perdido_usd: r2(recache.perdido_usd) },
    escritura_por_pausa: rounded(byPause),
    por_contexto: Object.fromEntries(
      Object.entries(byContext).map(([k, v]) => [k, { llamadas: v.llamadas, usd: r2(v.usd) }]),
    ),
    por_dia: rounded(Object.fromEntries(Object.entries(perDay).sort())),
    por_modelo: rounded(Object.fromEntries(Object.entries(perModel).sort((a, b) => b[1] - a[1]))),
    top_sesiones: top,
    por_sesion: Object.fromEntries(
      sessions.map((s) => [
        s.session_id,
        { usd: r2(s.usd), mensajes: inMonth(prompts, s.session_id), recache_usd: r2(s.recache_usd) },
      ]),
    ),
    por_modelo_principal: Object.entries(byMain)
      .sort((a, b) => b[1].usd - a[1].usd)
      .map(([modelo, x]) => ({
        modelo,
        sesiones: x.sesiones,
        mensajes: x.mensajes,
        usd: r2(x.usd),
        usd_por_mensaje: x.mensajes ? r2(x.usd / x.mensajes) : null,
        correcciones: x.correcciones,
        correcciones_pct: x.mensajes ? Math.round((100 * x.correcciones) / x.mensajes) : null,
      })),
    concentracion_top10_pct: total
      ? Math.round((100 * sessions.slice(0, 10).reduce((a, s) => a + s.usd, 0)) / total)
      : 0,
  };
  setCapped(monthCache, month, { at: Date.now(), data }, MONTH_CACHE_CAP);
  return data;
}
