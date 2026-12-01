// "Terminar sesion" archives the session only when its tab closed or there was none to close (review finding L6).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "finish-close-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { closeAndArchive } = await import("../../src/projects/finish.mjs");
const SID = "aaaaaaaa-0000-4000-8000-000000000031";

/**
 * @param {boolean} live
 * @returns {import("../../src/projects/finish.mjs").FinishJob}
 */
const job = (live) => ({
  sid: SID,
  modo: "hilo",
  project: "p",
  hilo: "h",
  hiloFile: "h.md",
  transcript: null,
  live,
  cerrar: true,
  paso: "ficha",
  detalle: null,
  inicio: "",
  fin: null,
  error: null,
});
/** @param {{ ok: boolean }} closed */
function deps(closed) {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    closeSession: async () => closed,
    setSessionMeta: (/** @type {string} */ sid, /** @type {object} */ meta) => {
      calls.push(`${sid} ${JSON.stringify(meta)}`);
    },
  };
}

test("a close that failed leaves the session unarchived and keeps the result", async () => {
  const d = deps({ ok: false });
  const j = job(true);
  await closeAndArchive(j, d);
  assert.equal(d.calls.length, 0);
  assert.equal(j.archivada, false);
  assert.deepEqual(j.cerrar_result, { ok: false });
});

test("a confirmed close archives the session", async () => {
  const d = deps({ ok: true });
  const j = job(true);
  await closeAndArchive(j, d);
  assert.equal(d.calls.length, 1);
  assert.equal(j.archivada, true);
});

test("a session with no live tab is archived without a close", async () => {
  const d = deps({ ok: false });
  const j = job(false);
  await closeAndArchive(j, d);
  assert.equal(d.calls.length, 1);
  assert.equal(j.archivada, true);
  assert.equal(j.cerrar_result, undefined);
});
