// La limpieza de adjuntos borra solo lo que escribió el panel: carpetas de sesión y archivos con su marca de fecha.
// La carpeta de adjuntos es configurable (attachmentsDir): lo demás puede ser del usuario.
//   npm test
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "adjuntos-limpieza-test-"));
process.env.PANEL_CONFIG = path.join(ROOT, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { guardarAdjunto } = await import("../src/adjuntos.mjs");
const SID = "aaaaaaaa-0000-4000-8000-0000000000aa";
const OTRA = "bbbbbbbb-0000-4000-8000-0000000000bb";
let n = 0;
const nueva = () => path.join(ROOT, `adjuntos-${++n}`);
const viejo = (f) => { const t = new Date(Date.now() - 40 * 86400e3); fs.utimesSync(f, t, t); };
const poner = (dir, rel) => {
  const f = path.join(dir, ...rel.split("/"));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "x");
  viejo(f);
  return f;
};

test("precondición: guardar un adjunto limpia los archivos viejos que escribió el panel", () => {
  const dir = nueva();
  const delPanel = poner(dir, `${OTRA}/20250101-000000_viejo.png`);
  const r = guardarAdjunto(SID, "nuevo.png", Buffer.from("y"), { dir });
  assert.equal(r.ok, true);
  assert.ok(!fs.existsSync(delPanel), "un archivo viejo que escribió el panel se borra");
});

test("la limpieza deja lo que no escribió el panel", () => {
  const dir = nueva();
  const delUsuario = poner(dir, "notas/notas-viejas.txt");
  const enSesion = poner(dir, `${OTRA}/mio.txt`);
  const hondo = poner(dir, "notas/sub/20250101-000000_x.txt");
  assert.equal(guardarAdjunto(SID, "nuevo.png", Buffer.from("y"), { dir }).ok, true);
  assert.ok(fs.existsSync(delUsuario), "una carpeta que no es de sesión no se toca");
  assert.ok(fs.existsSync(enSesion), "un archivo sin la marca del panel no se toca, ni dentro de una carpeta de sesión");
  assert.ok(fs.existsSync(hondo), "ni con un nombre parecido al del panel fuera de una carpeta de sesión");
});
