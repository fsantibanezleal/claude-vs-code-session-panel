// Etiqueta «Tú:» de los resultados de busqueda: la pagina debe comparar con el valor de `role` que el servidor
// envia de verdad (src/buscar.mjs). La pagina del telefono (src/static/m.js) comparaba con "user", que el servidor
// nunca envia, asi que tus propias lineas salian sin etiqueta.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-buscar-rol-"));
const CLAUDE = path.join(TMP, "claude");
Object.assign(process.env, { PANEL_CONFIG: path.join(TMP, "no-config.json"), PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"), PANEL_SCRIBE: "0", CLAUDE_CONFIG_DIR: CLAUDE });
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const ID = "aaaaaaaa-0000-4000-8000-000000000001";
const linea = (type, text) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content: [{ type: "text", text }] } });
const proyecto = path.join(CLAUDE, "projects", "d--trabajo-demo");
fs.mkdirSync(proyecto, { recursive: true });
fs.writeFileSync(path.join(proyecto, `${ID}.jsonl`), `${linea("user", "revisa la zanahoria")}\n${linea("assistant", "la zanahoria esta lista")}\n`);
const { searchTranscripts } = await import("../src/buscar.mjs");

const ROL_PROPIO = (async () => {
  const r = await searchTranscripts("zanahoria", { days: 1 });
  const hits = r.results[0]?.hits ?? [];
  assert.equal(hits.length, 2, "el servidor devuelve la linea propia y la de Claude");
  return hits.map((h) => h.role);
})();

test("el servidor envia un rol distinto para tus lineas y para las de Claude", async () => {
  const roles = await ROL_PROPIO;
  assert.equal(new Set(roles).size, 2);
  assert.ok(roles.includes("claude"));
});

test("la pagina del telefono etiqueta «Tú:» con el rol que el servidor envia para tus lineas", async () => {
  const [propio] = (await ROL_PROPIO).filter((r) => r !== "claude");
  const src = fs.readFileSync(new URL("../src/static/m.js", import.meta.url), "utf8");
  const m = src.match(/h\.role === ("[^"]*") \? "<b>Tú:<\/b> "/);
  assert.ok(m, "la pagina de busqueda del telefono pone la etiqueta «Tú:» segun h.role");
  assert.equal(JSON.parse(m[1]), propio);
});

test("la pagina del escritorio marca tus lineas con el mismo rol", async () => {
  const [propio] = (await ROL_PROPIO).filter((r) => r !== "claude");
  const src = fs.readFileSync(new URL("../src/static/buscar.js", import.meta.url), "utf8");
  const m = src.match(/h\.role === ("[^"]*") \? "me"/);
  assert.ok(m, "la pagina de busqueda del escritorio marca tus lineas segun h.role");
  assert.equal(JSON.parse(m[1]), propio);
});
