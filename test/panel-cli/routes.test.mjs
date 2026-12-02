// The routes of panel-owned sessions (src/server/routes/sessions.mjs) over HTTP, with the manager on the fake CLI:
// the payloads the page reads (upstream db69f00), the owner dispatch of send, answer, close and pending, an answer bound
// to the reviewed request, the panel's auto-accept, and the VS Code path left as it was.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { removeTree } from "../fixtures/remove-tree.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-routes-"));
const CLAUDE = path.join(TMP, "claude");
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_SCRIBE: "0",
  PANEL_KEYBOARD: "0",
  PANEL_GITHUB: "0",
  CLAUDE_CONFIG_DIR: CLAUDE,
});
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
const { createManager, createRegistry } = await import("../../src/panel-cli/manager.mjs");
const { createEscalation } = await import("../../src/panel-cli/escalation.mjs");
const { createRouter, send } = await import("../../src/server/http.mjs");
const sessionRoutes = await import("../../src/server/routes/sessions.mjs");
const { setSessionMeta } = await import("../../src/sessions/index.mjs");

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "fake-claude.mjs");
// The manager keeps its default auto-accept wiring (flags in panel.db, outcomes in the auto-accept list).
const manager = createManager({
  exe: process.execPath,
  prefix: [FAKE],
  env: { ...process.env },
  registry: createRegistry({ memory: true }),
  idleMs: 0,
});
const router = createRouter({ token: { check: () => true } });
// The verification command of a task is never run for real here.
const verify = async () => ({ ok: true, codigo: 0, salida: "", ms: 1 });
sessionRoutes.register(router, { manager, escalation: createEscalation({ manager, verify }) });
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
after(async () => {
  const pids = manager.owned().flatMap((sid) => manager.state(sid)?.pid ?? []);
  manager.closeAll();
  server.closeAllConnections();
  server.close();
  // A process keeps its working folder locked until it is gone: wait for the ones still running.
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
 * The fields of the answers these tests read.
 * @typedef {object} Reply
 * @property {boolean} [ok]
 * @property {string} [reason]
 * @property {string} [error]
 * @property {string} [session_id]
 * @property {boolean} [ya]
 * @property {string} [open_url]
 * @property {string} [now]
 * @property {{ estado: string, nivel?: { model: string } }} [tarea]
 * @property {boolean} [pending]
 * @property {string} [kind]
 * @property {string} [motor]
 * @property {string} [request_id]
 * @property {string} [id]
 * @property {boolean} [recordable]
 * @property {{ vivo: boolean, estado: string }} [panel]
 * @property {{ ctx: number } | null} [cache]
 * @property {number} [llamadas]
 * @property {string} [model]
 * @property {string} [effort]
 * @property {{ session_id: string, motor?: string | null, state: string, panel?: { vivo: boolean, estado: string }, cache?: { ctx: number } | null }[]} [sessions]
 * @property {{ session_id: string, motor: string | null, id: string | null }[]} [pendientes]
 * @property {{ session_id: string, status: string, reason: string }[]} [events]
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
 * @param {number} [since]
 * @returns {Promise<import("../../src/panel-cli/manager.mjs").PanelEvent>}
 */
function waitFor(sid, pred, since = 0) {
  return new Promise((resolve, reject) => {
    const hit = manager.events(sid, since).find(pred);
    if (hit) return resolve(hit);
    const t = setTimeout(() => {
      off();
      reject(new Error(`timeout: ${JSON.stringify(manager.events(sid).map((e) => `${e.tipo}:${e.texto ?? ""}`))}`));
    }, 8000);
    const off = manager.subscribe(sid, (e) => {
      if (e.seq > since && pred(e)) {
        clearTimeout(t);
        off();
        resolve(e);
      }
    });
  });
}
const isPermission = (/** @type {import("../../src/panel-cli/manager.mjs").PanelEvent} */ e) => e.tipo === "permiso";
const isTurnEnd = (/** @type {import("../../src/panel-cli/manager.mjs").PanelEvent} */ e) => e.tipo === "fin_turno";
const isText =
  (/** @type {string} */ start) => (/** @type {import("../../src/panel-cli/manager.mjs").PanelEvent} */ e) =>
    e.tipo === "texto" && !!e.texto?.startsWith(start);
const lastSeq = (/** @type {string} */ sid) => manager.events(sid).at(-1)?.seq ?? 0;

/**
 * A transcript (so the session has a row) for a session id the panel adopts.
 * @param {string} sid
 */
function transcript(sid) {
  const dir = path.join(CLAUDE, "projects", "d--work-routes");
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
        model: "claude-opus-5-5",
        content: [{ type: "text", text: "hi" }],
        usage: { input_tokens: 10, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 0 },
      },
    },
  ];
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
}

test("POST /api/sesiones/nueva creates a session, validates the folder and the verification command", async () => {
  const ok = await call("POST", "/api/sesiones/nueva", {
    cwd: TMP,
    prompt: "hola",
    model: "haiku",
    modo: "",
    effort: "",
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  const sid = String(ok.json.session_id);
  await waitFor(sid, isTurnEnd);
  assert.equal(manager.state(sid)?.model, "haiku");
  const bad = await call("POST", "/api/sesiones/nueva", { cwd: path.join(TMP, "nope"), prompt: "x" });
  assert.equal(bad.status, 400);
  assert.deepEqual([bad.json.ok, bad.json.reason], [false, "cwd"]);
  const before = manager.owned().length;
  const blank = await call("POST", "/api/sesiones/nueva", { cwd: TMP, prompt: "x", verificacion: { cmd: "   " } });
  assert.equal(blank.status, 400);
  assert.equal(blank.json.reason, "verificacion");
  assert.equal(manager.owned().length, before, "nothing was created");
  // Shell syntax in the verification command is refused before the session is created (it runs without a shell).
  const shelly = await call("POST", "/api/sesiones/nueva", {
    cwd: TMP,
    prompt: "x",
    verificacion: { cmd: "npm test && npm run lint" },
  });
  assert.equal(shelly.status, 400);
  assert.equal(shelly.json.reason, "verificacion");
  assert.match(String(shelly.json.error), /escalation.shellCommands/);
  assert.equal(manager.owned().length, before, "nothing was created for shell syntax either");
  const task = await call("POST", "/api/sesiones/nueva", {
    cwd: TMP,
    prompt: "hola",
    model: "sonnet",
    effort: "low",
    verificacion: { cmd: "npm test", max_intentos: 3 },
  });
  assert.equal(task.json.tarea?.estado, "trabajando");
  assert.equal(task.json.tarea?.nivel?.model, "sonnet");
  const tid = String(task.json.session_id);
  assert.deepEqual((await call("POST", `/api/sesiones/${tid}/tarea`, { accion: "detener" })).json, { ok: true });
  assert.equal((await call("POST", `/api/sesiones/${tid}/tarea`, { accion: "reanudar" })).json.ok, true);
});

test("pending, send, answer and close go to the manager for a panel session", async () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000091";
  manager.adopt(sid, { cwd: TMP });
  assert.equal((await call("GET", `/api/sesiones/${sid}/pendiente`)).json.pending, false);
  const sent = await call("POST", `/api/sesiones/${sid}/enviar`, { text: "PERMISO" });
  assert.equal(sent.json.ok, true, "sent through the manager although the keyboard is off");
  const asked = await waitFor(sid, isPermission);
  const pending = (await call("GET", `/api/sesiones/${sid}/pendiente`)).json;
  assert.equal(pending.kind, "command");
  assert.equal(pending.motor, "panel");
  assert.equal(pending.request_id, asked.request_id);
  assert.equal(pending.id, asked.request_id);
  assert.equal(pending.recordable, true);

  // A click on a prompt that is not the one in line (it changed meanwhile) is refused and approves nothing.
  const stale = await call("POST", `/api/sesiones/${sid}/responder`, {
    decision: "yes",
    expect: "req-reviewed-earlier",
  });
  assert.deepEqual([stale.json.ok, stale.json.reason], [false, "changed"]);
  assert.equal(stale.json.now, "Ejecutar un comando");
  assert.equal(manager.state(sid)?.estado, "permiso");
  const none = await call("POST", `/api/sesiones/${sid}/responder`, {});
  assert.equal(none.json.reason, "no_keys");
  // The reviewed one goes through, with the buttons' own payloads.
  const okAnswer = await call("POST", `/api/sesiones/${sid}/responder`, { decision: "yes", expect: asked.request_id });
  assert.equal(okAnswer.json.ok, true);
  await waitFor(sid, isText("permitido"));
  // A question is answered with `options`.
  const beforeQuestion = lastSeq(sid);
  await call("POST", `/api/sesiones/${sid}/enviar`, { text: "PREGUNTA" });
  const q = await waitFor(sid, (e) => e.tipo === "permiso" && e.herramienta === "AskUserQuestion", beforeQuestion);
  const asking = (await call("GET", `/api/sesiones/${sid}/pendiente`)).json;
  assert.equal(asking.kind, "choice");
  const answered = await call("POST", `/api/sesiones/${sid}/responder`, { options: ["Azul"], expect: q.request_id });
  assert.equal(answered.json.ok, true);
  await waitFor(sid, (e) => e.tipo === "texto" && e.texto === "respuesta:Azul");
  // Close puts the process to sleep; the session stays the panel's.
  const since = lastSeq(sid);
  assert.deepEqual((await call("POST", `/api/sesiones/${sid}/cerrar`)).json, { ok: true });
  await waitFor(sid, (e) => e.tipo === "cerrada", since);
  assert.equal(manager.owns(sid), true);
  manager.release(sid);
});

test("POST /permiso is bound to the request id: a stale one is refused (409) and the prompt stays open", async () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000092";
  manager.adopt(sid, { cwd: TMP });
  await call("POST", `/api/sesiones/${sid}/enviar`, { text: "PERMISO" });
  const asked = await waitFor(sid, isPermission);
  const stale = await call("POST", `/api/sesiones/${sid}/permiso`, { request_id: "req-stale", decision: "allow" });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.reason, "no_pendiente");
  assert.equal(manager.state(sid)?.estado, "permiso");
  const bad = await call("POST", `/api/sesiones/${sid}/permiso`, { request_id: asked.request_id, decision: "maybe" });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.reason, "decision");
  const deny = await call("POST", `/api/sesiones/${sid}/permiso`, {
    request_id: asked.request_id,
    decision: "deny",
    mensaje: "no",
  });
  assert.equal(deny.json.ok, true);
  await waitFor(sid, (e) => e.tipo === "texto" && e.texto === "rechazado:no");
  const none = await call("POST", `/api/sesiones/${randomOther()}/permiso`, { decision: "allow" });
  assert.equal(none.status, 409);
  assert.equal(none.json.reason, "dormida");
  manager.release(sid);
});
/** An id the panel does not own. */
const randomOther = () => "cccccccc-0000-4000-8000-0000000000ee";

test("the rows and the inbox carry the panel engine, the cache and the pending prompt", async () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000093";
  transcript(sid);
  manager.adopt(sid, { cwd: TMP, model: "opus" });
  const asleep = (await call("GET", `/api/sesiones/${sid}/fila`)).json;
  assert.equal(asleep.motor, "panel");
  assert.equal(asleep.panel?.vivo, false);
  assert.equal(asleep.cache?.ctx, 90_010, "the cache state of the row");
  await call("POST", `/api/sesiones/${sid}/enviar`, { text: "PERMISO" });
  const asked = await waitFor(sid, isPermission);
  const list = (await call("GET", "/api/sesiones?hours=1")).json;
  const row = list.sessions?.find((r) => r.session_id === sid);
  assert.equal(row?.motor, "panel");
  assert.equal(row?.state, "necesita_input");
  assert.equal(row?.panel?.estado, "permiso");
  const inbox = (await call("GET", "/api/pendientes")).json;
  const entry = inbox.pendientes?.find((p) => p.session_id === sid);
  assert.equal(entry?.motor, "panel");
  assert.equal(entry?.id, asked.request_id, "the inbox carries the request id the answer is bound to");
  manager.release(sid);
});

test("model, mode and effort change at /motor, 'to VS Code' lets the session go, and 'to the panel' adopts one", async () => {
  const created = (await call("POST", "/api/sesiones/nueva", { cwd: TMP, prompt: "hola", model: "sonnet" })).json;
  const sid = String(created.session_id);
  await waitFor(sid, isTurnEnd);
  assert.equal((await call("POST", `/api/sesiones/${sid}/interrumpir`)).json.ok, true);
  const changed = await call("POST", `/api/sesiones/${sid}/motor`, { model: "opus", effort: "high" });
  assert.equal(changed.status, 200);
  assert.equal(changed.json.model, "opus");
  assert.equal(changed.json.effort, "high");
  assert.equal((await call("POST", `/api/sesiones/${sid}/motor`, { model: "gpt" })).json.reason, "model");
  const out = await call("POST", `/api/sesiones/${sid}/a-vscode`);
  assert.equal(out.json.ok, true);
  assert.match(String(out.json.open_url), new RegExp(sid));
  assert.equal(manager.owns(sid), false);

  const other = "aaaaaaaa-0000-4000-8000-000000000094";
  transcript(other);
  const adopt = await call("POST", `/api/sesiones/${other}/al-panel`);
  assert.deepEqual(adopt.json, { ok: true });
  assert.equal(manager.owns(other), true);
  assert.deepEqual((await call("POST", `/api/sesiones/${other}/al-panel`)).json, { ok: true, ya: true });
  assert.equal(
    (await call("POST", `/api/sesiones/aaaaaaaa-0000-4000-8000-0000000000ff/al-panel`)).json.reason,
    "not_found",
  );
  manager.release(other);
});

test("GET /vivo streams the process notices as Server-Sent Events, and only for panel sessions", async () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000095";
  manager.adopt(sid, { cwd: TMP });
  assert.equal((await call("GET", `/api/sesiones/${randomOther()}/vivo`)).status, 404);
  const seen = await new Promise((resolve, reject) => {
    let sent = false;
    const req = http.get(`${BASE}/api/sesiones/${sid}/vivo`, (res) => {
      assert.match(String(res.headers["content-type"]), /text\/event-stream/);
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        buf += d;
        if (buf.includes('"tipo":"fin_turno"')) {
          req.destroy();
          resolve(buf);
        } else if (buf.startsWith(": ok") && !sent) {
          sent = true;
          manager.message(sid, "hola");
        }
      });
    });
    req.on("error", (e) => {
      if (!/aborted|socket hang up|ECONNRESET/.test(e.message)) reject(e);
    });
    setTimeout(() => reject(new Error("no event")), 8000);
  });
  assert.match(String(seen), /^: ok\n\n/);
  assert.match(String(seen), /data: \{"seq":\d+,"tipo":"usuario","texto":"hola"\}\n\n/);
  manager.release(sid);
});

test("auto-accept: the session's own flag approves a tool for a panel session and lists the outcome", async () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000096";
  manager.adopt(sid, { cwd: TMP });
  setSessionMeta(sid, { auto_accept: true });
  await call("POST", `/api/sesiones/${sid}/enviar`, { text: "PERMISO" });
  const done = await waitFor(sid, (e) => e.tipo === "permiso_resuelto");
  assert.equal(done.auto, true);
  await waitFor(sid, isText("permitido"));
  const status = (await call("GET", "/api/autoaccept")).json;
  const mine = status.events?.filter((e) => e.session_id === sid) ?? [];
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0]?.status, mine[0]?.reason], ["approved", "panel_cli"]);
  // A question is never answered by auto-accept.
  await call("POST", `/api/sesiones/${sid}/enviar`, { text: "PREGUNTA" });
  await waitFor(sid, (e) => e.tipo === "permiso" && e.herramienta === "AskUserQuestion");
  assert.equal(manager.state(sid)?.pendientes.length, 1);
  manager.release(sid);
});

test("a session the panel does not own still takes the VS Code path (keyboard off here), as before", async () => {
  const sid = randomOther();
  assert.equal((await call("POST", `/api/sesiones/${sid}/enviar`, { text: "x" })).json.reason, "keyboard_disabled");
  assert.equal((await call("POST", `/api/sesiones/${sid}/cerrar`)).json.reason, "keyboard_disabled");
  assert.equal(
    (await call("POST", `/api/sesiones/${sid}/responder`, { decision: "yes" })).json.reason,
    "keyboard_disabled",
  );
  assert.equal((await call("GET", `/api/sesiones/${sid}/pendiente`)).json.pending, false);
});

test("GET /api/costos answers the month analysis and refuses a bad month", async () => {
  const bad = await call("GET", "/api/costos?mes=noviembre");
  assert.equal(bad.status, 400);
  assert.equal(bad.json.ok, false);
  const month = new Date().toISOString().slice(0, 7);
  const ok = await call("GET", `/api/costos?mes=${month}&forzar=1`);
  assert.equal(ok.status, 200);
  assert.equal(typeof ok.json.llamadas, "number");
});
