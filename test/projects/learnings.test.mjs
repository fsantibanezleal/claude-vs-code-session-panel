// Tests of the scribe's learnings (src/projects/learnings.mjs): pure logic that builds the prompts, reads the model's
// answer and applies it to the card and to the instructions (upstream 38a6927 test/aprendizajes).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  applyDontRepeat,
  applyRules,
  buildLearningsPrompt,
  buildProposalPrompt,
  bullets,
  cleanProposal,
  MAX_DONT_REPEAT,
  parseLearnings,
  RULES_SECTION,
} from "../../src/projects/learnings.mjs";

const FICHA = `# Ficha · demo

## Estado actual
Algo.

## En curso / reservas
- (vacío)

## Hilos
| Hilo | Estado | Bitácora |
|---|---|---|
| a | Activo | [hilos/a.md](hilos/a.md) |
`;

/** @param {ReturnType<typeof parseLearnings>} r */
const noRepetir = (r) => (r.ok ? /** @type {string[]} */ (r.no_repetir) : []);

const tmpDir = () => fs.mkdtempSync(path.join(process.env.TEMP ?? os.tmpdir(), "bbbbbbbb-learn-"));

test("parseLearnings: SIN_CAMBIOS, JSON with noise, limits and broken JSON", () => {
  assert.deepEqual(parseLearnings("SIN_CAMBIOS"), { ok: true, sin_cambios: true, no_repetir: null, reglas: [] });
  const r = parseLearnings(
    'Aquí va:\n```json\n{"no_repetir": ["- No usar Stop-Process sin admin (acceso denegado; [2026-12-01])"], "reglas_nuevas": ["Responde siempre en español", "x"]}\n```',
  );
  assert.equal(r.ok, true);
  assert.deepEqual(noRepetir(r), ["No usar Stop-Process sin admin (acceso denegado; [2026-12-01])"]);
  assert.deepEqual(r.ok && r.reglas, ["Responde siempre en español"], "too short lines are dropped");
  const muchas = parseLearnings(
    JSON.stringify({ no_repetir: Array.from({ length: 9 }, (_, i) => `error número ${i} largo`), reglas_nuevas: [] }),
  );
  assert.equal(noRepetir(muchas).length, MAX_DONT_REPEAT);
  assert.equal(
    /** @type {{ sin_cambios?: boolean }} */ (parseLearnings('{"no_repetir": null, "reglas_nuevas": []}')).sin_cambios,
    true,
  );
  assert.equal(parseLearnings("{roto").ok, false);
  assert.equal(/** @type {{ reason?: string }} */ (parseLearnings("nada")).reason, "sin_json");
});

test("applyDontRepeat: creates the section before Hilos, replaces it and does not rewrite an equal one", () => {
  const a = /** @type {string} */ (applyDontRepeat(FICHA, ["Evitar X (falla Y; [2026-12-01])"]));
  assert.ok(a.indexOf("## No repetir") < a.indexOf("## Hilos"));
  assert.deepEqual(bullets(a, "No repetir"), ["Evitar X (falla Y; [2026-12-01])"]);
  assert.ok(a.includes("hilos/a.md"), "the thread table stays");
  assert.equal(applyDontRepeat(a, ["Evitar X (falla Y; [2026-12-01])"]), null, "equal: nothing is written");
  const b = /** @type {string} */ (
    applyDontRepeat(a, ["Evitar X (falla Y; [2026-12-01])", "Hacer Z antes de W (rompe; [2026-12-01])"])
  );
  assert.equal(bullets(b, "No repetir").length, 2);
  assert.equal(b.match(/## No repetir/g)?.length, 1);
  assert.equal(applyDontRepeat(FICHA, null), null);
  assert.equal(applyDontRepeat(FICHA, []), null, "no section and no lines: nothing");
  const sinHilos = /** @type {string} */ (applyDontRepeat("# Ficha\n\n## Estado\nx\n", ["Algo que evitar aquí"]));
  assert.ok(sinHilos.trimEnd().endsWith("- Algo que evitar aquí"));
});

test("applyRules: creates the file, adds to the section, does not duplicate, keeps the hand-written text", () => {
  const a = /** @type {NonNullable<ReturnType<typeof applyRules>>} */ (
    applyRules(null, ["Responde siempre en español"], { project: "demo", fecha: "2026-12-01", sid: "abcdef1234" })
  );
  assert.equal(a.added, 1);
  assert.ok(a.text.startsWith("# Instrucciones · demo"));
  assert.deepEqual(bullets(a.text, RULES_SECTION), ["Responde siempre en español ([2026-12-01], chat abcdef12)"]);
  assert.equal(
    applyRules(a.text, ["responde SIEMPRE en espanol."], { project: "demo", fecha: "2026-12-02" }),
    null,
    "duplicate (no accents, no capitals)",
  );
  const mano = "# Instrucciones · demo\n\n## Convenciones\n- No toques la rama main\n";
  const b = /** @type {NonNullable<ReturnType<typeof applyRules>>} */ (
    applyRules(mano, ["No toques la rama main", "Corre npm test antes de cada commit"], {
      project: "demo",
      fecha: "2026-12-01",
    })
  );
  assert.equal(b.added, 1, "what is already written by hand is not repeated");
  assert.ok(b.text.startsWith(mano.trimEnd()), "the hand-written text stays the same");
  const c = /** @type {NonNullable<ReturnType<typeof applyRules>>} */ (
    applyRules(b.text, ["Usa pnpm en vez de npm"], { project: "demo", fecha: "2026-12-03" })
  );
  assert.deepEqual(
    bullets(c.text, RULES_SECTION).map((l) => l.split(" (")[0]),
    ["Corre npm test antes de cada commit", "Usa pnpm en vez de npm"],
  );
  assert.equal(c.text.match(/## Reglas aprendidas/g)?.length, 1);
  assert.equal(
    applyRules("", ["Una regla bastante larga"], { project: "demo", fecha: "2026-12-01", max: 20 }),
    null,
    "it would go past the limit",
  );
});

test("prompts: the main session asks for no_repetir, a thread does not; the proposal keeps Reglas aprendidas", () => {
  const p = buildLearningsPrompt({
    project: "demo",
    sid: "abcdef1234",
    principal: true,
    noRepetir: ["A evitar"],
    reglas: [],
    texto: "USUARIO: hola",
    fecha: "2026-12-01",
  });
  assert.match(p, /"no_repetir": \[\.\.\.\] o null/);
  assert.match(p, /- A evitar/);
  const h = buildLearningsPrompt({
    project: "demo",
    sid: "abcdef1234",
    principal: false,
    texto: "x",
    fecha: "2026-12-01",
  });
  assert.match(h, /SIEMPRE null/);
  const q = buildProposalPrompt({
    project: "demo",
    ficha: "# Ficha",
    hilos: [{ nombre: "a", texto: "# Hilo a" }],
    actual: "",
  });
  assert.match(q, /Reglas aprendidas/);
  assert.match(q, /<hilo nombre="a">/);
  assert.equal(cleanProposal("```markdown\n# Instrucciones · demo\n- x\n```", "demo"), "# Instrucciones · demo\n- x\n");
  assert.ok(cleanProposal("- solo una regla", "demo").startsWith("# Instrucciones · demo"));
});

test("a malformed model answer changes no file: nothing parses into an edit", () => {
  const dir = tmpDir();
  try {
    const ficha = path.join(dir, "ficha.md");
    const instr = path.join(dir, "instrucciones.md");
    fs.writeFileSync(ficha, FICHA, "utf8");
    fs.writeFileSync(instr, "# Instrucciones · demo\n\n## Convenciones\n- A mano\n", "utf8");
    const before = [fs.readFileSync(ficha, "utf8"), fs.readFileSync(instr, "utf8")];
    for (const raw of [
      "",
      "nada",
      "{roto",
      "} {",
      '{"no_repetir": "texto", "reglas_nuevas": "texto"}',
      "[1,2,3]",
      undefined,
    ]) {
      const a = parseLearnings(raw);
      // The scribe writes only when the answer parsed and an edit came out; both must be empty here.
      const f = a.ok ? applyDontRepeat(before[0], a.no_repetir) : null;
      const i =
        a.ok && a.reglas.length ? applyRules(before[1], a.reglas, { project: "demo", fecha: "2026-12-01" }) : null;
      assert.equal(f, null, `card edit for ${JSON.stringify(raw)}`);
      assert.equal(i, null, `instructions edit for ${JSON.stringify(raw)}`);
    }
    assert.deepEqual([fs.readFileSync(ficha, "utf8"), fs.readFileSync(instr, "utf8")], before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rules and lessons applied to a temporary card and instructions file keep every hand-written line", () => {
  const dir = tmpDir();
  try {
    const ficha = path.join(dir, "ficha.md");
    const instr = path.join(dir, "instrucciones.md");
    fs.writeFileSync(ficha, FICHA, "utf8");
    const a = parseLearnings(
      JSON.stringify({
        no_repetir: ["No correr npm install en la raíz (rompe el lock; [2026-12-01])"],
        reglas_nuevas: ["Nunca toques la rama main"],
      }),
    );
    assert.ok(a.ok && a.no_repetir);
    fs.writeFileSync(ficha, /** @type {string} */ (applyDontRepeat(FICHA, a.no_repetir)), "utf8");
    const r = applyRules(null, a.reglas, { project: "demo", fecha: "2026-12-01", sid: "0123456789abcdef" });
    assert.ok(r);
    fs.writeFileSync(instr, r.text, "utf8");
    assert.match(fs.readFileSync(ficha, "utf8"), /## No repetir\n- No correr npm install/);
    assert.match(
      fs.readFileSync(instr, "utf8"),
      /## Reglas aprendidas\n> .*\n\n- Nunca toques la rama main \(\[2026-12-01\], chat 01234567\)/,
    );
    assert.ok(fs.readFileSync(ficha, "utf8").includes("| a | Activo |"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
