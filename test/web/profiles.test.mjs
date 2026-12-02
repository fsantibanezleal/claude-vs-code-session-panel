// Task profiles of the front end (src/web/js/profiles.js): no DOM, so they run under node:test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inVsCode, PROFILES, profile, suggestProfile } from "../../src/web/js/profiles.js";

test("every profile names a model, an effort and why", () => {
  assert.deepEqual(
    PROFILES.map((p) => p.id),
    ["mecanica", "consulta", "implementacion", "dificil", "general"],
  );
  for (const p of PROFILES) {
    assert.ok(p.model && p.effort && p.why && p.name, p.id);
  }
  assert.deepEqual(
    PROFILES.map((p) => [p.model, p.effort]),
    [
      ["sonnet", "medium"],
      ["sonnet", "low"],
      ["opusplan", "medium"],
      ["opus", "high"],
      ["opus", "medium"],
    ],
  );
});

test("profile() falls back to the general profile", () => {
  assert.equal(profile("dificil").model, "opus");
  assert.equal(profile("no-such-profile").id, "general");
  assert.equal(profile("").id, "general");
});

test("the profile with most signal words wins and says how many", () => {
  const impl = suggestProfile("Implementa un endpoint nuevo y agrega tests");
  assert.equal(impl.id, "implementacion");
  assert.equal(impl.points.implementacion, 3);
  assert.equal(impl.reason, "3 palabra(s) de «Implementación»");

  const hard = suggestProfile("Arquitectura del módulo: revisar el ADR");
  assert.equal(hard.id, "dificil");
  assert.equal(hard.points.dificil, 2);

  assert.equal(suggestProfile("Prepara la presentación y la plantilla en Excel").id, "mecanica");
  assert.equal(suggestProfile("Busca dónde está el archivo de configuración").id, "consulta");
});

test("no signal or a tie suggests general", () => {
  assert.deepEqual(suggestProfile("hola"), {
    id: "general",
    points: { dificil: 0, implementacion: 0, mecanica: 0, consulta: 0 },
    reason: "sin señales claras",
  });
  // one word of "consulta" and one of "implementacion": a tie
  assert.equal(suggestProfile("busca y arregla").id, "general");
  assert.equal(suggestProfile("").id, "general");
  assert.equal(suggestProfile(null).id, "general");
  assert.equal(suggestProfile(undefined).id, "general");
});

test("repeated calls give the same answer (the signal patterns keep no state)", () => {
  const a = suggestProfile("refactor y fix del bug, con test");
  const b = suggestProfile("refactor y fix del bug, con test");
  assert.deepEqual(a, b);
  assert.equal(a.id, "implementacion");
});

test("inVsCode says what to type to set the model and the effort", () => {
  assert.equal(inVsCode(profile("implementacion")), "/model opusplan y /effort medium");
  assert.equal(inVsCode(profile("mecanica")), "/model sonnet y /effort medium");
  assert.equal(inVsCode(profile("dificil")), "/model opus y /effort high");
});
