// Fake CLI for test/panel-cli/*.test.mjs: imitates the stream-json protocol of `claude -p` with no network and no model.
// By the message text: PERMISO asks for a Bash permission, PREGUNTA uses AskUserQuestion, LARGO says "largo" and waits for an interrupt
// CONTROL sends an unsupported control request and PLEGADO gets no turn of its own. Any other text is echoed back.
// Accepts --session-id / --resume / --model / --permission-mode / --effort and the control requests set_model and
// set_permission_mode.
import readline from "node:readline";

/**
 * What the panel answers to a permission request (the `response` of a control_response), or the error it sent.
 * @typedef {{ behavior?: string, message?: string, updatedInput?: { command?: string, answers?: Record<string, string> },
 *   updatedPermissions?: { destination: string }[], __error?: string }} Reply
 */

const args = process.argv.slice(2);
/** @param {string} k */
const arg = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? (args[i + 1] ?? null) : null;
};
const sessionId = arg("--session-id") ?? arg("--resume") ?? "cccccccc-0000-4000-8000-000000000001";
let model = arg("--model") ?? "falso";
let modo = arg("--permission-mode") ?? "default";
const effort = arg("--effort");
/** @param {object} o */
const out = (o) => {
  process.stdout.write(`${JSON.stringify(o)}\n`);
};
/** @type {Map<string, (reply: Reply) => void>} */
const waits = new Map(); // request_id -> resolve
let n = 0;
/** @type {(() => void) | null} */
let inLong = null;

/** @param {string} t */
const texto = (t) => out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: t }] } });
const fin = (ok = true, subtype = "success") =>
  out({
    type: "result",
    subtype,
    is_error: !ok,
    total_cost_usd: 0.01,
    duration_ms: 5,
    result: ok ? "" : "cortado",
    session_id: sessionId,
  });
/**
 * @param {string} tool_name
 * @param {object} input
 * @param {object[]} [permission_suggestions]
 * @returns {Promise<Reply>}
 */
const pedir = (tool_name, input, permission_suggestions) =>
  new Promise((resolve) => {
    const request_id = `req-${++n}`;
    waits.set(request_id, resolve);
    out({
      type: "control_request",
      request_id,
      request: { subtype: "can_use_tool", tool_name, input, description: `usar ${tool_name}`, permission_suggestions },
    });
  });

/** @param {string} msg */
async function turno(msg) {
  // PLEGADO: a message the CLI folded into the turn before it, so it gets no turn (and no result) of its own.
  if (msg.includes("PLEGADO")) return;
  out({ type: "system", subtype: "init", session_id: sessionId, model, permissionMode: modo, cwd: process.cwd() });
  if (msg.includes("PERMISO")) {
    out({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "echo hola" } }] },
    });
    // A rule already allowed at launch (--allowedTools): no question.
    if (args.includes("Bash(echo hola)")) {
      texto("permitido-sin-preguntar");
      return fin();
    }
    const r = await pedir("Bash", { command: "echo hola" }, [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "echo hola" }],
        behavior: "allow",
        destination: "localSettings",
      },
    ]);
    const ok = r.behavior === "allow";
    out({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tu1", is_error: !ok, content: ok ? "hola" : r.message }],
      },
    });
    texto(
      ok
        ? `permitido:${r.updatedInput?.command}${r.updatedPermissions ? `:reglas=${r.updatedPermissions.map((x) => x.destination).join(",")}` : ""}`
        : `rechazado:${r.message}`,
    );
    return fin();
  }
  if (msg.includes("PREGUNTA")) {
    const input = {
      questions: [
        { question: "¿Color?", header: "Color", multiSelect: false, options: [{ label: "Rojo" }, { label: "Azul" }] },
      ],
    };
    const r = await pedir("AskUserQuestion", input);
    texto(r.behavior === "allow" ? `respuesta:${r.updatedInput?.answers?.["¿Color?"]}` : "sin respuesta");
    return fin();
  }
  if (msg.includes("LARGO")) {
    texto("largo"); // the turn has started: a test can wait for this before it interrupts
    // Like a real turn in progress, it keeps the process alive even if its input closes (only an interrupt or a kill ends it).
    const keepAlive = setInterval(() => {}, 1000);
    await new Promise((resolve) => {
      inLong = () => resolve(undefined);
    });
    clearInterval(keepAlive);
    return fin(false, "error_during_execution");
  }
  if (msg.includes("CONTROL")) {
    const request_id = `req-${++n}`;
    const r = await new Promise((/** @type {(reply: Reply) => void} */ resolve) => {
      waits.set(request_id, resolve);
      out({ type: "control_request", request_id, request: { subtype: "hook_callback" } });
    });
    texto(`control:${r.__error ?? "ok"}`);
    return fin();
  }
  texto(
    `eco:${msg.slice(0, 60)}|${model}|${modo}|${args.includes("--resume") ? "resume" : "nueva"}${effort ? `|e=${effort}` : ""}`,
  );
  return fin();
}

let cola = Promise.resolve();
readline
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const m = JSON.parse(line);
    if (m.type === "user") {
      cola = cola.then(() => turno(String(m.message.content)));
      return;
    }
    if (m.type === "control_response") {
      const r = m.response;
      const fn = waits.get(r.request_id);
      waits.delete(r.request_id);
      fn?.(r.subtype === "error" ? { __error: r.error } : r.response);
      return;
    }
    if (m.type === "control_request") {
      const q = m.request;
      if (q.subtype === "interrupt") {
        inLong?.();
        inLong = null;
      }
      if (q.subtype === "set_model") model = q.model;
      if (q.subtype === "set_permission_mode") modo = q.mode;
      out({ type: "control_response", response: { subtype: "success", request_id: m.request_id } });
    }
  })
  .on("close", () => cola.then(() => process.exit(0)));
