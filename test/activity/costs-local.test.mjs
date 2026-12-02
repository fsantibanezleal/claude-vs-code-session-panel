// Local dates (port review F5): the cost month and day, the sueltos dates and the month keys use the machine's local
// calendar, never a UTC ISO slice. The zone is fixed to UTC-3 without daylight saving for the whole file, so the last
// three hours of a month (UTC) still belong to that month (local).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

process.env.TZ = "Etc/GMT+3"; // UTC-3, before any Date is built
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-costs-local-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const { analyzeMonth } = await import("../../src/activity/costs.mjs");
const { localDayOf, localMonth, localMonthOf } = await import("../../src/sessions/text.mjs");
const { buildIndex } = await import("../../src/projects/unassigned.mjs");

test("the zone of this file is UTC-3", () => {
  assert.equal(new Date().getTimezoneOffset(), 180);
});

test("localDayOf and localMonthOf: the local day of an ISO time; a date without time is kept as it is", () => {
  assert.equal(localDayOf("2026-12-01T01:30:00Z"), "2026-11-30");
  assert.equal(localMonthOf("2026-12-01T01:30:00Z"), "2026-11");
  assert.equal(localDayOf("2026-12-01T04:00:00Z"), "2026-12-01");
  assert.equal(localDayOf("2026-11-30"), "2026-11-30", "a plain date is not shifted by the zone");
  assert.equal(localDayOf("not a date"), "");
  assert.equal(localDayOf(null), "");
  assert.equal(localMonth(new Date(2026, 10, 30, 23, 59)), "2026-11");
});

const SID = "aaaaaaaa-0000-4000-8000-000000000077";
const PROJ = path.join(TMP, "claude", "projects", "C--repo");
fs.mkdirSync(PROJ, { recursive: true });
/** @param {string} ts @param {string} id */
const asst = (ts, id) =>
  JSON.stringify({
    type: "assistant",
    sessionId: SID,
    message: {
      id,
      model: "claude-opus-5-5",
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
    timestamp: ts,
  });
/** @param {string} ts @param {string} text */
const user = (ts, text) =>
  JSON.stringify({ type: "user", sessionId: SID, message: { role: "user", content: text }, timestamp: ts });
fs.writeFileSync(
  path.join(PROJ, `${SID}.jsonl`),
  `${[
    user("2026-12-01T01:00:00Z", "ultimo mensaje de noviembre"), // 22:00 on Nov 30, local
    asst("2026-12-01T01:30:00Z", "msg_nov"), // 22:30 on Nov 30, local: November
    user("2026-12-01T04:00:00Z", "primero de diciembre"), // 01:00 on Dec 1, local
    asst("2026-12-01T04:00:10Z", "msg_dec"), // Dec 1, local: December
  ].join("\n")}\n`,
);

test("analyzeMonth: the last hours of a month (UTC) count in that month, by local time", () => {
  const root = path.join(TMP, "claude", "projects");
  const nov = analyzeMonth("2026-11", { root, ttlMin: 60, force: true });
  assert.equal(nov.llamadas, 1, "the 22:30 call of Nov 30 is November's");
  assert.equal(nov.mensajes, 1);
  assert.deepEqual(Object.keys(nov.por_dia), ["2026-11-30"], "keyed by the local day");
  const dec = analyzeMonth("2026-12", { root, ttlMin: 60, force: true });
  assert.equal(dec.llamadas, 1, "the 01:00 call of Dec 1 is December's");
  assert.equal(dec.mensajes, 1);
  assert.deepEqual(Object.keys(dec.por_dia), ["2026-12-01"]);
});

test("the sueltos index shows the local day", () => {
  const sid = "bbbbbbbb-0000-4000-8000-000000000001";
  const md = buildIndex(
    { [sid]: { fecha: "2026-12-01T01:30:00Z", repo: "r", tema: "t", resumen: "x" } },
    "2026-12-01 10:00",
  );
  assert.match(md, /\| 2026-11-30 \| `bbbbbbbb`/);
});
