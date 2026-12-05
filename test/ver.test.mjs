// /ver never crashes the server on a read error: the file was streamed with no error handler, so one that vanished
// or could not be read between the check and the read threw an uncaught exception. A folder named like a page
// reproduces it deterministically (EISDIR).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";

const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ver-test-")));
const CLAUDE = path.join(DIR, "claude");
const ROOT = path.join(DIR, "work");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.PANEL_WORKSPACE_ROOTS = ROOT;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

// docs/report.html is really a folder: it passes every /ver rule and reading it fails. The session's answer mentions
// docs/ok.html, so docs/ is the folder of a generated page and everything under it is servable. The fixture uses a
// mention, not a Write: the panel skips written paths under a temp folder, and this fixture lives in the system temp.
const repo = path.join(ROOT, "repo");
const page = path.join(repo, "docs", "report.html");
const ok = path.join(repo, "docs", "ok.html");
fs.mkdirSync(page, { recursive: true });
fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
fs.writeFileSync(ok, "<p>hola</p>");
const sid = "aaaaaaaa-0000-4000-8000-000000000071";
const proj = path.join(CLAUDE, "projects", "d--work-repo");
fs.mkdirSync(proj, { recursive: true });
const at = new Date().toISOString();
const records = [
  { type: "user", timestamp: at, cwd: repo, message: { role: "user", content: "haz el informe" } },
  { type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "text", text: `Listo: [informe](${ok.split(path.sep).join("/")})` }] } },
];
fs.writeFileSync(path.join(proj, `${sid}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");

const { collectSessions, resolveServable } = await import("../src/core.mjs");
const { register } = await import("../src/rutas/panel.mjs");
const routes = new Map();
register({ get: (p, h) => routes.set(String(p), h), post() {} }, { token: { value: "t" } });
const ver = [...routes.entries()].find(([k]) => k.includes("ver"))?.[1];

/** Runs /ver against a fake response; resolves when it answers or closes, or after 3 s. */
async function pedir(file) {
  const seen = { status: null, destroyed: false, body: "" };
  const res = Object.assign(new Writable({ write(chunk, _e, done) { seen.body += chunk; done(); } }), {
    headersSent: false,
    writeHead(status) { seen.status = status; this.headersSent = true; return this; },
  });
  const hecho = new Promise((resolve) => {
    res.on("close", () => { seen.destroyed = true; resolve(); });
    res.on("finish", resolve);
    const ctx = {
      url: new URL(`http://127.0.0.1/ver/${encodeURI(file.split(path.sep).join("/"))}`), res,
      send(status, _type, body) { seen.status = status; seen.body = String(body ?? ""); resolve(); },
    };
    ver(ctx);
  });
  await Promise.race([hecho, new Promise((r) => setTimeout(r, 3000))]);
  return seen;
}

test("precondition: the folder named like a page passes the serving rules", () => {
  // Without this, a 404 could come from the serving rules instead of the read-error handling.
  const { sessions } = collectSessions({ hours: 168, includeArchived: true });
  assert.ok(resolveServable(page, sessions), "the folder is servable, so /ver goes on to read it");
});

test("a file that cannot be read answers 404 instead of crashing the server", async () => {
  assert.ok(ver, "the /ver route is registered");
  const seen = await pedir(page);
  assert.equal(seen.status, 404, `answered ${seen.status}, closed ${seen.destroyed}`);
});

test("a readable file is still served with 200", async () => {
  const seen = await pedir(ok);
  assert.equal(seen.status, 200);
  assert.equal(seen.body, "<p>hola</p>");
});
