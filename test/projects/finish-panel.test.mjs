// "Terminar sesion" on a panel-owned session (upstream db69f00): there is no tab to close; the panel closes the process
// and lets the session go, which counts as a confirmed close, so the session is archived and the save follows.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "finish-panel-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { closeAndArchive, runFinish } = await import("../../src/projects/finish.mjs");
const SID = "aaaaaaaa-0000-4000-8000-000000000081";

/**
 * @param {Partial<import("../../src/projects/finish.mjs").FinishJob>} [over]
 * @returns {import("../../src/projects/finish.mjs").FinishJob}
 */
const job = (over = {}) => ({
  sid: SID,
  modo: "cerrar",
  project: null,
  hilo: null,
  hiloFile: null,
  transcript: null,
  live: false,
  panel: true,
  cerrar: true,
  paso: "inicio",
  detalle: null,
  inicio: "",
  fin: null,
  error: null,
  ...over,
});
function deps() {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    closeSession: async () => {
      calls.push("closeSession");
      return { ok: false };
    },
    setSessionMeta: (/** @type {string} */ sid, /** @type {object} */ meta) => {
      calls.push(`archive ${sid} ${JSON.stringify(meta)}`);
    },
    releasePanelSession: (/** @type {string} */ sid) => {
      calls.push(`release ${sid}`);
      return { ok: true };
    },
  };
}

test("a panel session is released, never closed through a tab, and then archived", async () => {
  const d = deps();
  const j = job();
  await closeAndArchive(j, d);
  assert.deepEqual(d.calls, [`release ${SID}`, `archive ${SID} {"archived":true}`]);
  assert.deepEqual(j.cerrar_result, { ok: true });
  assert.equal(j.archivada, true);
  assert.equal(j.paso, "cerrar");
});

test("with cerrar=false (only save) a panel session is neither released nor archived", async () => {
  const d = deps();
  const j = job({ cerrar: false });
  await closeAndArchive(j, d);
  assert.deepEqual(d.calls, []);
});

test("a panel session ends its finish in listo, with the release first and the save after it", async () => {
  const d = deps();
  /** @type {string[]} */
  const order = d.calls;
  const j = job({ modo: "ficha", project: "p", transcript: "t.jsonl" });
  await runFinish(j, {
    ...d,
    saveThread: async () => {},
    consolidateCard: async () => {
      order.push("card");
      return { ok: true, result: "escrita" };
    },
  });
  assert.equal(j.paso, "listo");
  assert.equal(j.error, null);
  assert.deepEqual(order, [`release ${SID}`, `archive ${SID} {"archived":true}`, "card"]);
});
