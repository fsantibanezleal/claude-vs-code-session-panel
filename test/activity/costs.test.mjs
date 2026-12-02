// Cache per session and the month analysis (src/activity/costs.mjs) over test transcripts in a temporary folder
// (upstream db69f00 test/costos).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-costs-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const { cacheState, analyzeMonth, CTX_YELLOW, CTX_RED } = await import("../../src/activity/costs.mjs");

const NOW = Date.parse("2026-11-30T12:00:00Z");
/** @param {Record<string, unknown>} [o] */
const row = (o) => ({
  state: "esperando",
  model: "claude-opus-5-5",
  context_tokens: /** @type {number | null} */ (300_000),
  finished_at: new Date(NOW - 20 * 60e3).toISOString(),
  ...o,
});

test("cacheState: valid, about to expire, expired and working", () => {
  const v = cacheState(row(), { now: NOW, ttlMin: 60 });
  assert.equal(v?.vigente, true);
  assert.equal(v?.min_restantes, 40);
  assert.equal(v?.volver_usd, 0.06); // 300k x US$ 0.20/M
  assert.equal(v?.reescribir_usd, 2.4); // 300k x US$ 8/M (1 h write = 2x input)
  assert.equal(v?.mensaje_usd, 1.2); // read x 10 calls x 2
  assert.equal(v?.nivel_ctx, "amarillo");
  assert.equal(v?.seguir_ficha, true, "context >= 250k: following from the card pays even with a valid cache");

  const p = cacheState(row({ finished_at: new Date(NOW - 55 * 60e3).toISOString() }), { now: NOW, ttlMin: 60 });
  assert.equal(p?.min_restantes, 5);

  const x = cacheState(row({ context_tokens: 160_000, finished_at: new Date(NOW - 3 * 3600e3).toISOString() }), {
    now: NOW,
    ttlMin: 60,
  });
  assert.equal(x?.vigente, false);
  assert.equal(x?.vencida_hace_min, 120);
  assert.equal(x?.volver_usd, x?.reescribir_usd);
  assert.equal(x?.nivel_ctx, "ok");
  assert.equal(x?.seguir_ficha, true, "expired and >= 150k");

  const small = cacheState(row({ context_tokens: 80_000, finished_at: new Date(NOW - 3 * 3600e3).toISOString() }), {
    now: NOW,
  });
  assert.equal(small?.seguir_ficha, false);

  const t = cacheState(row({ state: "trabajando", finished_at: new Date(NOW - 5 * 3600e3).toISOString() }), {
    now: NOW,
    ttlMin: 60,
  });
  assert.equal(t?.vigente, true);
  assert.equal(cacheState(row({ context_tokens: CTX_RED }), { now: NOW })?.nivel_ctx, "rojo");
  assert.equal(cacheState(row({ context_tokens: CTX_YELLOW - 1 }), { now: NOW })?.nivel_ctx, "ok");
  assert.equal(cacheState(row({ context_tokens: null }), { now: NOW }), null);
  assert.equal(cacheState(row({ state: "vacia" }), { now: NOW }), null);
});

// ---------- test transcripts ----------
const SID = "aaaaaaaa-0000-4000-8000-000000000001";
const PROJ = path.join(TMP, "claude", "projects", "C--repo");
fs.mkdirSync(path.join(PROJ, SID, "subagents"), { recursive: true });
let n = 0;
/**
 * @param {string} ts
 * @param {{ out?: number, cr?: number, cw?: number }} u
 * @param {{ side?: boolean, id?: string }} [opts]
 */
const asst = (ts, u, { side = false, id } = {}) =>
  JSON.stringify({
    type: "assistant",
    isSidechain: side,
    sessionId: SID,
    message: {
      id: id ?? `msg_${++n}`,
      model: "claude-opus-5-5",
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      usage: {
        input_tokens: 0,
        output_tokens: u.out ?? 0,
        cache_read_input_tokens: u.cr ?? 0,
        cache_creation_input_tokens: u.cw ?? 0,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: u.cw ?? 0 },
      },
    },
    timestamp: ts,
  });
/**
 * @param {string} ts
 * @param {string} text
 */
const user = (ts, text) =>
  JSON.stringify({ type: "user", sessionId: SID, message: { role: "user", content: text }, timestamp: ts });
fs.writeFileSync(
  path.join(PROJ, `${SID}.jsonl`),
  `${[
    user("2026-11-10T10:00:00Z", "hola"),
    asst("2026-11-10T10:00:05Z", { cw: 50_000, out: 1000 }), // start
    asst("2026-11-10T10:01:00Z", { cr: 50_000, cw: 10_000, out: 1000 }), // <= 5 min, growth
    user("2026-11-10T13:00:00Z", "no, está mal: sigue fallando"),
    asst("2026-11-10T13:00:10Z", { cw: 60_000, out: 1000 }), // > 60 min: everything is rewritten
    asst("2026-10-31T10:00:00Z", { cr: 1_000_000 }), // another month: does not count
  ].join("\n")}\n`,
);
// Subagent: its own chain; the same id repeated counts once.
fs.writeFileSync(
  path.join(PROJ, SID, "subagents", "agent-1.jsonl"),
  `${[
    asst("2026-11-10T10:00:30Z", { cw: 20_000, out: 500 }, { side: true, id: "msg_sub" }),
    asst("2026-11-10T10:00:30Z", { cw: 20_000, out: 500 }, { side: true, id: "msg_sub" }),
  ].join("\n")}\n`,
);

test("analyzeMonth: categories, re-cache after a pause, subagents and dedupe", () => {
  const d = analyzeMonth("2026-11", { root: path.join(TMP, "claude", "projects"), ttlMin: 60, force: true });
  assert.equal(d.llamadas, 4, "3 main + 1 subagent (deduplicated); the October one does not count");
  assert.equal(d.mensajes, 2);
  // 1 h write, Opus 5.5 = US$ 8/M: 50k+10k+60k+20k = 140k -> 1.12; read 50k x 0.20 = 0.01; output 3.5k x 20 = 0.07.
  assert.equal(d.categorias.escritura_cache, 1.12);
  assert.equal(d.categorias.lectura_cache, 0.01);
  assert.equal(d.categorias.salida, 0.07);
  assert.equal(d.total_usd, 1.2);
  assert.equal(d.recache.eventos, 1);
  assert.equal(d.recache.usd, 0.48); // 60k x 8/M
  assert.equal(d.recache.perdido_usd, 0.47); // less what reading it cost (60k x 0.20/M)
  assert.equal(d.escritura_por_pausa[">60 min"], 0.48);
  assert.equal(d.escritura_por_pausa.inicio, 0.56); // 50k main + 20k subagent
  assert.equal(d.top_sesiones[0]?.session_id, SID);
  assert.equal(d.top_sesiones[0]?.recache, 1);
  assert.equal(d.top_sesiones[0]?.subagentes, 0.17);
  assert.deepEqual(d.por_modelo_principal, [
    {
      modelo: "opus-5-5",
      sesiones: 1,
      mensajes: 2,
      usd: 1.2,
      usd_por_mensaje: 0.6,
      correcciones: 1,
      correcciones_pct: 50,
    },
  ]);
  // Every session of the month, to group them by project and thread (upstream 03d684c, /api/flujos/costos).
  assert.deepEqual(d.por_sesion, { [SID]: { usd: 1.2, mensajes: 2, recache_usd: 0.48 } });
  assert.throws(() => analyzeMonth("noviembre"), /mes inválido/);
});
