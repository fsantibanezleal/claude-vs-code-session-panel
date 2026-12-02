// The Jefe routes switched ON (jefe.enabled), over HTTP with the panel manager on the fake CLI and the scribe's test model
// hook (no real `claude`). The same routes with the setting off are in jefe-routes-off.test.mjs; Jarvis in jarvis-routes.test.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { removeTree } from "../fixtures/remove-tree.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "jefe-routes-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_KEYBOARD: "0",
  PANEL_GITHUB: "0",
  PANEL_JEFE: "1",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
fs.mkdirSync(path.join(TMP, "claude", "sessions"), { recursive: true });
fs.mkdirSync(path.join(TMP, "projects", "demo", "hilos"), { recursive: true });
fs.writeFileSync(
  path.join(TMP, "projects", "demo", "ficha.md"),
  "# Ficha · Demo\n\n> Actualizada: 2026-01-01\n\n## Estado actual\nTodo bien.\n\n## Hilos\n| Hilo | Sesión | Estado | Bitácora |\n|---|---|---|---|\n| hilo-a | — | Activo | [hilos/hilo-a.md](hilos/hilo-a.md) |\n",
);
fs.writeFileSync(
  path.join(TMP, "projects", "demo", "hilos", "hilo-a.md"),
  "# Hilo: hilo-a\n## Objetivo del hilo\nProbar el jefe\n",
);

const { JEFE, publicConfig } = await import("../../src/config.mjs");
const { createManager, createRegistry } = await import("../../src/panel-cli/manager.mjs");
const { createRouter, send } = await import("../../src/server/http.mjs");
const sessionRoutes = await import("../../src/server/routes/sessions.mjs");
const jefeRoutes = await import("../../src/server/routes/jefe.mjs");
const { setModelForTests } = await import("../../src/projects/scribe.mjs");

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "fake-claude.mjs");
const manager = createManager({
  exe: process.execPath,
  prefix: [FAKE],
  env: { ...process.env },
  registry: createRegistry({ memory: true }),
  idleMs: 0,
});
const router = createRouter({ token: { check: () => true } });
sessionRoutes.register(router, { manager });
jefeRoutes.register(router, { manager });
/**
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {URL} url
 */
async function serve(req, res, url) {
  try {
    if (!(await router.handle(req, res, url))) send(res, 404, "text/plain", "no");
  } catch (e) {
    send(res, 500, "text/plain", `error: ${e instanceof Error ? e.message : String(e)}`);
  }
}
const server = http.createServer((req, res) => serve(req, res, new URL(req.url ?? "/", "http://127.0.0.1")));
await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(undefined)));
const address = server.address();
assert.ok(address && typeof address === "object");
const BASE = `http://127.0.0.1:${address.port}`;
// The model of the Jefe is the scribe's own test hook: the route calls queryModel as in production.
/** @type {unknown} */
let modelAnswer = { accion: "suelto", confianza: 0.3 };
setModelForTests(async () => ({ ok: true, text: JSON.stringify(modelAnswer), cost: 0.001, usage: {} }));

after(async () => {
  setModelForTests(null);
  const pids = manager.owned().flatMap((sid) => manager.state(sid)?.pid ?? []);
  manager.closeAll();
  server.closeAllConnections();
  server.close();
  const until = Date.now() + 5000;
  while (pids.some(isRunning) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  await removeTree(TMP);
});
/** @param {number} pid */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * @typedef {object} RouteOptionReply
 * @property {string} accion
 * @property {string} [proyecto]
 * @property {string} [hilo_nuevo]
 * @property {string} [cwd]
 * @property {{ slug?: string, ficha_path?: string } | null} [info]
 */
/**
 * @typedef {object} Reply
 * @property {boolean} [ok]
 * @property {string} [reason]
 * @property {string} [error]
 * @property {string} [session_id]
 * @property {boolean} [nueva]
 * @property {boolean} [vivo]
 * @property {boolean} [auto]
 * @property {boolean} [cli]
 * @property {string} [fuente]
 * @property {string | null} [anterior]
 * @property {string} [now]
 * @property {RouteOptionReply} [decision]
 * @property {RouteOptionReply} [opcion]
 */
/**
 * @param {string} method
 * @param {string} url
 * @param {object} [body]
 * @returns {Promise<{ status: number, json: Reply }>}
 */
async function call(method, url, body) {
  const r = await fetch(`${BASE}${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: /** @type {Reply} */ (await r.json()) };
}
/**
 * @param {string} sid
 * @param {(e: import("../../src/panel-cli/manager.mjs").PanelEvent) => boolean} pred
 * @returns {Promise<import("../../src/panel-cli/manager.mjs").PanelEvent>}
 */
function waitFor(sid, pred) {
  return new Promise((resolve, reject) => {
    const hit = manager.events(sid).find(pred);
    if (hit) return resolve(hit);
    const t = setTimeout(() => {
      off();
      reject(new Error(`timeout: ${JSON.stringify(manager.events(sid).map((e) => e.tipo))}`));
    }, 8000);
    const off = manager.subscribe(sid, (e) => {
      if (pred(e)) {
        clearTimeout(t);
        off();
        resolve(e);
      }
    });
  });
}
const isTurnEnd = (/** @type {import("../../src/panel-cli/manager.mjs").PanelEvent} */ e) => e.tipo === "fin_turno";

test("the Jefe setting is on and the page is told (public config)", () => {
  assert.equal(JEFE.on, true);
  assert.equal(publicConfig().jefe, true);
});

test("POST /api/jefe routes a message against the fake CLI: decision, options with info, folder, auto", async () => {
  modelAnswer = {
    accion: "hilo_nuevo",
    proyecto: "demo",
    hilo_nuevo: "probar jefe",
    confianza: 0.92,
    motivo: "habla de demo",
    alternativas: [{ accion: "seguir_hilo", proyecto: "demo", hilo: "hilo-a" }],
  };
  const r = await call("POST", "/api/jefe", { texto: "probar el jefe en el proyecto demo" });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.fuente, "modelo");
  assert.equal(r.json.auto, true);
  assert.equal(r.json.cli, true);
  assert.equal(r.json.decision?.accion, "hilo_nuevo");
  assert.equal(r.json.decision?.hilo_nuevo, "probar-jefe");
  assert.equal(r.json.decision?.info?.slug, "demo");
  assert.ok(fs.existsSync(String(r.json.decision?.cwd)), "the folder it would run in exists");
  assert.equal((await call("POST", "/api/jefe", { texto: "x" })).json.reason, "no_text");
});

test("POST /api/jefe/lanzar creates the thread and launches a panel session on the fake CLI", async () => {
  const decision = { accion: "hilo_nuevo", proyecto: "demo", hilo_nuevo: "probar-jefe" };
  const bad = await call("POST", "/api/jefe/lanzar", {
    texto: "t",
    opcion: { accion: "retomar", proyecto: "inventado" },
    prompt: "hola",
  });
  assert.equal(bad.json.reason, "opcion_invalida");
  assert.equal(
    (await call("POST", "/api/jefe/lanzar", { texto: "t", opcion: decision, prompt: "  " })).json.reason,
    "prompt",
  );
  const r = await call("POST", "/api/jefe/lanzar", {
    texto: "probar el jefe",
    opcion: decision,
    prompt: "hola desde el jefe",
    cwd: TMP,
    model: "haiku",
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  const sid = String(r.json.session_id);
  assert.equal(manager.owns(sid), true);
  await waitFor(sid, isTurnEnd);
  assert.ok(fs.existsSync(path.join(TMP, "projects", "demo", "hilos", "probar-jefe.md")), "the thread was created");
  assert.equal(manager.state(sid)?.model, "haiku");
  // A loose chat needs no project.
  const loose = await call("POST", "/api/jefe/lanzar", {
    texto: "t",
    opcion: { accion: "suelto" },
    prompt: "algo suelto",
    cwd: TMP,
  });
  assert.equal(loose.json.ok, true);
  assert.equal(loose.json.opcion?.accion, "suelto");
  await waitFor(String(loose.json.session_id), isTurnEnd);
});
