// "Terminar" on an incognito chat (upstream 4cac045): it only closes the chat and deletes its local trace. Nothing is
// archived (the session disappears), nothing is saved to a thread or a card, and a trace that is still in use is
// retried. The finish step can never delete a session that is not marked incognito.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "finish-incognito-test-"));
const HOME = path.join(DIR, "claude");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.PANEL_PROJECTS_DIR = path.join(DIR, "projects");
process.env.PANEL_PROJECTS_GIT = "0";
process.env.PANEL_SCRIBE = "0";
process.env.CLAUDE_CONFIG_DIR = HOME;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { runFinish, finishSession } = await import("../../src/projects/finish.mjs");
const SID = `${"2".repeat(8)}-0000-4000-8000-000000000000`;

/**
 * @param {Partial<import("../../src/projects/finish.mjs").FinishJob>} over
 * @returns {import("../../src/projects/finish.mjs").FinishJob}
 */
const job = (over = {}) => ({
  sid: SID,
  modo: "incognito",
  project: null,
  hilo: null,
  hiloFile: null,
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
 * @param {{ deleteFailures?: number }} [o] how many deletion attempts fail before one works
 */
function deps({ deleteFailures = 0 } = {}) {
  /** @type {string[]} */
  const calls = [];
  let failures = deleteFailures;
  return {
    calls,
    closeSession: async () => {
      calls.push("close");
      return { ok: true };
    },
    setSessionMeta: () => {
      calls.push("archive");
    },
    saveThread: async () => {
      calls.push("thread");
    },
    /** @returns {Promise<import("../../src/projects/scribe.mjs").CardResult>} */
    consolidateCard: async () => {
      calls.push("card");
      return { ok: true, result: "escrita" };
    },
    /**
     * @param {string} sid
     * @param {string | null} transcript
     * @returns {import("../../src/sessions/incognito.mjs").TraceResult}
     */
    deleteTrace: (sid, transcript) => {
      calls.push(`delete:${sid.slice(0, 8)}:${transcript}`);
      if (failures-- > 0) return { ok: false, sid, borrados: [], failed: [], reason: "transcripcion_en_uso" };
      return { ok: true, sid, borrados: ["x"], failed: [] };
    },
    pause: async (/** @type {number} */ ms) => {
      calls.push(`pause:${ms}`);
    },
  };
}

test("incognito mode: close, then delete the trace; nothing archived, nothing saved", async () => {
  const d = deps();
  const j = job();
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "pause:1500", "delete:22222222:t.jsonl"]);
  assert.equal(j.paso, "listo");
  assert.equal(j.archivada, false);
  assert.equal(j.borrar_result?.ok, true);
  assert.equal(j.error, null);
});

test("incognito mode: a trace still in use is retried, then the job succeeds", async () => {
  const d = deps({ deleteFailures: 2 });
  const j = job();
  await runFinish(j, d);
  assert.deepEqual(d.calls, [
    "close",
    "pause:1500",
    "delete:22222222:t.jsonl",
    "pause:3000",
    "delete:22222222:t.jsonl",
    "pause:3000",
    "delete:22222222:t.jsonl",
  ]);
  assert.equal(j.paso, "listo");
});

test("incognito mode: a trace that stays in use ends in an error after 10 tries; the sweep retries it later", async () => {
  const d = deps({ deleteFailures: 99 });
  const j = job();
  await runFinish(j, d);
  assert.equal(d.calls.filter((c) => c.startsWith("delete")).length, 10);
  assert.equal(j.paso, "error");
  assert.match(j.error ?? "", /se reintenta sola/);
  assert.equal(j.borrar_result?.ok, false);
  assert.equal(j.archivada, false);
});

test("incognito mode without closing (cerrar=false) deletes nothing", async () => {
  const d = deps();
  const j = job({ cerrar: false });
  await runFinish(j, d);
  assert.deepEqual(d.calls, []);
  assert.equal(j.paso, "listo");
});

test("a panel-owned incognito chat is released, then deleted", async () => {
  const d = deps();
  /** @type {string[]} */
  const released = [];
  const j = job({ panel: true, live: false });
  await runFinish(j, {
    ...d,
    releasePanelSession: (sid) => {
      released.push(sid);
      return { ok: true };
    },
  });
  assert.deepEqual(released, [SID]);
  assert.deepEqual(d.calls, ["pause:1500", "delete:22222222:t.jsonl"]);
});

test("a non-incognito job never reaches the deletion", async () => {
  const d = deps();
  const j = job({ modo: "cerrar" });
  await runFinish(j, d);
  assert.deepEqual(d.calls, ["close", "archive"]);
});

test("finishSession refuses a save-only request on an incognito chat and never starts a close", async () => {
  const dir = path.join(HOME, "projects", "c--work-repo");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SID}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify({ type: "user", message: { content: "[incognito] privado" } })}\n`);
  assert.deepEqual(finishSession(SID, { cerrar: false }), { ok: false, reason: "incognito" });
  assert.ok(fs.existsSync(file), "the transcript is still there");
});

// F8 of the port review: finish and deletion must agree on what incognito is. A chat whose only trace of a prompt is a
// last-prompt event starting with the mark has a first_prompt (the fallback) but not the mark on its FIRST prompt, so
// deleteTrace refuses it (row.incognito); finish must not take the incognito path for it either.
test("finish uses the same mark as the deletion: a last-prompt event with the mark does not make the chat incognito", () => {
  const sid = `${"3".repeat(8)}-0000-4000-8000-000000000000`;
  const dir = path.join(HOME, "projects", "c--work-repo");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify({ type: "last-prompt", lastPrompt: "[incognito] solo el ultimo" })}\n`);
  assert.deepEqual(finishSession(sid, { cerrar: false }), { ok: false, reason: "sin_proyecto" });
  assert.ok(fs.existsSync(file));
});
