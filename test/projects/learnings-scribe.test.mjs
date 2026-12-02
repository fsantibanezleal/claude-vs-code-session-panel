// The scribe's learnings pass end to end (src/projects/scribe.mjs learnSession) against a stand-in model
// (setModelForTests): what it writes, what it leaves alone and what a bad answer does.
// Temporary folders only: never the real projects folder, the real ~/.claude or the real `claude`.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(process.env.TEMP ?? os.tmpdir(), "bbbbbbbb-learn-scribe-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.PANEL_PROJECTS_DIR = path.join(DIR, "projects");
process.env.PANEL_PROJECTS_GIT = "0";
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_SCRIBE = "1";
fs.mkdirSync(process.env.PANEL_PROJECTS_DIR, { recursive: true });
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { learnSession, setModelForTests } = await import("../../src/projects/scribe.mjs");

// The stand-in model: answers with `answer` and keeps the last prompt it was given (null: never called).
let answer = "";
/** @type {string | null} */
let lastPrompt = null;
setModelForTests(async (prompt) => {
  lastPrompt = prompt;
  return { ok: true, text: answer, cost: 0.002, usage: {} };
});
after(() => setModelForTests(null));

const CARD =
  "# Ficha · demo\n\n## Estado actual\nAlgo.\n\n## Hilos\n| Hilo | Estado | Bitácora |\n|---|---|---|\n| a | Activo | [hilos/a.md](hilos/a.md) |\n";
const HAND = "# Instrucciones · demo\n\n## Convenciones\n- Escribe en español\n";

/** A project folder with its card (and instructions when given). @param {string} slug @param {string} [instr] */
function project(slug, instr) {
  const base = path.join(String(process.env.PANEL_PROJECTS_DIR), slug);
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, "ficha.md"), CARD, "utf8");
  if (instr !== undefined) fs.writeFileSync(path.join(base, "instrucciones.md"), instr, "utf8");
  return { card: path.join(base, "ficha.md"), instr: path.join(base, "instrucciones.md") };
}

/** A transcript with `chars` characters of user text. @param {string} name @param {number} [chars] */
function transcript(name, chars = 600) {
  const file = path.join(DIR, `${name}.jsonl`);
  const line = {
    type: "user",
    timestamp: "2026-12-01T12:00:00Z",
    message: { content: "No, eso no: ".padEnd(chars, "x") },
  };
  fs.writeFileSync(file, `${JSON.stringify(line)}\n`, "utf8");
  return file;
}

const SID = (/** @type {number} */ n) => `bbbbbbbb-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const GOOD = JSON.stringify({
  no_repetir: ["No correr npm install en la raíz (rompe el lock; [2026-12-01])"],
  reglas_nuevas: ["Nunca toques la rama main"],
});

test("main session: the error goes to No repetir, the rule to Reglas aprendidas, the hand-written text stays", async () => {
  const f = project("demo1", HAND);
  answer = GOOD;
  const r = await learnSession(SID(1), { project: "demo1", hilo: null, transcript: transcript("t1") });
  assert.equal(r.ok, true);
  const card = fs.readFileSync(f.card, "utf8");
  assert.match(card, /## No repetir\n- No correr npm install/);
  assert.ok(card.indexOf("## No repetir") < card.indexOf("## Hilos"));
  const instr = fs.readFileSync(f.instr, "utf8");
  assert.ok(instr.startsWith(HAND.trimEnd()), "the hand-written part is untouched");
  assert.match(instr, /- Nunca toques la rama main \(\[\d{4}-\d{2}-\d{2}\], chat bbbbbbbb\)/);
  assert.match(String(lastPrompt), /Sesion principal \(sin hilo\)/);
});

test("a thread chat: the card is never touched, the instructions file is created on the first rule", async () => {
  const f = project("demo2");
  answer = GOOD;
  const r = await learnSession(SID(2), { project: "demo2", hilo: "a", transcript: transcript("t2") });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(f.card, "utf8"), CARD, "a thread chat does not write No repetir");
  assert.match(fs.readFileSync(f.instr, "utf8"), /^# Instrucciones · demo2\n\n## Reglas aprendidas\n/);
  assert.match(String(lastPrompt), /Chat de un hilo/);
});

test("a malformed model answer changes no file and the chat is tried again later", async () => {
  const f = project("demo3", HAND);
  for (const bad of ["no es json", "{roto", "} {", "[1,2,3]"]) {
    answer = bad;
    const r = await learnSession(SID(3), { project: "demo3", hilo: null, transcript: transcript("t3") });
    assert.equal(r.ok, false, bad);
    assert.equal(fs.readFileSync(f.card, "utf8"), CARD, `card after ${JSON.stringify(bad)}`);
    assert.equal(fs.readFileSync(f.instr, "utf8"), HAND, `instructions after ${JSON.stringify(bad)}`);
  }
  const state = JSON.parse(fs.readFileSync(path.join(String(process.env.PANEL_PROJECTS_DIR), ".escriba.json"), "utf8"));
  assert.equal(state.aprend[SID(3)].status, "error");
  assert.ok(state.aprend[SID(3)].retry_at > Date.now(), "backoff is set");
});

test("a short conversation and a missing card are skipped without calling the model", async () => {
  answer = GOOD;
  lastPrompt = null;
  project("demo4");
  assert.deepEqual(await learnSession(SID(4), { project: "demo4", hilo: null, transcript: transcript("t4", 40) }), {
    ok: true,
    result: "nada",
  });
  const r = await learnSession(SID(5), { project: "no-card", hilo: null, transcript: transcript("t5") });
  assert.deepEqual(r, { ok: false, reason: "sin_ficha" });
  assert.equal(lastPrompt, null, "the model was never called");
});

test("an unchanged answer writes nothing: the same lesson twice is not repeated", async () => {
  const f = project("demo6", HAND);
  answer = GOOD;
  await learnSession(SID(6), { project: "demo6", hilo: null, transcript: transcript("t6") });
  const after1 = [fs.readFileSync(f.card, "utf8"), fs.readFileSync(f.instr, "utf8")];
  const file = transcript("t6");
  fs.appendFileSync(file, `${fs.readFileSync(file, "utf8")}`);
  const again = await learnSession(SID(6), { project: "demo6", hilo: null, transcript: file });
  assert.equal(again.ok && again.result, "sin_cambios");
  assert.deepEqual([fs.readFileSync(f.card, "utf8"), fs.readFileSync(f.instr, "utf8")], after1);
});
