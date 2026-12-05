// `responder` binds an approval to the request that was reviewed (port review F9): --aprobar and --opcion need
// --expect <request id>, which `pendientes` prints; the id travels as `expect` to POST /api/sesiones/<id>/responder, whose
// "changed" answer protects against a prompt that moved on. A fake panel on a local port stands in for the real one,
// over a temporary Claude home with one session; nothing real is read or answered.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-expect-"));
const SID = "cccccccc-0000-4000-8000-0000000000d1";
const REQ = "toolu_01EXPECT";
const transcript = path.join(TMP, "claude", "projects", "c--repo", `${SID}.jsonl`);
fs.mkdirSync(path.dirname(transcript), { recursive: true });
fs.writeFileSync(
  transcript,
  `${JSON.stringify({ type: "user", sessionId: SID, message: { role: "user", content: "hola" }, timestamp: new Date().toISOString() })}\n`,
);

/** @type {{ url: string, body: unknown }[]} */
const posts = [];
const server = http.createServer((req, res) => {
  if (req.method === "POST") {
    let t = "";
    req.on("data", (d) => {
      t += d;
    });
    req.on("end", () => {
      posts.push({ url: String(req.url), body: JSON.parse(t || "{}") });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  if (req.url === "/api/pendientes") {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        pendientes: [{ id: REQ, session_id: SID, title: "Demo", kind: "command", summary: "echo hola" }],
      }),
    );
    return;
  }
  res.setHeader("content-type", "text/html");
  res.end('<meta name="monitor-token" content="abc123">');
});
let port = 0;
before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  port = Number(/** @type {import("node:net").AddressInfo} */ (server.address()).port);
});
after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(TMP, { recursive: true, force: true });
});

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "sessions.mjs");
/** @param {string[]} args @returns {Promise<{ code: number | null, out: string }>} */
const run = (args) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args, "--json"], {
      env: {
        ...process.env,
        PANEL_PORT: String(port),
        PANEL_CONFIG: path.join(TMP, "no-config.json"),
        PANEL_DATA_DIR: path.join(TMP, "data"),
        PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
        PANEL_SCRIBE: "0",
        CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
        CLAUDE_CODE_SESSION_ID: "",
      },
    });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.on("close", (code) => resolve({ code, out }));
  });

test("responder --aprobar without --expect is refused and nothing is posted; the reason says how to get the id", async () => {
  posts.length = 0;
  const r = await run(["responder", SID.slice(0, 8), "--aprobar"]);
  assert.equal(r.code, 2);
  const j = JSON.parse(r.out);
  assert.equal(j.reason, "falta_expect");
  assert.match(String(j.ayuda), /pendientes/);
  assert.match(String(j.ayuda), /--expect/);
  assert.equal(posts.length, 0, "the panel was never asked");
  const o = await run(["responder", SID.slice(0, 8), "--opcion", "Rojo"]);
  assert.equal(JSON.parse(o.out).reason, "falta_expect", "choosing an option is an approval too");
  assert.equal(posts.length, 0);
});

test("responder passes --expect through as `expect`, with the keys or the option", async () => {
  posts.length = 0;
  const a = await run(["responder", SID.slice(0, 8), "--aprobar", "--expect", REQ]);
  assert.equal(a.code, 0);
  assert.deepEqual(posts.at(-1), { url: `/api/sesiones/${SID}/responder`, body: { keys: ["1"], expect: REQ } });
  const o = await run(["responder", SID.slice(0, 8), "--opcion", "Rojo", "--expect", REQ]);
  assert.equal(o.code, 0);
  assert.deepEqual(posts.at(-1)?.body, { options: ["Rojo"], expect: REQ });
  const n = await run(["responder", SID.slice(0, 8), "--rechazar", "--expect", REQ]);
  assert.equal(n.code, 0);
  assert.deepEqual(posts.at(-1)?.body, { keys: ["2"], expect: REQ });
});

test("pendientes prints the request id of each item (text and JSON)", async () => {
  const j = JSON.parse((await run(["pendientes"])).out);
  assert.equal(j.pendientes[0].id, REQ);
  const text = await new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, "pendientes"], {
      env: { ...process.env, PANEL_PORT: String(port), CLAUDE_CONFIG_DIR: path.join(TMP, "claude") },
    });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.on("close", () => resolve(out));
  });
  assert.match(String(text), new RegExp(`pedido ${REQ}`));
});

test("responder refuses a former Jarvis session too (its id is kept in jarvis.json after a new conversation)", async () => {
  fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
  const file = path.join(TMP, "data", "jarvis.json");
  fs.writeFileSync(file, JSON.stringify({ session_id: null, anterior: SID, anteriores: [SID] }));
  posts.length = 0;
  try {
    const r = await run(["responder", SID.slice(0, 8), "--aprobar", "--expect", REQ]);
    assert.equal(r.code, 1);
    assert.equal(JSON.parse(r.out).reason, "self_approval");
    assert.equal(posts.length, 0);
  } finally {
    fs.rmSync(file, { force: true });
  }
});
