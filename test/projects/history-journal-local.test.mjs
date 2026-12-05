// The projects history journal (.historial/AAAA-MM.jsonl) is named by the machine's local month, like every other date
// of the panel (port review F5 follow-up): in UTC-3 a change made in the last three hours of November goes to the
// November file, not to December's.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, mock, test } from "node:test";

process.env.TZ = "Etc/GMT+3"; // UTC-3 without daylight saving, before any Date is built
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-history-journal-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_PROJECTS_GIT: "0",
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
after(() => {
  mock.timers.reset();
  fs.rmSync(TMP, { recursive: true, force: true });
});
const { recordChange } = await import("../../src/projects/history.mjs");

test("a change at 22:30 local on November 30 (01:30 UTC on December 1) is journaled in the November file", () => {
  assert.equal(new Date().getTimezoneOffset(), 180, "the zone of this file is UTC-3");
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T01:30:00Z") });
  recordChange({ accion: "prueba", proyecto: "demo" });
  mock.timers.reset();
  const dir = path.join(TMP, "projects", ".historial");
  assert.deepEqual(fs.readdirSync(dir), ["2026-11.jsonl"]);
  const line = JSON.parse(fs.readFileSync(path.join(dir, "2026-11.jsonl"), "utf8").trim());
  assert.equal(line.accion, "prueba");
  assert.equal(line.at, "2026-12-01T01:30:00.000Z", "the entry keeps its exact UTC time");
});
