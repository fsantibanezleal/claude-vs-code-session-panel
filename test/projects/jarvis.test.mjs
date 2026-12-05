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
const { isJarvisSession, readJarvisFile } = await import("../../src/projects/jarvis-state.mjs");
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
  /** @type {[string, { force?: boolean } | undefined][]} */
  const slept = [];
  let n = 0;
  return {
    created,
    messages,
    slept,
    sleep: (/** @type {string} */ id, /** @type {{ force?: boolean }} */ o) => {
      slept.push([id, o]);
      return { ok: true };
    },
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
  // `anteriores` (the former ids, port review F2) is the only addition to upstream's fields, and only after a reset.
  assert.deepEqual(
    Object.keys(raw)
      .filter((k) => k !== "anteriores")
      .sort(),
    ["creada", "session_id"],
  );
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

const JARVIS_JSON = path.join(String(process.env.PANEL_DATA_DIR), "jarvis.json");

test("F2: resetJarvis ends the old process (forced) before it forgets it, and the old id stays Jarvis for every guard", () => {
  const g = fakeManager();
  const a = J.talk(asManager(g), "antes del reinicio");
  assert.ok("session_id" in a);
  const old = a.session_id;
  J.resetJarvis(asManager(g));
  assert.deepEqual(g.slept, [[old, { force: true }]], "the old process is ended, not only forgotten");
  assert.equal(J.jarvisId(asManager(g)), null, "it is no longer the current Jarvis");
  assert.equal(isJarvisSession(old), true, "but it is still recognised as a former Jarvis");
  setAutoAcceptAll(true);
  setSessionMeta(old, { auto_accept: true });
  assert.equal(isAutoAccepted(old), false, "no auto-accept path approves the old session after the reset");
  assert.equal(autoAcceptStatus().sessions.includes(old), false);
  setAutoAcceptAll(false);
  setSessionMeta(old, { auto_accept: false });
  assert.equal(readJarvisFile().anterior, old, "upstream's `anterior` field is still written");
});

test("F2: the former ids survive the next conversation and the list is bounded (newest kept)", () => {
  const g = fakeManager();
  /** @type {string[]} */
  const ids = [];
  for (let i = 0; i < 25; i++) {
    const a = J.talk(asManager(g), `conversacion ${i}`);
    assert.ok("session_id" in a);
    ids.push(a.session_id);
    J.resetJarvis(asManager(g));
  }
  const raw = JSON.parse(fs.readFileSync(JARVIS_JSON, "utf8"));
  assert.ok(Array.isArray(raw.anteriores));
  assert.ok(raw.anteriores.length <= 20, "bounded");
  assert.equal(isJarvisSession(ids.at(-1)), true, "the newest former id is kept");
  assert.equal(isJarvisSession(ids.at(-2)), true);
  const b = J.talk(asManager(g), "otra");
  assert.ok("session_id" in b);
  assert.equal(isJarvisSession(ids.at(-1)), true, "talk() does not drop the former ids");
  assert.equal(isJarvisSession(b.session_id), true);
  J.resetJarvis(asManager(g));
});

test("F2: an unreadable jarvis.json is never read as 'no Jarvis' for a session that ran the Jarvis prompt", () => {
  // Rule (jarvis-state.mjs): while the Jarvis state cannot be read, a panel session whose first prompt is the Jarvis
  // prompt is never auto-accepted; any other session keeps its normal behaviour.
  const claude = String(process.env.CLAUDE_CONFIG_DIR);
  const jarvisSid = "cccccccc-0000-4000-8000-000000000201";
  const plainSid = "cccccccc-0000-4000-8000-000000000202";
  const line = (/** @type {string} */ t) => `${JSON.stringify({ type: "user", message: { content: t } })}\n`;
  for (const [sid, text] of /** @type {const} */ ([
    [jarvisSid, `${J.instructions()}\n\n---\nPrimer mensaje:\nhola`],
    [plainSid, "una pregunta normal"],
  ])) {
    const f = path.join(claude, "projects", "c--work-repo", `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, line(text));
  }
  const keep = fs.existsSync(JARVIS_JSON) ? fs.readFileSync(JARVIS_JSON, "utf8") : null;
  try {
    fs.writeFileSync(JARVIS_JSON, "{ this is not json");
    setAutoAcceptAll(true);
    assert.equal(isJarvisSession(jarvisSid), true, "unknown state: a session that ran the Jarvis prompt is Jarvis");
    assert.equal(isAutoAccepted(jarvisSid), false, "so it is never auto-accepted");
    assert.equal(isJarvisSession(plainSid), false);
    assert.equal(isAutoAccepted(plainSid), true, "an ordinary session is not blocked by a broken file");
  } finally {
    setAutoAcceptAll(false);
    if (keep === null) fs.rmSync(JARVIS_JSON, { force: true });
    else fs.writeFileSync(JARVIS_JSON, keep);
  }
  // A missing file is a readable state (no Jarvis yet), not an unknown one.
  fs.rmSync(JARVIS_JSON, { force: true });
  setAutoAcceptAll(true);
  assert.equal(isAutoAccepted(jarvisSid), true, "no jarvis.json at all means no Jarvis was ever created here");
  setAutoAcceptAll(false);
});
