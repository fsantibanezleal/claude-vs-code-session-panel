// POST /api/flujos/instrucciones/proponer (upstream 38a6927): the scribe drafts instrucciones.md from the card, the
// threads and the current text, and saves nothing. The model is a stand-in; the project name never leaves the folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(process.env.TEMP ?? os.tmpdir(), "bbbbbbbb-proposal-"));
const PROJECTS = path.join(DIR, "projects");
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.PANEL_PROJECTS_DIR = PROJECTS;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_SCRIBE = "1";
process.env.PANEL_PROJECTS_GIT = "0";

const { createRouter, send } = await import("../../src/server/http.mjs");
const routes = await import("../../src/server/routes/projects.mjs");
const { setModelForTests } = await import("../../src/projects/scribe.mjs");
const C = await import("../../src/projects/changes.mjs");

/** @type {string | null} */
let lastPrompt = null;
let answer = "";
setModelForTests(async (prompt) => {
  lastPrompt = prompt;
  return { ok: true, text: answer, cost: 0.003, usage: {} };
});

/** @type {http.Server} */
let server;
let base = "";
before(async () => {
  const router = createRouter({ token: { check: () => true } });
  routes.register(router);
  server = http.createServer(async (req, res) => {
    try {
      if (!(await router.handle(req, res, new URL(req.url ?? "/", "http://127.0.0.1"))))
        send(res, 404, "text/plain", "no");
    } catch {
      send(res, 500, "text/plain", "error");
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(undefined)));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  base = `http://127.0.0.1:${address.port}`;
  assert.equal(C.createProject("demo", "Demo").ok, true);
  assert.equal(C.createThread("demo", "uno").ok, true);
});
after(() => {
  setModelForTests(null);
  server.closeAllConnections();
  server.close();
  fs.rmSync(DIR, { recursive: true, force: true });
});

/** @param {unknown} body */
const propose = async (body) => {
  const r = await fetch(`${base}/api/flujos/instrucciones/proponer`, { method: "POST", body: JSON.stringify(body) });
  return {
    status: r.status,
    json: /** @type {{ ok?: boolean, reason?: string, markdown?: string, chars?: number }} */ (await r.json()),
  };
};

test("a project name that leaves the folder or starts with a dot is a 400 and the model is never called", async () => {
  lastPrompt = null;
  for (const project of ["../x", "a/b", ".hidden", "", undefined]) {
    const r = await propose({ project });
    assert.equal(r.status, 400, String(project));
    assert.equal(r.json.reason, "parametros");
  }
  assert.equal(lastPrompt, null);
});

test("it answers a draft built from the card and the threads, cleaned of a code fence, and writes nothing", async () => {
  answer = `\`\`\`markdown\n# Instrucciones · demo\n\n## Convenciones\n- ${"Escribe en español y corre npm test antes de entregar. ".repeat(3)}\n\`\`\``;
  const dir = path.join(PROJECTS, "demo");
  const before = fs.readdirSync(dir).sort();
  const r = await propose({ project: "demo" });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.markdown?.startsWith("# Instrucciones · demo"));
  assert.ok(!r.json.markdown?.includes("```"));
  assert.match(String(lastPrompt), /<ficha>/);
  assert.match(String(lastPrompt), /<hilo nombre="uno">/);
  assert.deepEqual(fs.readdirSync(dir).sort(), before, "no instrucciones.md was created");
});

test("a project with no card and a too short answer are refused with their reason", async () => {
  assert.deepEqual((await propose({ project: "nope" })).json, { ok: false, reason: "sin_ficha" });
  answer = "# x";
  assert.equal((await propose({ project: "demo" })).json.reason, "respuesta_no_valida");
});
