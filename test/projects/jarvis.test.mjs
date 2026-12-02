// Jarvis (src/projects/jarvis.mjs, upstream test/jarvis.test.mjs of feat/jefe 168db17): a single panel session that is
// reused, with the reads of the CLI allowed, and the safety rules: it never auto-accepts and its actions always ask.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-test-"));
process.env.PANEL_DATA_DIR = path.join(tmp, "data");
process.env.PANEL_CONFIG = path.join(tmp, "no-config.json");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.PANEL_KEYBOARD = "0";
fs.mkdirSync(process.env.PANEL_DATA_DIR, { recursive: true });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const J = await import("../../src/projects/jarvis.mjs");
const { isJarvisSession } = await import("../../src/projects/jarvis-state.mjs");
const { isAutoAccepted, autoAcceptStatus, setAutoAcceptAll } = await import("../../src/automation/auto-accept.mjs");
const { setSessionMeta } = await import("../../src/sessions/index.mjs");

/**
 * A manager standing in for the panel's: it records what Jarvis asks of it.
 * @typedef {{ id: string, cwd?: string, prompt?: unknown, model?: string, modo?: string, reglas?: string[] }} Created
 */
function fakeManager() {
  /** @type {Set<string>} */
  const owned = new Set();
  /** @type {Created[]} */
  const created = [];
  /** @type {[string, string][]} */
  const messages = [];
  let n = 0;
  return {
    created,
    messages,
    owns: (/** @type {string} */ id) => owned.has(id),
    state: (/** @type {string} */ id) => (owned.has(id) ? { vivo: true, estado: "esperando" } : null),
    /** @param {{ cwd?: string, prompt?: unknown, model?: string, modo?: string, reglas?: string[] }} o */
    create: (o) => {
      const id = `aaaaaaaa-0000-4000-8000-00000000010${++n}`;
      owned.add(id);
      created.push({ ...o, id });
      return { ok: /** @type {const} */ (true), session_id: id };
    },
    message: (/** @type {string} */ id, /** @type {string} */ t) => {
      messages.push([id, t]);
      return { ok: true };
    },
  };
}
/** @param {ReturnType<typeof fakeManager>} m */
const asManager = (m) =>
  /** @type {import("../../src/projects/jarvis.mjs").JarvisManager} */ (/** @type {unknown} */ (m));

test("talk: the first time it creates the session with instructions and rules; afterwards it writes to the same one", () => {
  const g = fakeManager();
  const a = J.talk(asManager(g), "¿qué me espera?");
  assert.equal(a.ok, true);
  assert.equal("nueva" in a && a.nueva, true);
  const c = g.created[0];
  assert.ok(c);
  assert.match(String(c.prompt), /Eres Jarvis/);
  assert.match(String(c.prompt), /¿qué me espera\?$/);
  assert.equal(c.model, "sonnet");
  assert.equal(c.modo, "default");
  assert.ok(c.reglas?.includes(`Bash(${J.CLI} pendientes:*)`));
  assert.equal(
    c.reglas?.some((r) => /responder|enviar|archivar|derivar|terminar|reiniciar|nueva|hilo/.test(r)),
    false,
    "whatever acts asks for permission",
  );
  assert.ok(
    fs.existsSync(path.join(String(c.cwd), "src", "cli", "sessions.mjs")),
    "it runs at the root of the panel repository",
  );
  assert.match(J.CLI, /^node .*src\/cli\/sessions\.mjs"?$/, "an absolute path to our CLI entry");
  assert.ok(path.isAbsolute(J.CLI.replace(/^node "?/, "").replace(/"$/, "")));

  const b = J.talk(asManager(g), "aprueba el de alertas");
  assert.equal("nueva" in b && b.nueva, false);
  assert.equal("session_id" in b && b.session_id, "session_id" in a && a.session_id);
  assert.deepEqual(g.messages, [["session_id" in a ? a.session_id : "", "aprueba el de alertas"]]);
  assert.equal(J.jarvisStatus(asManager(g)).session_id, "session_id" in a ? a.session_id : "");
  assert.equal(J.talk(asManager(g), " ").ok, false);
});

test("resetJarvis: forgets the session; the next message creates another", () => {
  const g = fakeManager();
  const a = J.talk(asManager(g), "hola");
  assert.ok("session_id" in a);
  assert.equal(J.resetJarvis(asManager(g)).anterior, a.session_id);
  assert.equal(J.jarvisId(asManager(g)), null);
  const b = J.talk(asManager(g), "hola de nuevo");
  assert.ok("session_id" in b);
  assert.equal("nueva" in b && b.nueva, true);
  assert.notEqual(b.session_id, a.session_id);
});

test("jarvis.json keeps the id in the format upstream writes", () => {
  const g = fakeManager();
  const a = J.talk(asManager(g), "formato");
  assert.ok("session_id" in a);
  const raw = JSON.parse(fs.readFileSync(path.join(String(process.env.PANEL_DATA_DIR), "jarvis.json"), "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), ["creada", "session_id"]);
  assert.equal(raw.session_id, a.session_id);
  assert.equal(isJarvisSession(a.session_id), true);
  assert.equal(isJarvisSession("bbbbbbbb-0000-4000-8000-000000000999"), false);
});

test("safety: the Jarvis session is never auto-accepted, by the session flag or by the global switch", () => {
  const g = fakeManager();
  const a = J.talk(asManager(g), "seguridad");
  assert.ok("session_id" in a);
  const other = "bbbbbbbb-0000-4000-8000-000000000998";
  setSessionMeta(a.session_id, { auto_accept: true });
  setSessionMeta(other, { auto_accept: true });
  assert.equal(isAutoAccepted(a.session_id), false, "its own flag does not count");
  assert.equal(isAutoAccepted(other), true, "another session keeps its flag");
  assert.equal(
    autoAcceptStatus().sessions.includes(a.session_id),
    false,
    "the status never lists Jarvis among the auto-accepted sessions",
  );
  setSessionMeta(other, { auto_accept: false });
  setAutoAcceptAll(true);
  assert.equal(isAutoAccepted(a.session_id), false, "the global switch does not reach it");
  assert.equal(isAutoAccepted(other), true, "but it reaches the others");
  setAutoAcceptAll(false);
  setSessionMeta(a.session_id, { auto_accept: false });
});
