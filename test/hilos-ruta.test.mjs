// Los archivos de hilo nunca salen de hilos/: una fila de la tabla «Hilos» con "../" en el nombre no se vuelve ruta,
// y el escritor del escribano rechaza cualquier ruta que caiga fuera.
//   npm test
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "hilos-ruta-test-"));
const FLUJOS = path.join(ROOT, "flujos");
fs.mkdirSync(FLUJOS, { recursive: true });
process.env.PANEL_PROJECTS_DIR = FLUJOS;
process.env.PANEL_DATA_DIR = path.join(ROOT, "data");
process.env.PANEL_CONFIG = path.join(ROOT, "no-config.json");
process.env.PANEL_SCRIBE = "0";
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { listFlujos } = await import("../src/flujos/modelo.mjs");
const C = await import("../src/flujos/cambios.mjs");

const FICHA = `# Ficha · demo

## Estado actual
En curso.

## Hilos
| Hilo | Sesión | Estado | Bitácora |
|---|---|---|---|
| ../../escape | abcd1234 | Activo | |
| ..\..\escape2 | abcd1235 | Activo | |
| ok-thread | abcd5678 | Activo | |
| Migración 2 | abcd9999 | Activo | |
`;
fs.mkdirSync(path.join(FLUJOS, "demo", "hilos"), { recursive: true });
fs.writeFileSync(path.join(FLUJOS, "demo", "ficha.md"), FICHA, "utf8");

test("precondición: el proyecto se lista, la fila válida se conserva y el escritor escribe dentro de hilos/", () => {
  const p = listFlujos([]).projects.find((x) => x.slug === "demo");
  assert.ok(p, "el proyecto aparece en la lista");
  assert.ok(p.hilos.some((h) => h.file === "ok-thread.md"), "la fila válida se conserva");
  assert.ok(p.hilos.some((h) => h.file === "Migración 2.md"), "un nombre con acento y espacio sigue siendo un archivo válido");
  C.writeHiloEscriba("demo", "ok-thread.md", "# Hilo: ok-thread\n");
  assert.ok(fs.existsSync(path.join(FLUJOS, "demo", "hilos", "ok-thread.md")));
});

test("una fila de la tabla Hilos con ../ en el nombre no se vuelve un archivo de hilo", () => {
  const p = listFlujos([]).projects.find((x) => x.slug === "demo");
  for (const h of p.hilos) {
    assert.equal(path.basename(String(h.file)), h.file, `el archivo "${h.file}" no tiene carpeta`);
    assert.ok(!/[\\/]/.test(String(h.file)) && !String(h.file).startsWith("."), `el archivo "${h.file}" es un nombre simple`);
  }
});

test("el escritor del escribano rechaza un hilo o un proyecto que salga de la carpeta de proyectos", () => {
  const afuera = [path.join(FLUJOS, "escape.md"), path.join(ROOT, "escape.md"), path.join(ROOT, "x", "hilos", "a.md"), path.join(ROOT, "hilos", "a.md")];
  fs.writeFileSync(path.join(ROOT, "ficha.md"), FICHA, "utf8");
  for (const [project, file] of [["demo", "../../escape.md"], ["demo", "..\..\escape.md"], ["../x", "a.md"], ["..", "a.md"]]) {
    assert.throws(() => C.writeHiloEscriba(project, file, "# Hilo: x\n"), /ruta de hilo no válida/, `${project}/hilos/${file}`);
  }
  for (const f of afuera) assert.ok(!fs.existsSync(f), `no se escribió nada en ${f}`);
});
