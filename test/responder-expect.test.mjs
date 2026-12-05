// POST /api/sesiones/<id>/responder con `expect`: la respuesta queda ligada al pedido que la persona vio. Si la sesión
// ya pasó a otro pedido, el panel contesta «changed» y no responde nada. Corre sobre carpetas temporales y con un
// powershell.exe falso al frente del PATH: nunca toca VS Code ni la configuración real.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-expect-"));
const HOME = path.join(TMP, "claude");
const BIN = path.join(TMP, "bin");
fs.mkdirSync(path.join(HOME, "sessions"), { recursive: true });
fs.mkdirSync(path.join(HOME, "projects", "ws-demo"), { recursive: true });
fs.mkdirSync(BIN, { recursive: true });
// El runner de aprobar.ps1 llama a powershell.exe: un node renombrado falla al instante (script_error) sin tocar nada.
try { fs.linkSync(process.execPath, path.join(BIN, "powershell.exe")); } catch { fs.copyFileSync(process.execPath, path.join(BIN, "powershell.exe")); }
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"), PANEL_DATA_DIR: path.join(TMP, "data"), PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_SCRIBE: "0", PANEL_KEYBOARD: "1", CLAUDE_CONFIG_DIR: HOME, PATH: `${BIN}${path.delimiter}${process.env.PATH}`,
});
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });

const SID = "aaaaaaaa-0000-4000-8000-000000000001";
const REQ = "toolu_pedido_vigente";
const now = new Date().toISOString();
fs.writeFileSync(path.join(HOME, "sessions", `${process.pid}.json`), JSON.stringify({
  pid: process.pid, sessionId: SID, cwd: path.join(TMP, "ws-demo"), status: "waiting", waitingFor: "approve Bash",
  entrypoint: "claude-vscode", startedAt: Date.now(), statusUpdatedAt: Date.now(),
}));
fs.writeFileSync(path.join(HOME, "projects", "ws-demo", `${SID}.jsonl`), [
  { type: "user", timestamp: now, cwd: path.join(TMP, "ws-demo"), message: { role: "user", content: "hazlo" } },
  { type: "assistant", timestamp: now, message: { role: "assistant", content: [
    { type: "tool_use", id: REQ, name: "Bash", input: { command: "echo hola", description: "Saludar" } }] } },
].map((o) => JSON.stringify(o)).join("\n") + "\n");

const { createRouter, send } = await import("../src/http/base.mjs");
const rutasSesiones = await import("../src/rutas/sesiones.mjs");
const router = createRouter({ token: { check: () => true } });
rutasSesiones.register(router);
const server = http.createServer(async (req, res) => {
  if (!(await router.handle(req, res, new URL(req.url ?? "/", "http://127.0.0.1")))) send(res, 404, "text/plain", "no");
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const BASE = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

const call = async (method, url, body) => {
  const r = await fetch(BASE + url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json() };
};
const opts = { skip: process.platform !== "win32" && "el teclado solo existe en Windows" };

test("precondición: la sesión de VS Code espera un pedido de comando", opts, async () => {
  const { json } = await call("GET", "/api/pendientes");
  const p = json.pendientes.find((x) => x.session_id === SID);
  assert.ok(p, "la sesión de VS Code que espera aparece como pendiente");
  assert.equal(p.kind, "command");
});

test("/api/pendientes trae el id del pedido, para que la página lo mande como `expect`", opts, async () => {
  const { json } = await call("GET", "/api/pendientes");
  assert.equal(json.pendientes.find((x) => x.session_id === SID).id, REQ);
});

test("responder con el id del pedido vigente llega al diálogo; sin `expect` sigue igual", opts, async () => {
  // El runner falso falla: lo único que interesa es que la petición pasó la verificación y llegó a él.
  const ok = await call("POST", `/api/sesiones/${SID}/responder`, { keys: ["1"], expect: REQ });
  assert.equal(ok.json.reason, "script_error");
  const sin = await call("POST", `/api/sesiones/${SID}/responder`, { keys: ["1"] });
  assert.equal(sin.json.reason, "script_error");
});

test("responder con el id de otro pedido: «changed», no se pulsa nada y se dice cuál es el vigente", opts, async () => {
  const stale = await call("POST", `/api/sesiones/${SID}/responder`, { keys: ["1"], expect: "toolu_otro_pedido" });
  assert.deepEqual([stale.json.ok, stale.json.reason, stale.json.now], [false, "changed", "Saludar"]);
  const opcion = await call("POST", `/api/sesiones/${SID}/responder`, { options: ["Azul"], expect: "toolu_otro_pedido" });
  assert.deepEqual([opcion.json.ok, opcion.json.reason], [false, "changed"]);
});
