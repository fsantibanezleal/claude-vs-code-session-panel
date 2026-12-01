// "Terminar sesion" (upstream 17e6b00 plus review finding L6): close the tab first, archive only after a confirmed close,
// then save in the background (thread then card, or the card straight from the conversation). A failed save leaves the
// session closed and "Terminar" can be repeated.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "finish-order-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { runFinish } = await import("../../src/projects/finish.mjs");
const { recentConversation } = await import("../../src/projects/scribe.mjs");
const SID = "bbbbbbbb-0000-4000-8000-000000000041";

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
 * Stubbed collaborators that log every call in order.
 * @param {{ closed?: boolean, saveFails?: boolean, cardFails?: boolean }} [o]
 */
function deps({ closed = true, saveFails = false, cardFails = false } = {}) {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    closeSession: async () => {
      calls.push("close");
      return { ok: closed };
    },
    setSessionMeta: () => {
      calls.push("archive");
    },
    saveThread: async () => {
      calls.push("thread");
      if (saveFails) throw new Error("the scribe failed");
    },
    /**
     * @param {string} _p
     * @param {string | null} file
     * @returns {Promise<import("../../src/projects/scribe.mjs").CardResult>}
     */
    consolidateCard: async (_p, file) => {
      calls.push(file ? "card:thread" : "card:conversation");
      return cardFails ? { ok: false, reason: "modelo" } : { ok: true, result: "escrita" };
    },
  };
}

test("thread mode: close, archive, then thread, then card", async () => {
  const d = deps();
  const j = job();
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "archive", "thread", "card:thread"]);
  assert.equal(j.paso, "listo");
  assert.equal(j.archivada, true);
});

test("card mode: the main session goes straight into the card after the close", async () => {
  const d = deps();
  const j = job({ modo: "ficha", hilo: null, hiloFile: null });
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "archive", "card:conversation"]);
  assert.equal(j.paso, "listo");
});

test("close mode: a session with no project only closes and archives", async () => {
  const d = deps();
  const j = job({ modo: "cerrar", project: null, hilo: null, hiloFile: null });
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "archive"]);
  assert.equal(j.paso, "listo");
});

test("a failed close does not archive, and the save still runs", async () => {
  const d = deps({ closed: false });
  const j = job();
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "thread", "card:thread"]);
  assert.equal(j.archivada, false);
  assert.deepEqual(j.cerrar_result, { ok: false });
  assert.equal(j.paso, "listo");
});

test("a failed save leaves the session closed and archived, shows the error", async () => {
  const d = deps({ saveFails: true });
  const j = job();
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "archive", "thread"]);
  assert.equal(j.paso, "error");
  assert.equal(j.error, "the scribe failed");
  assert.equal(j.archivada, true);
  assert.ok(j.fin);
});

test("a failed card update reports its reason, the session stays closed", async () => {
  const d = deps({ cardFails: true });
  const j = job({ modo: "ficha", hilo: null, hiloFile: null });
  await runFinish(j, d);
  assert.equal(j.paso, "error");
  assert.match(j.error ?? "", /la ficha no se actualizó \(modelo\)/);
  assert.equal(j.archivada, true);
});

test("repeating Terminar with cerrar=false only saves", async () => {
  const d = deps();
  const j = job({ cerrar: false });
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["thread", "card:thread"]);
  assert.equal(j.paso, "listo");
});

test("card mode without a transcript fails with the upstream error text", async () => {
  const d = deps();
  const j = job({ modo: "ficha", hilo: null, hiloFile: null, transcript: null, cerrar: false });
  await runFinish(j, d);
  assert.equal(j.paso, "error");
  assert.equal(j.error, "la sesión no tiene transcripción");
  assert.deepEqual(d.calls, []);
});

test("recentConversation: reports a missing transcript, and reads the recent text of a present one", () => {
  const none = recentConversation(SID, path.join(DIR, "absent.jsonl"));
  assert.deepEqual(none, { ok: false, reason: "sin_transcripcion" });
  const file = path.join(DIR, "t.jsonl");
  const line = (/** @type {string} */ role, /** @type {string} */ text) =>
    `${JSON.stringify({ type: role, timestamp: "2026-11-29T12:00:00Z", message: { content: text } })}\n`;
  fs.writeFileSync(file, line("user", "primer mensaje del usuario") + line("assistant", "respuesta de Claude"));
  const r = recentConversation(SID, file);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.match(r.texto, /primer mensaje del usuario/);
    assert.equal(r.next, r.size);
  }
});
