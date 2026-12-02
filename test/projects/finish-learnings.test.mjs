// "Terminar sesion" runs one learnings pass after saving the thread and the card (upstream 38a6927): it is not fatal,
// and an incognito chat or a session with no project never gets one.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(process.env.TEMP ?? os.tmpdir(), "bbbbbbbb-finish-learn-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { runFinish } = await import("../../src/projects/finish.mjs");
const SID = "bbbbbbbb-0000-4000-8000-000000000061";

/**
 * @param {Partial<import("../../src/projects/finish.mjs").FinishJob>} over
 * @returns {import("../../src/projects/finish.mjs").FinishJob}
 */
const job = (over = {}) => ({
  sid: SID,
  modo: "hilo",
  project: "p",
  hilo: "h",
  hiloFile: "h.md",
  transcript: "t.jsonl",
  live: true,
  cerrar: true,
  paso: "inicio",
  detalle: null,
  inicio: "",
  fin: null,
  error: null,
  ...over,
});

/**
 * Collaborators that log every call in order; `learn` decides what the learnings pass does.
 * @param {{ cardFails?: boolean, learn?: () => Promise<import("../../src/projects/scribe.mjs").LearnResult> }} [o]
 */
function deps({ cardFails = false, learn = async () => ({ ok: true, result: "escrito" }) } = {}) {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    closeSession: async () => {
      calls.push("close");
      return { ok: true };
    },
    setSessionMeta: () => {
      calls.push("archive");
    },
    // Only the incognito mode reaches these two: nothing to delete, no waiting.
    deleteTrace: () => ({ ok: true, sid: SID, borrados: [], failed: [] }),
    pause: async () => {},
    saveThread: async () => {
      calls.push("thread");
    },
    /** @returns {Promise<import("../../src/projects/scribe.mjs").CardResult>} */
    consolidateCard: async () => {
      calls.push("card");
      return cardFails ? { ok: false, reason: "modelo" } : { ok: true, result: "escrita" };
    },
    /** @param {string} sid @param {{ project: string, hilo: string | null, transcript: string }} o */
    learnSession: async (sid, o) => {
      calls.push(`learn:${sid.slice(0, 8)}:${o.project}:${o.hilo}`);
      return learn();
    },
  };
}

test("thread mode: the learnings pass runs last, after the thread and the card", async () => {
  const d = deps();
  const j = job();
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "archive", "thread", "card", "learn:bbbbbbbb:p:h"]);
  assert.equal(j.paso, "listo");
  assert.deepEqual(j.aprendizajes_result, { ok: true, result: "escrito" });
});

test("main session (card mode): the pass runs for the session with no thread", async () => {
  const d = deps();
  const j = job({ modo: "ficha", hilo: null, hiloFile: null });
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "archive", "card", "learn:bbbbbbbb:p:null"]);
  assert.equal(j.paso, "listo");
});

test("a learnings failure, thrown or reported, never fails Terminar", async () => {
  const thrown = job();
  await runFinish(
    thrown,
    deps({
      learn: async () => {
        throw new Error("the model fell over");
      },
    }),
  );
  assert.equal(thrown.paso, "listo");
  assert.equal(thrown.error, null);
  assert.deepEqual(thrown.aprendizajes_result, { ok: false, reason: "the model fell over" });
  const reported = job();
  await runFinish(reported, deps({ learn: async () => ({ ok: false, reason: "escriba_ocupado" }) }));
  assert.equal(reported.paso, "listo");
  assert.equal(reported.error, null);
});

test("a failed card save skips the pass; incognito and no-project sessions never get one", async () => {
  const d1 = deps({ cardFails: true });
  const failed = job();
  await runFinish(failed, d1);
  assert.equal(failed.paso, "error");
  assert.ok(!d1.calls.some((c) => c.startsWith("learn")));
  for (const modo of /** @type {const} */ (["incognito", "cerrar"])) {
    const d = deps();
    await runFinish(job({ modo, project: null, hilo: null, hiloFile: null }), d);
    assert.ok(!d.calls.some((c) => c.startsWith("learn")), modo);
  }
});
