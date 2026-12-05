// Fechas locales: el mes y el día de los costos, las fechas de «sueltos» y el journal del historial usan el calendario
// de la máquina, no un corte del ISO en UTC. La zona se fija en UTC-3 (sin horario de verano) para todo el archivo:
// las últimas tres horas de un mes (UTC) siguen siendo de ese mes (hora local).
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TZ = "Etc/GMT+3";   // UTC-3, antes de construir cualquier Date
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-fechas-"));
Object.assign(process.env, { PANEL_CONFIG: path.join(TMP, "no-config.json"), PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"), PANEL_SCRIBE: "0", CLAUDE_CONFIG_DIR: path.join(TMP, "claude") });
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const { analizarMes } = await import("../src/costos.mjs");
const { armarIndice } = await import("../src/flujos/sueltos.mjs");
const H = await import("../src/flujos/historial.mjs");
const { createRouter, createToken } = await import("../src/http/base.mjs");
const rutasSesiones = await import("../src/rutas/sesiones.mjs");
const rutasFlujos = await import("../src/rutas/flujos.mjs");

// 01:30 UTC del primer día de diciembre = 22:30 del 30 de noviembre en esta zona.
const INSTANTE = Date.parse("2026-12-01T01:30:00Z");
/** Corre fn con el reloj en INSTANTE. */
async function conReloj(fn) {
  mock.timers.enable({ apis: ["Date"], now: INSTANTE });
  try { return await fn(); } finally { mock.timers.reset(); }
}
const router = createRouter({ token: createToken() });
rutasSesiones.register(router);
rutasFlujos.register(router);
/** GET a una ruta del panel, sin red. */
async function pedir(ruta) {
  const res = { code: 0, body: "", writeHead(code) { this.code = code; }, end(b) { this.body = String(b ?? ""); } };
  const url = new URL(ruta, "http://127.0.0.1:7820");
  assert.equal(await router.handle({ method: "GET", headers: {} }, res, url), true, `la ruta ${url.pathname} existe`);
  return { code: res.code, json: JSON.parse(res.body) };
}

test("la zona de este archivo es UTC-3", () => {
  assert.equal(new Date().getTimezoneOffset(), 180);
});

// ---------- costos del mes ----------
const SID = "aaaaaaaa-0000-4000-8000-000000000077";
const PROJ = path.join(TMP, "claude", "projects", "C--repo");
fs.mkdirSync(PROJ, { recursive: true });
const asst = (ts, id) => JSON.stringify({ type: "assistant", sessionId: SID, message: { id, model: "claude-opus-5-5", role: "assistant",
  content: [{ type: "text", text: "ok" }], usage: { input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }, timestamp: ts });
const user = (ts, text) => JSON.stringify({ type: "user", sessionId: SID, message: { role: "user", content: text }, timestamp: ts });
fs.writeFileSync(path.join(PROJ, `${SID}.jsonl`), [
  user("2026-12-01T01:00:00Z", "ultimo mensaje de noviembre"),    // 22:00 del 30 de noviembre, hora local
  asst("2026-12-01T01:30:00Z", "msg_nov"),                        // 22:30 del 30 de noviembre: noviembre
  user("2026-12-01T04:00:00Z", "primero de diciembre"),           // 01:00 del 1 de diciembre, hora local
  asst("2026-12-01T04:00:10Z", "msg_dic"),                        // diciembre
].join("\n") + "\n");
const RAIZ = path.join(TMP, "claude", "projects");

test("precondición: el análisis lee la transcripción de prueba (todas las llamadas del par de meses)", () => {
  const nov = analizarMes("2026-11", { raiz: RAIZ, ttlMin: 60, forzar: true });
  const dic = analizarMes("2026-12", { raiz: RAIZ, ttlMin: 60, forzar: true });
  assert.equal(nov.llamadas + dic.llamadas, 2, "las dos llamadas caen en uno de los dos meses");
});

test("analizarMes: las últimas horas de un mes (UTC) cuentan en ese mes, por hora local", () => {
  const nov = analizarMes("2026-11", { raiz: RAIZ, ttlMin: 60, forzar: true });
  assert.equal(nov.llamadas, 1, "la llamada de las 22:30 del 30 de noviembre es de noviembre");
  assert.equal(nov.mensajes, 1);
  assert.deepEqual(Object.keys(nov.por_dia), ["2026-11-30"], "agrupado por día local");
  const dic = analizarMes("2026-12", { raiz: RAIZ, ttlMin: 60, forzar: true });
  assert.equal(dic.llamadas, 1, "la llamada de la 01:00 del 1 de diciembre es de diciembre");
  assert.equal(dic.mensajes, 1);
  assert.deepEqual(Object.keys(dic.por_dia), ["2026-12-01"]);
});

test("GET /api/costos y /api/flujos/costos sin «mes» usan el mes local", async () => {
  const sabido = await pedir("/api/costos?mes=2026-11");
  assert.equal(sabido.code, 200, "precondición: la ruta responde con un mes dado");
  assert.equal(sabido.json.mes, "2026-11");
  const costos = await conReloj(() => pedir("/api/costos"));
  assert.equal(costos.json.mes, "2026-11", "en UTC ya es diciembre, pero localmente es 30 de noviembre");
  const porProyecto = await conReloj(() => pedir("/api/flujos/costos"));
  assert.equal(porProyecto.json.mes, "2026-11");
});

// ---------- sueltos ----------
test("el índice de sueltos muestra el día local", () => {
  const md = armarIndice({ "bbbbbbbb-0000-4000-8000-000000000001": { fecha: "2026-12-01T01:30:00Z", repo: "r", tema: "t", resumen: "x" } }, "2026-12-01 10:00");
  assert.match(md, /\| 2026-11-30 \| `bbbbbbbb`/);
});

// ---------- journal del historial ----------
test("el journal del historial va al archivo del mes local", async () => {
  H.registrar({ accion: "prueba_fechas", actor: "sistema" });          // reloj real: el archivo del mes en curso existe
  const dir = path.join(TMP, "projects", ".historial");
  assert.ok(fs.readdirSync(dir).length >= 1, "precondición: registrar() escribe en .historial");
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
  await conReloj(() => H.registrar({ accion: "prueba_fechas", actor: "sistema" }));
  assert.deepEqual(fs.readdirSync(dir), ["2026-11.jsonl"]);
});

// ---------- ayudas compartidas con el front ----------
test("fechas.js: día y mes locales de un ISO; una fecha sin hora no se corre", async () => {
  const { diaDe, mesDe, mesLocal, mesVecino } = await import("../src/static/fechas.js");
  assert.equal(diaDe("2026-12-01T01:30:00Z"), "2026-11-30");
  assert.equal(mesDe("2026-12-01T01:30:00Z"), "2026-11");
  assert.equal(diaDe("2026-12-01T04:00:00Z"), "2026-12-01");
  assert.equal(diaDe("2026-11-30"), "2026-11-30", "una fecha sin hora ya es un día del calendario");
  assert.equal(diaDe("no es fecha"), "");
  assert.equal(diaDe(null), "");
  assert.equal(mesLocal(new Date(2026, 10, 30, 23, 59)), "2026-11");
  assert.equal(await conReloj(() => mesLocal()), "2026-11");
  assert.equal(mesVecino("2026-12", -1), "2026-11");
  assert.equal(mesVecino("2026-01", -1), "2025-12");
  assert.equal(mesVecino("2026-11", 1), "2026-12");
});
