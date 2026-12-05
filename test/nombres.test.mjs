// Nombres de proyecto e hilo: un nombre que empieza con punto ("..", ".", ".git") nunca llega a armar una ruta.
//   npm test
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// ROOT/flujos es la carpeta de proyectos; ROOT queda fuera de ella (alli caeria un "..").
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "nombres-test-"));
const FLUJOS = path.join(ROOT, "flujos");
fs.mkdirSync(FLUJOS, { recursive: true });
process.env.PANEL_PROJECTS_DIR = FLUJOS;
process.env.PANEL_DATA_DIR = path.join(ROOT, "data");
process.env.PANEL_CONFIG = path.join(ROOT, "no-config.json");
process.env.PANEL_SCRIBE = "0";
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const C = await import("../src/flujos/cambios.mjs");
const H = await import("../src/herencia.mjs");

const PADRE = "aaaaaaaa-1111-4000-8000-000000000001";
const DOT_NAMES = ["..", ".", ".git"];
const FICHA = "# Ficha · fuera\n\n## Hilos\n| Hilo | Sesión | Estado | Bitácora |\n|---|---|---|---|\n";

// Una ficha.md en la carpeta que cada nombre con punto resuelve, para que la comprobación de existencia no los frene.
for (const n of DOT_NAMES) {
  const dir = path.join(FLUJOS, n);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "ficha.md"), FICHA, "utf8");
}

test("precondición: los nombres con punto pasan la comprobación de existencia y un nombre normal funciona", () => {
  for (const n of DOT_NAMES) assert.ok(fs.existsSync(path.join(FLUJOS, n, "ficha.md")), `hay ficha.md en ${n}`);
  assert.equal(path.resolve(FLUJOS, "..", "ficha.md"), path.join(ROOT, "ficha.md"));
  assert.equal(C.createProyecto("proy_ok", "Proyecto").ok, true);
  assert.equal(C.createHilo("proy_ok", "hilo-ok").ok, true);
  assert.equal(C.setEtiquetas("proy_ok", ["etiqueta"]).ok, true);
  assert.equal(C.setHiloResuelto("proy_ok", "hilo-ok", true).ok, true);
  assert.equal(H.registrarHerencia({ parent: PADRE, project: "proy_ok", hilo: "hilo-ok" }).ok, true);
});

test("crear hilo, etiquetas y estado de hilo rechazan un proyecto que empieza con punto y no escriben fuera", () => {
  for (const n of DOT_NAMES) {
    assert.equal(C.createHilo(n, "hilo-x").ok, false, `createHilo(${n})`);
    assert.equal(C.setEtiquetas(n, ["x"]).ok, false, `setEtiquetas(${n})`);
    assert.equal(C.setHiloResuelto(n, "hilo-x", true).ok, false, `setHiloResuelto(${n})`);
    assert.ok(!fs.existsSync(path.join(FLUJOS, n, "hilos", "hilo-x.md")), `no hilo escrito en ${n}`);
    assert.ok(!fs.existsSync(path.join(FLUJOS, n, "proyecto.json")), `no proyecto.json escrito en ${n}`);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, "hilos")), "nada en la carpeta que contiene a flujos");
  assert.ok(!fs.existsSync(path.join(ROOT, "proyecto.json")));
});

test("un hilo que empieza con punto se rechaza al marcarlo y al asignar una sesión", () => {
  for (const n of DOT_NAMES) assert.equal(C.setHiloResuelto("proy_ok", n, true).ok, false, `hilo ${n}`);
  assert.equal(C.asignarSesion("proy_ok", PADRE, "..").ok, false);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(FLUJOS, "proy_ok", "proyecto.json"), "utf8")).hilos ?? {}), ["hilo-ok"]);
});

test("registrar una herencia rechaza proyecto o hilo que empieza con punto", () => {
  for (const n of DOT_NAMES) {
    assert.equal(H.registrarHerencia({ parent: PADRE, project: n, hilo: "hilo-ok" }).reason, "parametros", `proyecto ${n}`);
    assert.equal(H.registrarHerencia({ parent: PADRE, project: "proy_ok", hilo: n }).reason, "parametros", `hilo ${n}`);
  }
});
