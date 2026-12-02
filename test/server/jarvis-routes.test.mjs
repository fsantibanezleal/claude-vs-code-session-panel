// The Jarvis routes switched ON (jarvis.enabled, voice.enabled, voice.approvals), over HTTP with the panel manager on the
// fake CLI (no real `claude`, no microphone), and the safety rules of the port: Jarvis is never auto-accepted and never
// "remembers" a permission, and an answer by voice is fenced. With everything off: jefe-routes-off.test.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { removeTree } from "../fixtures/remove-tree.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "jefe-routes-"));
const PORT = 40000 + Math.floor(Math.random() * 20000);
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_KEYBOARD: "0",
  PANEL_GITHUB: "0",
  PANEL_JARVIS: "1",
  PANEL_VOICE: "1",
  PANEL_VOICE_APPROVALS: "1",
  PANEL_PORT: String(PORT),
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

const { JARVIS, VOICE, publicConfig } = await import("../../src/config.mjs");
const { createManager, createRegistry } = await import("../../src/panel-cli/manager.mjs");
const { createRouter, send } = await import("../../src/server/http.mjs");
const sessionRoutes = await import("../../src/server/routes/sessions.mjs");
const jarvisRoutes = await import("../../src/server/routes/jarvis.mjs");
const L = await import("../../src/server/lan.mjs");
const { setAutoAcceptAll } = await import("../../src/automation/auto-accept.mjs");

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
jarvisRoutes.register(router, { manager });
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

after(async () => {
  await L.setLan(false);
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
const isPermission = (/** @type {import("../../src/panel-cli/manager.mjs").PanelEvent} */ e) => e.tipo === "permiso";
const isTurnEnd = (/** @type {import("../../src/panel-cli/manager.mjs").PanelEvent} */ e) => e.tipo === "fin_turno";

test("the Jarvis and voice settings are on and the page is told (public config)", () => {
  assert.deepEqual([JARVIS.on, VOICE.on, VOICE.approvals], [true, true, true]);
  const c = publicConfig();
  assert.deepEqual([c.jarvis, c.voz, c.voz_permisos], [true, true, true]);
});

test("Jarvis routes: status, first message creates the session, the next one reuses it, new conversation forgets it", async () => {
  const none = await call("GET", "/api/jarvis");
  assert.deepEqual([none.json.ok, none.json.session_id], [true, null]);
  const a = await call("POST", "/api/jarvis", { texto: "¿qué me espera?" });
  assert.equal(a.json.ok, true);
  assert.equal(a.json.nueva, true);
  const sid = String(a.json.session_id);
  await waitFor(sid, isTurnEnd);
  assert.equal(manager.state(sid)?.modo, "default");
  assert.ok(
    (manager.state(sid)?.reglas ?? []).some((r) => r.startsWith("Bash(node ") && r.endsWith("pendientes:*)")),
    "the reads are allowed from the start",
  );
  const b = await call("POST", "/api/jarvis", { texto: "otra cosa" });
  assert.equal(b.json.nueva, false);
  assert.equal(b.json.session_id, sid);
  const st = await call("GET", "/api/jarvis");
  assert.equal(st.json.session_id, sid);
  assert.equal(st.json.vivo, true);
  assert.equal((await call("POST", "/api/jarvis", { texto: " " })).json.reason, "no_text");
});

test("safety: the page cannot turn auto-accept on for Jarvis, nor remember a permission, nor pick an approving mode", async () => {
  const sid = String((await call("GET", "/api/jarvis")).json.session_id);
  assert.ok(sid && sid !== "null");
  const meta = await call("POST", `/api/sesiones/${sid}/meta`, { auto_accept: true });
  assert.deepEqual([meta.json.ok, meta.json.reason], [false, "jarvis_sin_autoaceptar"]);
  const pin = await call("POST", `/api/sesiones/${sid}/meta`, { pinned: true });
  assert.equal(pin.json.reason, undefined, "its other flags still work");
  const remember = await call("POST", `/api/sesiones/${sid}/permiso`, {
    request_id: "x",
    decision: "allow",
    recordar: true,
  });
  assert.equal(remember.json.reason, "jarvis_sin_autoaceptar");
  for (const modo of ["acceptEdits", "bypassPermissions"]) {
    const m = await call("POST", `/api/sesiones/${sid}/motor`, { modo });
    assert.equal(m.json.reason, "jarvis_sin_autoaceptar", modo);
  }
  assert.equal(manager.state(sid)?.modo, "default");
});

test("safety: with the global auto-accept on, an ordinary panel session is approved on its own and Jarvis waits for the person", async () => {
  const jarvis = String((await call("GET", "/api/jarvis")).json.session_id);
  const ordinary = String((await call("POST", "/api/sesiones/nueva", { cwd: TMP, prompt: "hola" })).json.session_id);
  await waitFor(ordinary, isTurnEnd);
  setAutoAcceptAll(true);
  try {
    manager.message(jarvis, "PERMISO");
    manager.message(ordinary, "PERMISO");
    await waitFor(jarvis, isPermission);
    await waitFor(ordinary, (e) => e.tipo === "permiso_resuelto" && e.auto === true);
    assert.equal(
      manager.state(jarvis)?.pendientes.length,
      1,
      "Jarvis's permission is still pending: nobody approved it",
    );
    assert.equal(manager.state(jarvis)?.estado, "permiso");
    assert.equal(manager.state(ordinary)?.pendientes.length, 0, "the ordinary one was auto-approved");
  } finally {
    setAutoAcceptAll(false);
  }
});

test("safety: approval by voice only with voice.approvals, for Jarvis, and only for the prompt shown (request id travels)", async () => {
  const jarvis = String((await call("GET", "/api/jarvis")).json.session_id);
  const pending = manager.state(jarvis)?.pendientes[0];
  assert.ok(pending, "Jarvis asks for a permission (from the previous test)");
  const answer = `/api/sesiones/${jarvis}/responder`;
  // Switched off: refused before anything is answered.
  VOICE.approvals = false;
  const off = await call("POST", answer, { keys: ["1"], por_voz: true, expect: pending.request_id });
  assert.deepEqual([off.json.ok, off.json.reason], [false, "voz_permisos_apagado"]);
  VOICE.approvals = true;
  // Not Jarvis: refused.
  const ordinary = String((await call("POST", "/api/sesiones/nueva", { cwd: TMP, prompt: "hola" })).json.session_id);
  await waitFor(ordinary, isTurnEnd);
  const notJarvis = await call("POST", `/api/sesiones/${ordinary}/responder`, {
    keys: ["1"],
    por_voz: true,
    expect: "x",
  });
  assert.equal(notJarvis.json.reason, "voz_solo_jarvis");
  // No request id: refused (the answer must name the prompt it was spoken for).
  assert.equal((await call("POST", answer, { keys: ["1"], por_voz: true })).json.reason, "falta_expect");
  // Another request id: "changed", nothing answered.
  const stale = await call("POST", answer, { keys: ["1"], por_voz: true, expect: "req-viejo" });
  assert.deepEqual([stale.json.ok, stale.json.reason], [false, "changed"]);
  assert.equal(manager.state(jarvis)?.pendientes.length, 1, "the prompt is still there");
  // The right request id: answered.
  const ok = await call("POST", answer, { keys: ["2"], por_voz: true, expect: pending.request_id });
  assert.equal(ok.json.ok, true);
  assert.equal(manager.state(jarvis)?.pendientes.length, 0);
  // The button path (no por_voz) is unchanged.
  assert.equal((await call("POST", answer, { keys: ["1"] })).json.reason, "no_dialog");
});

test("safety: voice never answers from the phone (the network server), even paired and with the write token", async () => {
  const jarvis = String((await call("GET", "/api/jarvis")).json.session_id);
  manager.message(jarvis, "PERMISO");
  await waitFor(jarvis, (e) => isPermission(e) && manager.state(jarvis)?.pendientes.length === 1);
  const pending = manager.state(jarvis)?.pendientes[0];
  assert.ok(pending);
  await L.configureLan(serve);
  assert.equal(await L._testing.openLoopback(), true);
  const made = L.createPairing();
  assert.ok(made.ok);
  const code = new URL(made.url).searchParams.get("c");
  L._testing.resetLimits();
  const paired = await fetch(`http://127.0.0.1:${PORT}/emparejar?c=${code}`, { redirect: "manual" });
  assert.equal(paired.status, 302);
  const cookie = String(paired.headers.get("set-cookie")).split(";")[0] ?? "";
  const r = await fetch(`http://127.0.0.1:${PORT}/api/sesiones/${jarvis}/responder`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "x-monitor-token": "any" },
    body: JSON.stringify({ keys: ["1"], por_voz: true, expect: pending.request_id }),
  });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: false, reason: "voz_solo_pc" });
  assert.equal(manager.state(jarvis)?.pendientes.length, 1, "nothing was answered");
  await L.setLan(false);
});
