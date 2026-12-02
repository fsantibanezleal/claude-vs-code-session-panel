// Verifiable task with escalation (src/panel-cli/escalation.mjs) over the real manager with the fake CLI
// (upstream db69f00 test/escalamiento).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { removeTree } from "../fixtures/remove-tree.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-escalation-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
const { createManager, createRegistry } = await import("../../src/panel-cli/manager.mjs");
const { createEscalation, startRung, LADDER, runVerification, failureMessage } = await import(
  "../../src/panel-cli/escalation.mjs"
);

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "fake-claude.mjs");
/** @type {ReturnType<typeof createManager>[]} */
const started = [];
after(async () => {
  for (const m of started) m.closeAll();
  await removeTree(TMP);
});
const fakeManager = () => {
  const g = createManager({
    exe: process.execPath,
    prefix: [FAKE],
    env: { ...process.env },
    registry: createRegistry({ memory: true }),
    autoAccept: () => false,
    onAutoAccept: () => {},
    idleMs: 0,
  });
  started.push(g);
  return g;
};
/**
 * @param {() => boolean} cond
 * @param {number} [ms]
 */
const until = async (cond, ms = 25000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 40));
  }
};
const rung = (/** @type {string} */ model, /** @type {string | null} */ effort) => LADDER[startRung(model, effort)];

test("startRung: starts at the model and effort asked for", () => {
  assert.deepEqual(rung("sonnet", "low"), { model: "sonnet", effort: "low" });
  assert.deepEqual(rung("sonnet", "medium"), { model: "sonnet", effort: "medium" });
  assert.deepEqual(rung("opus", "medium"), { model: "opus", effort: "medium" });
  assert.deepEqual(rung("opusplan", "low"), { model: "opus", effort: "medium" });
  assert.deepEqual(rung("haiku", null), { model: "sonnet", effort: "medium" });
});

test("escalates effort and then model until the verification passes", async () => {
  const g = fakeManager();
  let calls = 0;
  const verify = async () => {
    calls++;
    return calls < 4
      ? { ok: false, codigo: 1, salida: `falla ${calls}`, ms: 1 }
      : { ok: true, codigo: 0, salida: "", ms: 1 };
  };
  const esc = createEscalation({ manager: g, verify });
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "arregla", model: "sonnet", effort: "low" });
  const t0 = esc.watch(sid, { cmd: "npm test", cwd: TMP, model: "sonnet", effort: "low", maxIntentos: 6 });
  assert.equal(t0.estado, "trabajando");
  await until(() => esc.state(sid)?.estado === "ok");
  const t = esc.state(sid);
  assert.equal(calls, 4);
  assert.equal(t?.intento, 4);
  // sonnet·low, sonnet·medium, sonnet·high, opus·medium (passes)
  assert.deepEqual(
    t?.historial.map((h) => `${h.model}·${h.effort}:${h.ok}`),
    ["sonnet·low:false", "sonnet·medium:false", "sonnet·high:false", "opus·medium:true"],
  );
  assert.deepEqual(t?.nivel, { model: "opus", effort: "medium" });
  // The process was relaunched with the new effort and received the failure output.
  const echoes = g.events(sid).flatMap((e) => (e.tipo === "texto" && e.texto ? [e.texto] : []));
  assert.ok(
    echoes.some((x) => /^eco:La verificación automática falló/.test(x) && x.includes("|e=medium")),
    echoes.join("\n"),
  );
  const last = echoes.at(-1) ?? "";
  assert.ok(last.includes("|opus|") && last.includes("|e=medium"), last);
  g.release(sid);
});

test("stops after the maximum attempts and can be resumed or stopped", async () => {
  const g = fakeManager();
  const esc = createEscalation({
    manager: g,
    verify: async () => ({ ok: false, codigo: 2, salida: "siempre falla", ms: 1 }),
  });
  const { session_id: sid } = g.create({ cwd: TMP, prompt: "arregla", model: "sonnet", effort: "medium" });
  esc.watch(sid, { cmd: "pytest", cwd: TMP, model: "sonnet", effort: "medium", maxIntentos: 2 });
  await until(() => esc.state(sid)?.estado === "fallo");
  assert.equal(esc.state(sid)?.intento, 2);
  assert.equal(esc.state(sid)?.ultima?.salida, "siempre falla");
  assert.deepEqual(esc.resume(sid), { ok: true });
  assert.equal(esc.state(sid)?.estado, "trabajando");
  assert.deepEqual(esc.stop(sid), { ok: true });
  assert.equal(esc.state(sid)?.estado, "detenida");
  assert.deepEqual(esc.stop("cccccccc-0000-4000-8000-00000000dead"), { ok: false, reason: "sin_tarea" });
  assert.throws(() => esc.watch(sid, { cmd: "  ", cwd: TMP }), { reason: "verificacion" });
  g.release(sid);
});

test("runVerification runs the command in the folder and clips the output", async () => {
  fs.writeFileSync(path.join(TMP, "ok.txt"), "x");
  const ok = await runVerification(
    `"${process.execPath}" -e "process.exit(require('fs').existsSync('ok.txt')?0:1)"`,
    TMP,
  );
  assert.equal(ok.ok, true);
  const bad = await runVerification(`"${process.execPath}" -e "console.error('roto');process.exit(3)"`, TMP);
  assert.equal(bad.ok, false);
  assert.equal(bad.codigo, 3);
  assert.match(bad.salida, /roto/);
  assert.match(
    failureMessage("npm test", bad, 1, { model: "sonnet", effort: "high" }),
    /código de salida 3[\s\S]*roto[\s\S]*sonnet y esfuerzo high/,
  );
});
