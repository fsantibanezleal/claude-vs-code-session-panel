// `responder` de la CLI (la que usa Jarvis) liga una aprobación al pedido que se leyó: --aprobar y --opcion exigen
// --expect <id del pedido>, el id que imprime `pendientes`, y viaja como `expect` a POST /api/sesiones/<id>/responder
// (que contesta «changed» si la sesión ya pasó a otro pedido). Un panel falso en un puerto local reemplaza al real,
// sobre un ~/.claude temporal con una sesión: no se lee ni se responde nada real.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-expect-"));
const SID = "cccccccc-0000-4000-8000-0000000000d1";
const REQ = "toolu_01EXPECT";
const transcript = path.join(TMP, "claude", "projects", "c--repo", `${SID}.jsonl`);
fs.mkdirSync(path.dirname(transcript), { recursive: true });
fs.writeFileSync(transcript, `${JSON.stringify({ type: "user", sessionId: SID, message: { role: "user", content: "hola" }, timestamp: new Date().toISOString() })}\n`);

const posts = [];
const server = http.createServer((req, res) => {
  if (req.method === "POST") {
    let t = "";
    req.on("data", (d) => { t += d; });
    req.on("end", () => {
      posts.push({ url: String(req.url), body: JSON.parse(t || "{}") });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  if (req.url === "/api/pendientes") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ pendientes: [{ id: REQ, session_id: SID, title: "Demo", kind: "command", summary: "echo hola" }] }));
    return;
  }
  res.setHeader("content-type", "text/html");
  res.end('<meta name="monitor-token" content="abc123">');
});
let port = 0;
before(async () => {
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  port = server.address().port;
});
after(async () => {
  await new Promise((ok) => server.close(ok));
  fs.rmSync(TMP, { recursive: true, force: true });
});

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.mjs");
const run = (args, { json = true } = {}) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args, ...(json ? ["--json"] : [])], {
    env: { ...process.env, PANEL_PORT: String(port), PANEL_CONFIG: path.join(TMP, "no-config.json"), PANEL_DATA_DIR: path.join(TMP, "data"),
      PANEL_PROJECTS_DIR: path.join(TMP, "projects"), PANEL_SCRIBE: "0", CLAUDE_CONFIG_DIR: path.join(TMP, "claude"), CLAUDE_CODE_SESSION_ID: "" },
  });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.on("close", (code) => resolve({ code, out }));
});

test("precondición: responder --rechazar llega al panel con la sesión encontrada por su id corto", async () => {
  posts.length = 0;
  const r = await run(["responder", SID.slice(0, 8), "--rechazar"]);
  assert.equal(r.code, 0);
  assert.deepEqual(posts.at(-1), { url: `/api/sesiones/${SID}/responder`, body: { keys: ["2"] } });
});

test("responder --aprobar sin --expect se rechaza y no se manda nada; la razón dice cómo obtener el id", async () => {
  posts.length = 0;
  const r = await run(["responder", SID.slice(0, 8), "--aprobar"]);
  assert.equal(r.code, 2);
  const j = JSON.parse(r.out);
  assert.equal(j.reason, "falta_expect");
  assert.match(String(j.ayuda), /pendientes/);
  assert.match(String(j.ayuda), /--expect/);
  assert.equal(posts.length, 0, "el panel nunca fue consultado");
  const o = await run(["responder", SID.slice(0, 8), "--opcion", "Rojo"]);
  assert.equal(JSON.parse(o.out).reason, "falta_expect", "elegir una opción también es aprobar");
  assert.equal(posts.length, 0);
});

test("responder manda --expect como `expect`, con las teclas o con la opción", async () => {
  posts.length = 0;
  const a = await run(["responder", SID.slice(0, 8), "--aprobar", "--expect", REQ]);
  assert.equal(a.code, 0);
  assert.deepEqual(posts.at(-1), { url: `/api/sesiones/${SID}/responder`, body: { keys: ["1"], expect: REQ } });
  const o = await run(["responder", SID.slice(0, 8), "--opcion", "Rojo", "--expect", REQ]);
  assert.equal(o.code, 0);
  assert.deepEqual(posts.at(-1).body, { options: ["Rojo"], expect: REQ });
  const n = await run(["responder", SID.slice(0, 8), "--rechazar", "--expect", REQ]);
  assert.equal(n.code, 0);
  assert.deepEqual(posts.at(-1).body, { keys: ["2"], expect: REQ });
});

test("pendientes imprime el id de cada pedido (texto y JSON)", async () => {
  const j = JSON.parse((await run(["pendientes"])).out);
  assert.equal(j.pendientes[0].id, REQ);
  const texto = (await run(["pendientes"], { json: false })).out;
  assert.match(texto, new RegExp(`pedido ${REQ}`));
});
