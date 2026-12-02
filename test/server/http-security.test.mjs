// HTTP surface of the real server (src/server/main.mjs on an isolated fixture): the checks of rule R15 of the
// dependency policy and findings S2 and S3 of the threat model (dependency-security D3). A hostile Host answers 421, a
// state-changing request from another site (Origin or Sec-Fetch-Site) answers 403 before its body is read and even with
// a valid token, a missing or wrong token answers 403, the page carries the CSP and frame headers, and the panel's own
// page and the CLI (no Origin, no Sec-Fetch-Site) keep working.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { removeTree } from "../fixtures/remove-tree.mjs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "http-security-test-"));
const CLAUDE = path.join(TMP, "claude");
fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
fs.mkdirSync(path.join(TMP, "work"), { recursive: true });

/** @type {import("node:child_process").ChildProcess | null} */
let child = null;
let port = 0;
let token = "";

/** @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port: p } = /** @type {import("node:net").AddressInfo} */ (s.address());
      s.close(() => resolve(p));
    });
  });

/**
 * One request to the server with exact headers (Host included).
 * @param {{ method?: string, url?: string, headers?: Record<string, string>, body?: string, keepOpen?: boolean }} o
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, text: string }>}
 */
function request(o) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: o.url ?? "/",
        method: o.method ?? "GET",
        headers: { host: `127.0.0.1:${port}`, ...o.headers },
        agent: false,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => {
          text += d;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (o.keepOpen) {
      req.flushHeaders();
      return;
    }
    req.end(o.body);
  });
}

before(async () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^PANEL_/i.test(k)) delete env[k];
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: CLAUDE,
    PANEL_CONFIG: path.join(TMP, "no-config.json"),
    PANEL_DATA_DIR: path.join(TMP, "data"),
    PANEL_WORKSPACE_ROOTS: path.join(TMP, "work"),
    PANEL_SCRIBE: "0",
    PANEL_KEYBOARD: "0",
    PANEL_GITHUB: "0",
    PANEL_PROJECTS_GIT: "0",
    PANEL_CLAUDE_EXE: process.execPath,
    TEMP: TMP,
    TMP,
  });
  port = await freePort();
  child = spawn(process.execPath, [path.join(ROOT, "src", "server", "main.mjs"), "--port", String(port)], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  const until = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the server exited with ${child.exitCode}`);
    if (Date.now() > until) throw new Error("the server did not answer /health in 60 s");
    try {
      const r = await request({ url: "/health" });
      if (r.status === 200) break;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const page = await request({});
  token = /<meta name="monitor-token" content="([0-9a-f]{48})">/.exec(page.text)?.[1] ?? "";
  assert.ok(token, "the page carries the token");
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise((r) => {
      child?.once("exit", r);
      setTimeout(r, 5000).unref();
    });
  }
  removeTree(TMP);
});

/** A harmless state-changing route: switches the remote approval mode off. */
const MODE = "/api/permisos/modo";
const BODY = JSON.stringify({ on: false });
const JSON_TYPE = { "content-type": "application/json" };

test("a hostile Host header answers 421 (DNS rebinding)", async () => {
  for (const host of ["evil.example", `evil.example:${port}`, "127.0.0.1", `127.0.0.1.evil.example:${port}`]) {
    const r = await request({ headers: { host } });
    assert.equal(r.status, 421, host);
  }
  assert.equal((await request({ headers: { host: `localhost:${port}` } })).status, 200);
});

test("the page carries the CSP and the frame headers", async () => {
  const r = await request({});
  assert.equal(r.status, 200);
  const csp = String(r.headers["content-security-policy"] ?? "");
  for (const d of ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'"])
    assert.ok(csp.includes(d), `CSP has ${d}: ${csp}`);
  assert.match(csp, /script-src 'self' 'sha256-/);
  assert.equal(r.headers["x-frame-options"], "DENY");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["referrer-policy"], "no-referrer");
  assert.equal(r.headers["access-control-allow-origin"], undefined, "no CORS header");
});

test("a POST without the token or with a wrong token answers 403", async () => {
  assert.equal((await request({ method: "POST", url: MODE, headers: JSON_TYPE, body: BODY })).status, 403);
  const wrong = { ...JSON_TYPE, "x-monitor-token": "0".repeat(48) };
  assert.equal((await request({ method: "POST", url: MODE, headers: wrong, body: BODY })).status, 403);
});

test("a cross-site POST is refused with 403 even with a valid token", async () => {
  const withToken = { ...JSON_TYPE, "x-monitor-token": token };
  /** @type {Record<string, string>[]} */
  const cases = [
    { origin: "http://evil.example", "sec-fetch-site": "cross-site" },
    { origin: "http://evil.example" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { origin: "null" },
    { origin: `http://127.0.0.1:${port + 1}` },
    { origin: `https://127.0.0.1:${port}` },
    { origin: `http://localhost.evil.example:${port}` },
  ];
  for (const extra of cases) {
    const r = await request({ method: "POST", url: MODE, headers: { ...withToken, ...extra }, body: BODY });
    assert.equal(r.status, 403, JSON.stringify(extra));
  }
});

test("a cross-site POST is refused before its body is read", async () => {
  // The headers announce a large body that never arrives: only an answer sent before reading the body can finish.
  const r = await Promise.race([
    request({
      method: "POST",
      url: MODE,
      headers: { ...JSON_TYPE, "x-monitor-token": token, origin: "http://evil.example", "content-length": "100000" },
      keepOpen: true,
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("no answer within 5 s")), 5000).unref()),
  ]);
  assert.equal(r.status, 403);
});

test("a same-origin POST from the panel's page and a CLI POST (no Origin) are accepted", async () => {
  const same = {
    ...JSON_TYPE,
    "x-monitor-token": token,
    origin: `http://127.0.0.1:${port}`,
    "sec-fetch-site": "same-origin",
  };
  const page = await request({ method: "POST", url: MODE, headers: same, body: BODY });
  assert.equal(page.status, 200, page.text);
  const viaLocalhost = {
    ...JSON_TYPE,
    "x-monitor-token": token,
    host: `localhost:${port}`,
    origin: `http://localhost:${port}`,
    "sec-fetch-site": "same-origin",
  };
  assert.equal((await request({ method: "POST", url: MODE, headers: viaLocalhost, body: BODY })).status, 200);
  const cli = await request({
    method: "POST",
    url: MODE,
    headers: { ...JSON_TYPE, "x-monitor-token": token },
    body: BODY,
  });
  assert.equal(cli.status, 200, cli.text);
  const direct = { ...JSON_TYPE, "x-monitor-token": token, "sec-fetch-site": "none" };
  assert.equal((await request({ method: "POST", url: MODE, headers: direct, body: BODY })).status, 200);
});

test("GET requests from another site are not affected by the rule (they carry no state change)", async () => {
  const r = await request({
    url: "/health",
    headers: { origin: "http://evil.example", "sec-fetch-site": "cross-site" },
  });
  assert.equal(r.status, 200);
});
