// The panel page ships a real Content-Security-Policy (scripts and styles from the page itself, the inline script only by
// hash, images self and data), cannot be framed, and an internal error never sends its text (paths, stack) to the client.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "csp-test-")));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
const children = [];
after(() => { for (const c of children) c.kill(); fs.rmSync(DIR, { recursive: true, force: true }); });

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const { register } = await import("../src/rutas/panel.mjs");
const routes = new Map();
register({ get: (p, h) => routes.set(String(p), h), post() {} }, { token: { value: "tok" } });

/** Serves a page route against a fake request and returns what it sent. */
function serve(route) {
  const out = {};
  routes.get(route)({ req: { headers: {} }, query: new URLSearchParams(), send: (code, type, body, headers) => Object.assign(out, { code, type, body: String(body), headers: headers ?? {} }) });
  return out;
}
const directives = (csp) => Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
const sha = (text) => `'sha256-${crypto.createHash("sha256").update(text).digest("base64")}'`;
const inlineScripts = (html) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

for (const route of ["/", "/m"]) {
  test(`${route}: strict CSP, hashed inline scripts only, no framing`, () => {
    const page = serve(route);
    assert.equal(page.code, 200);
    const csp = page.headers["content-security-policy"];
    assert.ok(csp, "the page carries a Content-Security-Policy");
    const d = directives(csp);
    assert.deepEqual(d["default-src"], ["'self'"]);
    assert.deepEqual(d["frame-ancestors"], ["'none'"]);
    assert.deepEqual(d["object-src"], ["'none'"]);
    assert.deepEqual(d["base-uri"], ["'none'"]);
    assert.ok(d["img-src"].every((s) => ["'self'", "data:", "blob:"].includes(s)), `img-src ${d["img-src"]}`);
    assert.ok(!d["script-src"].includes("'unsafe-inline'") && !d["script-src"].includes("'unsafe-eval'"), "scripts never allow unsafe-inline or eval");
    assert.equal(page.headers["x-frame-options"], "DENY");
    // Every inline script of the page as served is allowed by its hash; script injected into the page text is not.
    for (const s of inlineScripts(page.body)) assert.ok(d["script-src"].includes(sha(s)), "inline script has its hash");
    assert.ok(!d["script-src"].includes(sha("fetch('/api/x',{headers:{'x-monitor-token':document.title}})")));
    // No inline event handler attribute: the policy blocks them, so the page must not depend on them.
    assert.ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(page.body), "no inline event handlers");
  });

  test(`${route}: every script and stylesheet the page loads is a file of the panel`, () => {
    const page = serve(route);
    const refs = [...page.body.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith("data:"));
    assert.ok(refs.length > 0);
    for (const u of refs) {
      assert.match(u, /^\/static\/[a-z0-9_.-]+$/i, `${u} is served by the panel itself`);
      assert.ok(fs.existsSync(path.join(SRC, u.slice(1))), `${u} exists`);
    }
  });
}

test("an internal error answers a generic message, never the error text", async () => {
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const child = spawn(process.execPath, [path.join(SRC, "dashboard.mjs")], {
    env: { ...process.env, PANEL_PORT: String(port), PANEL_KEYBOARD: "0" }, stdio: "ignore", windowsHide: true,
  });
  children.push(child);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 160; i++) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  // A malformed percent sequence makes decodeURIComponent throw inside the /ver route: an unhandled route error.
  const r = await fetch(`${base}/ver/%E0%A4%A`);
  const text = await r.text();
  assert.equal(r.status, 500);
  assert.equal(text, "error interno del panel");
});
