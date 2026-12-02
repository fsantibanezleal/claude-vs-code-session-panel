// The scribe keeps "Errores y lo que se probó (no repetir)" in each thread and "No repetir" in the card (upstream
// 302baab). The prompts are the contract with the model: these tests pin the rules the scribe is given.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-prompts-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.PANEL_PROJECTS_DIR = path.join(DIR, "projects");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_SCRIBE = "0";
process.env.PANEL_PROJECTS_GIT = "0";
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { buildPrompt, buildFichaPrompt } = await import("../../src/projects/scribe.mjs");

const SID = "bbbbbbbb-0000-4000-8000-000000000051";

test("the thread prompt asks for the errors section, keeps failed attempts and bounds it to 10 lines", () => {
  const p = buildPrompt({ project: "p", hilo: "h", sid: SID, transcript: "t.jsonl", current: "", delta: "x" });
  assert.match(p, /## Errores y lo que se probo \(no repetir\)/);
  assert.match(p, /Los errores y los intentos fallidos SI valen: van a "Errores y lo que se probo"/);
  assert.doesNotMatch(p, /pruebas sin resultado/, "failed tests are no longer thrown away");
  assert.match(p, /8\. "Errores y lo que se probo \(no repetir\)": una linea por problema/);
  assert.match(p, /Maximo 10 lineas/);
  // The section sits between the blockers and "Que toca este hilo".
  assert.ok(p.indexOf("## Pendientes y bloqueos") < p.indexOf("## Errores y lo que se probo (no repetir)"));
  assert.ok(p.indexOf("## Errores y lo que se probo (no repetir)") < p.indexOf("## Que toca este hilo"));
});

test("the card prompt asks for a No repetir section of at most 6 lines, fed by the thread's errors section", () => {
  const thread = buildFichaPrompt({
    project: "p",
    fuente: { tipo: "hilo", nombre: "h", texto: "t" },
    ficha: "# Ficha\n",
    fecha: "2026-12-01",
  });
  assert.match(thread, /8\. Seccion "## No repetir" \(creala antes de "## Hilos" si no existe\)/);
  assert.match(thread, /el hilo registra en "Errores y lo que se probo"/);
  assert.match(thread, /Maximo 6 lineas/);
  const chat = buildFichaPrompt({
    project: "p",
    fuente: { tipo: "conversacion", nombre: SID.slice(0, 8), texto: "t" },
    ficha: "# Ficha\n",
    fecha: "2026-12-01",
  });
  assert.match(chat, /aparecen en la conversacion/);
  assert.doesNotMatch(chat, /el hilo registra en/);
});
