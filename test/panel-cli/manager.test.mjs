// Panel-owned sessions (src/panel-cli/manager.mjs and engine.mjs) against a fake CLI (test/fixtures/fake-claude.mjs).
// Never starts the real CLI and never reads the real configuration, sessions or projects (upstream db69f00 test/agente).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { removeTree } from "../fixtures/remove-tree.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-manager-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
const { createManager, createRegistry, cliArgs, questionAnswers, normalizeLine, sessionRules, allowedRules } =
  await import("../../src/panel-cli/manager.mjs");
const { markEngine, panelPending, modelAlias } = await import("../../src/panel-cli/engine.mjs");

/** @typedef {ReturnType<typeof createManager>} Manager */
/** @typedef {import("../../src/panel-cli/manager.mjs").PanelEvent} PanelEvent */

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "fake-claude.mjs");
/** @type {Manager[]} */
const started = [];
after(async () => {
  for (const m of started) m.closeAll();
  await removeTree(TMP);
});

/**
 * A manager over the fake CLI and an in-memory registry. `auto` is the set of sessions that auto-accept.
 * @param {Partial<Parameters<typeof createManager>[0]>} [opts]
 */
const fresh = (opts = {}) => {
  /** @type {Set<string>} */
  const auto = new Set();
  const g = createManager({
    exe: process.execPath,
    prefix: [FAKE],
    env: { ...process.env },
    registry: createRegistry({ memory: true }),
    autoAccept: (sid) => auto.has(sid),
    onAutoAccept: () => {},
    idleMs: 0,
    ...opts,
  });
  started.push(g);
  return { g, auto };
};

/**
 * Waits for the first event (seq above `since`) that satisfies `pred`.
 * @param {Manager} g
 * @param {string} sid
 * @param {(e: PanelEvent) => boolean} pred
 * @param {number} [since]
 * @param {number} [ms]
 * @returns {Promise<PanelEvent>}
 */
function waitFor(g, sid, pred, since = 0, ms = 5000) {
  return new Promise((resolve, reject) => {
    const hit = g.events(sid, since).find(pred);
    if (hit) return resolve(hit);
    const t = setTimeout(() => {
      off();
      reject(new Error(`timeout: ${JSON.stringify(g.events(sid).map((e) => `${e.tipo}:${e.texto ?? ""}`))}`));
    }, ms);
    const off = g.subscribe(sid, (e) => {
      if (e.seq > since && pred(e)) {
        clearTimeout(t);
        off();
        resolve(e);
      }
    });
  });
}
/**
 * @param {Manager} g
 * @param {string} sid
 */
const texts = (g, sid) => g.events(sid).flatMap((e) => (e.tipo === "texto" && e.texto !== undefined ? [e.texto] : []));
/**
 * @param {Manager} g
 * @param {string} sid
 */
const lastText = (g, sid) => texts(g, sid).at(-1);
/** Sequence number of the newest event of a session (0 before any). */
const lastSeq = (/** @type {Manager} */ g, /** @type {string} */ sid) => g.events(sid).at(-1)?.seq ?? 0;
/**
 * @param {Manager} g
 * @param {string} sid
 */
const putToSleep = async (g, sid) => {
  const since = lastSeq(g, sid);
  g.sleep(sid);
  await waitFor(g, sid, (e) => e.tipo === "cerrada", since);
};
const isText = (/** @type {string} */ start) => (/** @type {PanelEvent} */ e) =>
  e.tipo === "texto" && !!e.texto?.startsWith(start);
const isTurnEnd = (/** @type {PanelEvent} */ e) => e.tipo === "fin_turno";
const isPermission = (/** @type {PanelEvent} */ e) => e.tipo === "permiso";
/** @param {PanelEvent} e */
const requestOf = (e) => String(e.request_id);
/**
 * The pending prompt of a session as the panel shows it; fails when there is none.
 * @param {string} sid
 * @param {Manager} g
 */
function pendingOf(sid, g) {
  const p = panelPending(sid, g);
  assert.ok(!("pending" in p), "a prompt is waiting");
  return p;
}

test("cliArgs: a new session fixes the id, an old one resumes; model and mode", () => {
  const base = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-prompt-tool",
    "stdio",
  ];
  assert.deepEqual(cliArgs({ sessionId: "s", nueva: true, model: "haiku", permissionMode: "plan" }), [
    ...base,
    "--session-id",
    "s",
    "--model",
    "haiku",
    "--permission-mode",
    "plan",
  ]);
  assert.deepEqual(cliArgs({ sessionId: "s" }), [...base, "--resume", "s"]);
  assert.ok(!cliArgs({ permissionMode: "inventado" }).includes("--permission-mode"));
});

test("questionAnswers, rules and normalizeLine", () => {
  const input = { questions: [{ question: "¿A?" }, { question: "¿B?" }] };
  assert.deepEqual(questionAnswers(input, { 0: "x", "¿B?": ["y", "z"] }), { "¿A?": "x", "¿B?": "y, z" });
  assert.deepEqual(questionAnswers(input, { 0: "", 1: [] }), {});
  assert.deepEqual(sessionRules([{ type: "addRules", destination: "localSettings" }, null]), [
    { type: "addRules", destination: "session" },
  ]);
  assert.deepEqual(
    allowedRules([
      {
        type: "addRules",
        behavior: "allow",
        rules: [{ toolName: "Bash", ruleContent: "npm test" }, { toolName: "WebFetch" }],
      },
      { type: "addRules", behavior: "deny", rules: [{ toolName: "Bash", ruleContent: "rm" }] },
      { type: "setMode", mode: "acceptEdits" },
    ]),
    ["Bash(npm test)", "WebFetch"],
  );
  assert.deepEqual(cliArgs({ allowedTools: ["Bash(x)"] }).slice(-2), ["--allowedTools", "Bash(x)"]);
  const ev = normalizeLine({
    type: "assistant",
    message: {
      content: [{ type: "thinking" }, { type: "text", text: "hola" }, { type: "tool_use", id: "t", name: "Bash" }],
    },
  });
  assert.deepEqual(
    ev.map((e) => e.tipo),
    ["texto", "herramienta"],
  );
  assert.deepEqual(normalizeLine({ type: "system", subtype: "thinking_tokens" }), []);
  assert.equal(modelAlias("claude-opus-5-5"), "opus");
  assert.equal(modelAlias(null), null);
});

test("create: the panel fixes the id, several turns, and resume with --resume after sleeping", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "hola", model: "haiku" });
  await waitFor(g, sid, isTurnEnd);
  assert.equal(texts(g, sid)[0], "eco:hola|haiku|default|nueva");
  assert.equal(g.state(sid)?.estado, "esperando");
  assert.equal(g.state(sid)?.vivo, true);
  await putToSleep(g, sid);
  assert.equal(g.state(sid)?.estado, "dormida");
  assert.ok(g.owns(sid), "still the panel's although the process sleeps");
  // The next message relaunches it with --resume and the same model.
  g.message(sid, "sigo");
  await waitFor(g, sid, isText("eco:sigo"));
  assert.equal(lastText(g, sid), "eco:sigo|haiku|default|resume");
  const since = lastSeq(g, sid);
  g.release(sid);
  await waitFor(g, sid, (e) => e.tipo === "cerrada", since);
  assert.equal(g.owns(sid), false);
  assert.equal(g.state(sid), null);
});

test("adopt an existing session: nothing starts until the first message, which resumes", async () => {
  const { g } = fresh();
  const sid = "cccccccc-0000-4000-8000-0000000000ad";
  assert.deepEqual(g.adopt(sid, { cwd: TMP, model: "sonnet" }), { ok: true });
  assert.equal(g.state(sid)?.vivo, false);
  g.message(sid, "hola");
  await waitFor(g, sid, isTurnEnd);
  assert.equal(texts(g, sid)[0], "eco:hola|sonnet|default|resume");
  await putToSleep(g, sid);
  assert.throws(() => g.adopt("no-es-uuid", { cwd: TMP }), { reason: "session_invalida" });
  assert.throws(() => g.adopt(sid, { cwd: path.join(TMP, "no-existe") }), { reason: "cwd" });
  assert.throws(() => g.message("cccccccc-0000-4000-8000-0000000000ff", "x"), { reason: "no_es_del_panel" });
});

test("permission: approve, reject and 'do not ask again' with rules for the session only", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "PERMISO" });
  const p = await waitFor(g, sid, isPermission);
  assert.equal(g.state(sid)?.estado, "permiso");
  const pend = pendingOf(sid, g);
  assert.equal(pend.kind, "command");
  assert.ok(pend.detail && "command" in pend.detail);
  assert.equal(pend.detail.command, "echo hola");
  assert.equal(pend.recordable, true);
  g.decide(sid, requestOf(p), { decision: "allow", recordar: true });
  await waitFor(g, sid, (e) => e.tipo === "texto" && e.texto === "permitido:echo hola:reglas=session");
  assert.throws(() => g.decide(sid, requestOf(p), { decision: "allow" }), { reason: "no_pendiente" });

  // The rule stays in the registry: relaunched (asleep, then a message) it goes with --allowedTools and never asks.
  assert.deepEqual(g.state(sid)?.reglas, ["Bash(echo hola)"]);
  await putToSleep(g, sid);
  g.message(sid, "PERMISO tras dormir");
  await waitFor(g, sid, (e) => e.tipo === "texto" && e.texto === "permitido-sin-preguntar");
  await putToSleep(g, sid);
  g.configure(sid, {}); // no changes: the rules are kept
  assert.deepEqual(g.state(sid)?.reglas, ["Bash(echo hola)"]);
  g.release(sid);
  const { session_id: sid2 } = g.create({ cwd: TMP, prompt: "hola" });
  await waitFor(g, sid2, isTurnEnd);
  g.message(sid2, "PERMISO otra vez");
  const p2 = await waitFor(g, sid2, isPermission);
  assert.throws(() => g.decide(sid2, requestOf(p2), { decision: "quizas" }), { reason: "decision" });
  g.decide(sid2, null, { decision: "deny", mensaje: "no ahora" }); // no request id: the first in line
  await waitFor(g, sid2, (e) => e.tipo === "texto" && e.texto === "rechazado:no ahora");
  await putToSleep(g, sid2);
});

test("key adapter: the usual buttons (1 / 2 / option) over a panel session", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "PERMISO" });
  await waitFor(g, sid, isPermission);
  assert.deepEqual(g.answerAsKeys(sid, { keys: ["9"] }), { ok: false, reason: "no_keys" });
  assert.deepEqual(g.answerAsKeys(sid, { keys: ["1"] }), { ok: true });
  await waitFor(g, sid, isText("permitido"));
  assert.deepEqual(g.answerAsKeys(sid, { keys: ["1"] }), { ok: false, reason: "no_dialog" });
  g.message(sid, "PREGUNTA");
  await waitFor(g, sid, (e) => e.tipo === "permiso" && e.herramienta === "AskUserQuestion");
  assert.equal(pendingOf(sid, g).kind, "choice");
  assert.deepEqual(g.answerAsKeys(sid, { options: ["Azul"] }), { ok: true });
  await waitFor(g, sid, (e) => e.tipo === "texto" && e.texto === "respuesta:Azul");
  await putToSleep(g, sid);
});

test("a panel answer is bound to the reviewed prompt: a stale one is refused with 'changed'", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "PERMISO" });
  const first = await waitFor(g, sid, isPermission);
  const reviewed = requestOf(first);
  assert.equal(pendingOf(sid, g).id, reviewed);
  // The person reviewed another prompt; this one took its place.
  assert.deepEqual(g.answerAsKeys(sid, { keys: ["1"], expect: "req-not-the-one-reviewed" }), {
    ok: false,
    reason: "changed",
    now: "Ejecutar un comando",
  });
  assert.equal(g.state(sid)?.estado, "permiso", "nothing was approved");
  assert.equal(g.state(sid)?.pendientes.length, 1);
  // A stale request id on the explicit route is refused too, and the prompt stays open.
  assert.throws(() => g.decide(sid, "req-stale", { decision: "allow" }), { reason: "no_pendiente" });
  assert.equal(g.state(sid)?.estado, "permiso");
  // The reviewed one goes through.
  assert.deepEqual(g.answerAsKeys(sid, { keys: ["1"], expect: reviewed }), { ok: true });
  await waitFor(g, sid, isText("permitido"));
  await putToSleep(g, sid);
});

test("auto-accept approves tools but never questions, and reports each automatic approval", async () => {
  /** @type {{ sid: string, tool: string, requestId: string }[]} */
  const reported = [];
  const { g, auto } = fresh({ onAutoAccept: (sid, tool, requestId) => reported.push({ sid, tool, requestId }) });
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "hola" });
  await waitFor(g, sid, isTurnEnd);
  auto.add(sid);
  g.message(sid, "PERMISO");
  const r = await waitFor(g, sid, (e) => e.tipo === "permiso_resuelto");
  assert.equal(r.auto, true);
  await waitFor(g, sid, isText("permitido"));
  assert.deepEqual(
    reported.map((x) => [x.sid, x.tool]),
    [[sid, "Bash"]],
  );
  g.message(sid, "PREGUNTA");
  const q = await waitFor(g, sid, isPermission);
  assert.equal(q.herramienta, "AskUserQuestion");
  assert.equal(reported.length, 1, "a question is never answered by auto-accept");
  assert.throws(() => g.decide(sid, requestOf(q), { decision: "allow", respuestas: {} }), { reason: "respuestas" });
  g.decide(sid, requestOf(q), { decision: "allow", respuestas: { 0: "Rojo" } });
  await waitFor(g, sid, (e) => e.tipo === "texto" && e.texto === "respuesta:Rojo");
  await putToSleep(g, sid);
});

test("model and mode mid-session: at once if alive, from the registry if asleep", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "uno" });
  const f1 = await waitFor(g, sid, isTurnEnd);
  g.configure(sid, { model: "sonnet", modo: "acceptEdits" });
  g.message(sid, "dos");
  await waitFor(g, sid, isTurnEnd, f1.seq);
  assert.equal(lastText(g, sid), "eco:dos|sonnet|acceptEdits|nueva");
  await putToSleep(g, sid);
  g.configure(sid, { modo: "plan" });
  assert.equal(g.state(sid)?.modo, "plan");
  g.message(sid, "tres");
  await waitFor(g, sid, isText("eco:tres"));
  assert.equal(lastText(g, sid), "eco:tres|sonnet|plan|resume");
  assert.throws(() => g.configure(sid, { model: "gpt" }), { reason: "model" });
  await putToSleep(g, sid);
});

test("interrupt cuts the turn; the session stays alive", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "LARGO" });
  await waitFor(g, sid, isText("largo")); // the long turn is running
  assert.deepEqual(g.interrupt(sid), { ok: true });
  const f = await waitFor(g, sid, isTurnEnd);
  assert.equal(f.ok, false);
  g.message(sid, "sigo");
  await waitFor(g, sid, isText("eco:sigo"));
  await putToSleep(g, sid);
  assert.deepEqual(g.interrupt(sid), { ok: false, reason: "dormida" });
});

test("idle: the process sleeps by itself and the registry stays", async () => {
  const { g } = fresh({ idleMs: 150 });
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "hola" });
  await waitFor(g, sid, (e) => e.tipo === "cerrada", 0, 5000);
  assert.equal(g.state(sid)?.estado, "dormida");
  assert.ok(g.owns(sid));
  g.release(sid);
});

test("an unsupported control request answers an error and does not hang the turn", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "CONTROL" });
  await waitFor(g, sid, isText("control:no soportado"));
  await putToSleep(g, sid);
});

test("create validations", () => {
  const { g } = fresh();
  assert.throws(() => g.create({ cwd: path.join(TMP, "no-existe"), prompt: "x" }), { reason: "cwd" });
  assert.throws(() => g.create({ cwd: TMP, prompt: "  " }), { reason: "prompt" });
  assert.throws(() => g.create({ cwd: TMP, prompt: "x", model: "gpt" }), { reason: "model" });
  assert.equal(g.owned().length, 0, "a failed create leaves no registry row");
});

test("registry in SQLite: survives a new manager (panel restart)", () => {
  const db = path.join(TMP, "data", "registro.db");
  const sid = "cccccccc-0000-4000-8000-0000000000db";
  const r1 = createRegistry({ dbPath: db });
  r1.put({ session_id: sid, cwd: TMP, model: "opus", modo: "plan", iniciada: true });
  const r2 = createRegistry({ dbPath: db });
  const x = r2.get(sid);
  assert.equal(x?.model, "opus");
  assert.equal(x?.iniciada, 1);
  r2.put({ session_id: sid, modo: "default", cwd: TMP });
  assert.equal(r1.get(sid)?.model, "opus", "a partial put keeps the rest");
  assert.equal(r1.get(sid)?.modo, "default");
  r2.del(sid);
  assert.equal(r1.list().length, 0);
});

test("markEngine: panel state, asleep, two owners and switched off", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "PERMISO" });
  await waitFor(g, sid, isPermission);
  const row = () => ({
    session_id: sid,
    state: "cerrada",
    pid: /** @type {number | null} */ (null),
    entrypoint: "sdk-cli",
    last_activity: new Date().toISOString(),
  });
  const vs = {
    session_id: "cccccccc-0000-4000-8000-0000000000aa",
    state: "esperando",
    pid: 5,
    entrypoint: "claude-vscode",
  };
  const [a, b] = markEngine([row(), vs], { manager: g, on: true, processes: () => [] });
  assert.equal(a?.motor, "panel");
  assert.equal(a?.state, "necesita_input");
  assert.match(String(a?.needs_input_detail), /comando|Ejecutar|usar/i);
  assert.equal(b?.motor, "vscode");
  const [c] = markEngine([row()], {
    manager: g,
    on: true,
    processes: () => [{ pid: 9, entrypoint: "claude-vscode" }],
  });
  assert.equal(c?.dos_duenos, true);
  g.decide(sid, null, { decision: "allow" });
  await waitFor(g, sid, isTurnEnd);
  await putToSleep(g, sid);
  const [d] = markEngine([row()], { manager: g, on: true, processes: () => [] });
  assert.equal(d?.state, "esperando");
  assert.equal(d?.panel?.vivo, false);
  const [e] = markEngine([{ ...row(), last_activity: "2020-01-01T00:00:00Z" }], {
    manager: g,
    on: true,
    processes: () => [],
  });
  assert.equal(e?.state, "en_pausa");
  const [o] = markEngine(
    [{ session_id: "cccccccc-0000-4000-8000-0000000000bb", state: "necesita_input", pid: 7, entrypoint: "sdk-cli" }],
    { manager: g, on: true, processes: () => [] },
  );
  assert.equal(o?.motor, "otro", "alive in another process (terminal or another panel): neither panel nor VS Code");
  const [f] = markEngine([row()], { manager: g, on: false });
  assert.equal(f?.motor, null);
  assert.equal(f?.state, "cerrada");
  g.release(sid);
});

test("effort: --effort at launch; changing it relaunches the process (message queue, none lost)", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "uno", model: "sonnet", effort: "low" });
  const f1 = await waitFor(g, sid, isTurnEnd);
  assert.equal(lastText(g, sid), "eco:uno|sonnet|default|nueva|e=low");
  // Waiting: relaunched at once; the message that arrives while it closes waits in the queue and goes to the new process.
  g.configure(sid, { effort: "high" });
  assert.equal(g.state(sid)?.effort, "high");
  g.message(sid, "dos");
  await waitFor(g, sid, isText("eco:dos"), f1.seq);
  assert.equal(lastText(g, sid), "eco:dos|sonnet|default|resume|e=high");
  // Working: it applies when the turn in progress ends.
  g.message(sid, "LARGO");
  await waitFor(g, sid, isText("largo"));
  const before = lastSeq(g, sid);
  g.configure(sid, { effort: "medium" });
  g.interrupt(sid);
  await waitFor(g, sid, (e) => e.tipo === "cerrada", before, 5000);
  g.message(sid, "tres");
  await waitFor(g, sid, isText("eco:tres"));
  assert.equal(lastText(g, sid), "eco:tres|sonnet|default|resume|e=medium");
  assert.throws(() => g.configure(sid, { effort: "turbo" }), { reason: "effort" });
  assert.throws(() => g.create({ cwd: TMP, prompt: "x", effort: "turbo" }), { reason: "effort" });
  await putToSleep(g, sid);
});

test("a message written before the previous turn ends keeps the session working until its own turn ends", async () => {
  // The CLI queues a message that arrives during a turn and runs it next. The end of the first turn used to set the
  // session to waiting while the second ran, so an effort change restarted the process in the middle of that turn.
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "uno", model: "sonnet", effort: "low" });
  g.message(sid, "LARGO"); // written before the turn of "uno" ends
  await waitFor(g, sid, isText("largo"));
  assert.equal(g.state(sid)?.estado, "trabajando");
  const before = lastSeq(g, sid);
  g.configure(sid, { effort: "high" });
  const notice = await waitFor(g, sid, (e) => e.tipo === "aviso" && !!e.texto?.startsWith("Esfuerzo"), before);
  assert.equal(notice.texto, "Esfuerzo high: se aplica al terminar este turno");
  g.interrupt(sid);
  await waitFor(g, sid, (e) => e.tipo === "cerrada", before, 5000);
  g.message(sid, "tres");
  await waitFor(g, sid, isText("eco:tres"));
  assert.equal(lastText(g, sid), "eco:tres|sonnet|default|resume|e=high");
  await putToSleep(g, sid);
});

test("a message the CLI folded into the turn before settles as waiting", async () => {
  const { g } = fresh({ settleMs: 150 });
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "uno" });
  g.message(sid, "PLEGADO"); // no turn of its own: one result for both messages
  await waitFor(g, sid, isTurnEnd);
  assert.equal(g.state(sid)?.estado, "trabajando", "a second message is still counted right after the first result");
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(g.state(sid)?.estado, "esperando");
  await putToSleep(g, sid);
});

test("opusplan is a valid model", async () => {
  const { g } = fresh();
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "hola", model: "opusplan" });
  await waitFor(g, sid, isTurnEnd);
  assert.equal(lastText(g, sid), "eco:hola|opusplan|default|nueva");
  await putToSleep(g, sid);
});

test("closeAll kills every process the manager started (none outlives the server)", async () => {
  const { g } = fresh();
  const a = g.create({ cwd: TMP, prompt: "hola" });
  const b = g.create({ cwd: TMP, prompt: "LARGO" });
  await waitFor(g, a.session_id, isTurnEnd);
  await waitFor(g, b.session_id, isText("largo"));
  const pids = [a, b].map((x) => g.state(x.session_id)?.pid);
  assert.ok(pids.every((p) => typeof p === "number"));
  const seen = [a, b].map((x) => lastSeq(g, x.session_id));
  g.closeAll();
  await waitFor(g, a.session_id, (e) => e.tipo === "cerrada", seen[0]);
  await waitFor(g, b.session_id, (e) => e.tipo === "cerrada", seen[1]);
  for (const pid of pids) assert.throws(() => process.kill(Number(pid), 0), "the process is gone");
  assert.equal(g.state(a.session_id)?.vivo, false);
});
