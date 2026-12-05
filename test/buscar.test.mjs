// Busqueda en las conversaciones (src/buscar.mjs): no bloquea el servidor y avisa cuando se corta por tiempo.
// Antes leia cada transcript de forma sincrona y su limite de 8 s solo se miraba tras un archivo con coincidencias:
// una palabra rara sobre muchas transcripciones congelaba todo el panel.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-buscar-"));
const CLAUDE = path.join(TMP, "claude");
Object.assign(process.env, { PANEL_CONFIG: path.join(TMP, "no-config.json"), PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"), PANEL_SCRIBE: "0", CLAUDE_CONFIG_DIR: CLAUDE });
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const ID = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const linea = (type, text) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content: [{ type: "text", text }] } });
const proyecto = path.join(CLAUDE, "projects", "d--trabajo-demo");
fs.mkdirSync(proyecto, { recursive: true });
for (let i = 1; i <= 30; i++) {
  const texto = i === 7 ? "el plan de la zanahoria esta listo" : "nada que ver aqui";
  fs.writeFileSync(path.join(proyecto, `${ID(i)}.jsonl`), `${linea("user", texto)}\n${linea("assistant", "ok")}\n`);
}
const { searchTranscripts } = await import("../src/buscar.mjs");

test("la busqueda encuentra la unica transcripcion que coincide y conserva los campos de siempre", async () => {
  const r = await searchTranscripts("zanahoria", { days: 1 });
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].session_id, ID(7));
  assert.equal(r.scanned, 30);
  assert.deepEqual(r.terms, ["zanahoria"]);
  assert.equal(r.days, 1);
  assert.equal(typeof r.ms, "number");
  assert.equal(r.read, 30, "sin plazo vencido lee todos los archivos");
  assert.equal(r.truncated, false);
});

test("sin carpeta de transcripciones no falla: no hay nada que buscar", async () => {
  const sin = fs.mkdtempSync(path.join(os.tmpdir(), "panel-buscar-vacio-"));
  try {
    const r = await new Promise((resolve, reject) => {
      // El modulo lee CLAUDE_HOME al importarse: se prueba en un proceso aparte con otra carpeta.
      import("node:child_process").then(({ execFile }) => execFile(process.execPath,
        ["--input-type=module", "-e", `const { searchTranscripts } = await import(${JSON.stringify(new URL("../src/buscar.mjs", import.meta.url).href)}); console.log(JSON.stringify(await searchTranscripts("zanahoria", { days: 1 })));`],
        { env: { ...process.env, CLAUDE_CONFIG_DIR: sin } }, (e, out) => (e ? reject(e) : resolve(JSON.parse(out)))));
    });
    assert.deepEqual(r.results, []);
    assert.equal(r.truncated, false);
  } finally { fs.rmSync(sin, { recursive: true, force: true }); }
});

test("al vencer el plazo se detiene antes de leer el siguiente archivo y lo dice, aunque aun no haya coincidencias", async () => {
  const r = await searchTranscripts("palabra-que-no-existe", { days: 1, deadlineMs: 0 });
  assert.equal(r.truncated, true);
  assert.equal(r.read, 0);
  assert.ok(r.read < r.scanned, `leyo ${r.read} de ${r.scanned} antes de parar`);
});

test("las dos paginas avisan cuando la busqueda se corto: el escritorio y el telefono leen truncated y read", () => {
  // Las paginas necesitan un DOM para cargarse: se revisa su codigo fuente.
  const fuente = (f) => fs.readFileSync(new URL(`../src/static/${f}`, import.meta.url), "utf8");
  for (const f of ["buscar.js", "m.js"]) {
    const src = fuente(f);
    assert.match(src, /\.truncated/, `${f} lee truncated`);
    assert.match(src, /\.read\b/, `${f} lee read`);
    assert.match(src, /[Bb]úsqueda cortada/, `${f} muestra el aviso`);
  }
});

test("la busqueda cede el turno entre archivos: el servidor sigue respondiendo", async () => {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  await searchTranscripts("palabra-que-no-existe", { days: 1 });
  clearInterval(timer);
  assert.ok(ticks > 0, "otro trabajo corrio mientras se buscaba");
});
