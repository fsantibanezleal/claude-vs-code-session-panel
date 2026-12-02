// With the Jefe, Jarvis and voice settings off (the default) the panel is as it was: the new routes answer 404 with their
// reason, the public config tells the page nothing of them, nothing is launched, and the voice path of /responder is
// refused. The settings themselves are in jefe-settings.test.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "jefe-off-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_KEYBOARD: "0",
  PANEL_GITHUB: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
for (const k of ["PANEL_JEFE", "PANEL_JARVIS", "PANEL_VOICE", "PANEL_VOICE_APPROVALS"]) delete process.env[k];
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
fs.mkdirSync(path.join(TMP, "claude", "sessions"), { recursive: true });

const { JEFE, JARVIS, VOICE, publicConfig, describeConfig } = await import("../../src/config.mjs");
const { manager } = await import("../../src/panel-cli/manager.mjs");
const { createRouter, send } = await import("../../src/server/http.mjs");
const sessionRoutes = await import("../../src/server/routes/sessions.mjs");
const jefeRoutes = await import("../../src/server/routes/jefe.mjs");
const jarvisRoutes = await import("../../src/server/routes/jarvis.mjs");

const router = createRouter({ token: { check: () => true } });
sessionRoutes.register(router);
jefeRoutes.register(router);
jarvisRoutes.register(router);
const server = http.createServer(async (req, res) => {
  try {
    if (!(await router.handle(req, res, new URL(req.url ?? "/", "http://127.0.0.1"))))
      send(res, 404, "text/plain", "no");
  } catch (e) {
    send(res, 500, "text/plain", `error: ${e instanceof Error ? e.message : String(e)}`);
  }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(undefined)));
const address = server.address();
assert.ok(address && typeof address === "object");
const BASE = `http://127.0.0.1:${address.port}`;
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

/**
 * @param {string} method
 * @param {string} url
 * @param {object} [body]
 * @returns {Promise<{ status: number, json: { ok?: boolean, reason?: string } }>}
 */
async function call(method, url, body) {
  const r = await fetch(`${BASE}${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: /** @type {{ ok?: boolean, reason?: string }} */ (await r.json()) };
}

test("every new setting is off by default and the page is told so", () => {
  assert.deepEqual([JEFE.on, JARVIS.on, VOICE.on, VOICE.approvals], [false, false, false, false]);
  const c = publicConfig();
  assert.deepEqual([c.jefe, c.jarvis, c.voz, c.voz_permisos], [false, false, false, false]);
  const d = describeConfig();
  assert.deepEqual([d.jefe, d.jarvis, d.voice], [false, false, false]);
});

test("with the Jefe off its routes answer 404 jefe_desactivado and launch nothing", async () => {
  const before = manager.owned().length;
  const a = await call("POST", "/api/jefe", { texto: "arregla el panel" });
  assert.deepEqual([a.status, a.json.ok, a.json.reason], [404, false, "jefe_desactivado"]);
  const b = await call("POST", "/api/jefe/lanzar", {
    texto: "t",
    opcion: { accion: "suelto" },
    prompt: "hola",
    cwd: TMP,
  });
  assert.deepEqual([b.status, b.json.reason], [404, "jefe_desactivado"]);
  assert.equal(manager.owned().length, before, "no session was created");
});

test("with Jarvis off its routes answer 404 jarvis_desactivado and no session is created", async () => {
  const before = manager.owned().length;
  for (const [m, u] of /** @type {const} */ ([
    ["GET", "/api/jarvis"],
    ["POST", "/api/jarvis"],
    ["POST", "/api/jarvis/nuevo"],
  ])) {
    const r = await call(m, u, m === "POST" ? { texto: "hola" } : undefined);
    assert.deepEqual([r.status, r.json.ok, r.json.reason], [404, false, "jarvis_desactivado"], `${m} ${u}`);
  }
  assert.equal(manager.owned().length, before);
  assert.equal(fs.existsSync(path.join(TMP, "data", "jarvis.json")), false, "nothing was written");
});

test("with voice approvals off an answer by voice is refused before anything is answered", async () => {
  const r = await call("POST", "/api/sesiones/aaaaaaaa-0000-4000-8000-000000000071/responder", {
    keys: ["1"],
    por_voz: true,
    expect: "req-1",
  });
  assert.deepEqual([r.status, r.json.ok, r.json.reason], [200, false, "voz_permisos_apagado"]);
});
