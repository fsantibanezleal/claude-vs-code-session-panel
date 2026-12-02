// With cliSessions.enabled false (PANEL_CLI_SESSIONS=0) the panel behaves as before upstream db69f00: only VS Code. The
// panel routes answer cli_desactivado, a session left in the registry is not treated as the panel's, and the usual routes
// take the VS Code path (here the keyboard is off, so they say so). Uses the server's own manager: nothing is started.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-off-"));
const CLAUDE = path.join(TMP, "claude");
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_SCRIBE: "0",
  PANEL_KEYBOARD: "0",
  PANEL_GITHUB: "0",
  PANEL_CLI_SESSIONS: "0",
  CLAUDE_CONFIG_DIR: CLAUDE,
});
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
const { CLI_SESSIONS } = await import("../../src/config.mjs");
const { manager } = await import("../../src/panel-cli/manager.mjs");
const { createRouter, send } = await import("../../src/server/http.mjs");
const sessionRoutes = await import("../../src/server/routes/sessions.mjs");

const router = createRouter({ token: { check: () => true } });
sessionRoutes.register(router);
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
 * @typedef {{ ok?: boolean, reason?: string, pending?: boolean, sessions?: { session_id: string, motor?: string | null, panel?: unknown,
 *   cache?: unknown }[], pendientes?: unknown[] }} Reply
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

const SID = "aaaaaaaa-0000-4000-8000-0000000000a1";
const VS = "aaaaaaaa-0000-4000-8000-0000000000a2";

test("the switch is read from the configuration", () => {
  assert.equal(CLI_SESSIONS.on, false);
});

test("every panel route answers cli_desactivado (404) and starts nothing", async () => {
  /** @type {[string, object][]} */
  const posts = [
    ["/api/sesiones/nueva", { cwd: TMP, prompt: "hola" }],
    [`/api/sesiones/${SID}/tarea`, { accion: "detener" }],
    [`/api/sesiones/${SID}/permiso`, { decision: "allow" }],
    [`/api/sesiones/${SID}/interrumpir`, {}],
    [`/api/sesiones/${SID}/motor`, { model: "opus" }],
    [`/api/sesiones/${SID}/a-vscode`, {}],
    [`/api/sesiones/${SID}/al-panel`, {}],
  ];
  for (const [url, body] of posts) {
    const r = await call("POST", url, body);
    assert.equal(r.status, 404, String(url));
    assert.deepEqual([r.json.ok, r.json.reason], [false, "cli_desactivado"], String(url));
  }
  assert.equal((await call("GET", `/api/sesiones/${SID}/vivo`)).status, 404);
  assert.equal(manager.owned().length, 0, "no session was registered");
});

test("a session left in the registry is not the panel's: send, answer, close and pending take the VS Code path", async () => {
  manager.adopt(SID, { cwd: TMP }); // as if it had been adopted while the switch was on
  assert.equal(manager.owns(SID), true);
  assert.equal((await call("POST", `/api/sesiones/${SID}/enviar`, { text: "hola" })).json.reason, "keyboard_disabled");
  assert.equal(
    (await call("POST", `/api/sesiones/${SID}/responder`, { decision: "yes" })).json.reason,
    "keyboard_disabled",
  );
  assert.equal((await call("POST", `/api/sesiones/${SID}/cerrar`)).json.reason, "keyboard_disabled");
  assert.equal((await call("GET", `/api/sesiones/${SID}/pendiente`)).json.pending, false);
  manager.release(SID);
});

test("the rows are those of a VS Code only panel: motor vscode, no panel block, the inbox lists VS Code only", async () => {
  // One live VS Code session (this process stands for it) and one registry-adopted one.
  fs.writeFileSync(
    path.join(CLAUDE, "sessions", `${process.pid}.json`),
    JSON.stringify({
      pid: process.pid,
      sessionId: VS,
      cwd: TMP,
      entrypoint: "claude-vscode",
      status: "idle",
      startedAt: Date.now(),
    }),
  );
  const dir = path.join(CLAUDE, "projects", "d--work-off");
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const lines = [
    { type: "user", timestamp: at, cwd: TMP, message: { role: "user", content: "hello" } },
    {
      type: "assistant",
      timestamp: at,
      cwd: TMP,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "hi" }],
        usage: { input_tokens: 1, cache_read_input_tokens: 5000 },
      },
    },
  ];
  for (const sid of [VS, SID])
    fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  manager.adopt(SID, { cwd: TMP });
  const rows = (await call("GET", "/api/sesiones?hours=1")).json.sessions ?? [];
  const vs = rows.find((r) => r.session_id === VS);
  const adopted = rows.find((r) => r.session_id === SID);
  assert.equal(vs?.motor, "vscode");
  assert.equal(vs?.panel, undefined);
  assert.equal(adopted?.motor ?? null, null, "the registry row is ignored while the switch is off");
  assert.equal(adopted?.panel, undefined);
  assert.deepEqual((await call("GET", "/api/pendientes")).json.pendientes, []);
  manager.release(SID);
});
