// Routes of Projects v2 (upstream 03d684c, 302baab): thread state, settings, instructions, costs, alerts and
// inheritance. Every request value that names a project, thread or file stays inside the projects folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "projects-v2-routes-"));
const PROJECTS = path.join(DIR, "projects");
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.PANEL_PROJECTS_DIR = PROJECTS;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_SCRIBE = "0";
process.env.PANEL_PROJECTS_GIT = "0";

const { createRouter, send } = await import("../../src/server/http.mjs");
const routes = await import("../../src/server/routes/projects.mjs");
const C = await import("../../src/projects/changes.mjs");

/**
 * The fields of the replies these tests read.
 * @typedef {object} Reply
 * @property {boolean} [ok]
 * @property {string} [reason]
 * @property {string} [marca]
 * @property {string} [text]
 * @property {{ instrucciones: number }} [limits]
 * @property {{ slug: string, hilos: { overview: { estado: string } }[], overview: { conteo: Record<string, number> },
 *   avisos: string, archivado: string | null, perfil: string | null, instrucciones: Record<string, unknown> }[]} [projects]
 */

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
  server.closeAllConnections();
  server.close();
  fs.rmSync(DIR, { recursive: true, force: true });
});

/**
 * @param {string} url
 * @param {unknown} body
 */
const post = async (url, body) => {
  const r = await fetch(base + url, { method: "POST", body: JSON.stringify(body) });
  return { status: r.status, json: /** @type {Reply} */ (await r.json()) };
};
/** @param {string} url */
const get = async (url) => {
  const r = await fetch(base + url);
  return { status: r.status, json: /** @type {Reply} */ (await r.json()) };
};

test("POST /api/flujos/hilo/estado, /ajustes and /instrucciones refuse a traversal project, thread or file", async () => {
  const outside = path.join(DIR, "ficha.md"); // one level above the projects folder
  fs.writeFileSync(outside, "# Ficha · fuera\n");
  for (const bad of ["..", "../x", "..\\x", ".hidden", "a/b"]) {
    assert.equal((await post("/api/flujos/hilo/estado", { project: bad, hilo: "uno", resuelto: true })).json.ok, false);
    assert.equal((await post("/api/flujos/ajustes", { project: bad, avisos: "turnos" })).json.ok, false);
    assert.equal(
      (await post("/api/flujos/instrucciones", { project: bad, markdown: "x", mtime: null })).json.ok,
      false,
    );
    assert.equal(
      (await post("/api/flujos/hilo/estado", { project: "demo", hilo: bad, resuelto: true })).json.ok,
      false,
    );
  }
  for (const f of ["proyecto.json", "instrucciones.md"]) assert.equal(fs.existsSync(path.join(DIR, f)), false, f);
  assert.equal(fs.existsSync(path.join(PROJECTS, "demo", "proyecto.json")), false, "nothing was written for demo");
  // Non-string values are refused as well, not thrown on.
  assert.equal((await post("/api/flujos/hilo/estado", { project: ["demo"], hilo: "uno" })).json.ok, false);
  assert.equal((await post("/api/flujos/instrucciones", { project: "demo", markdown: 5 })).json.ok, false);
  assert.equal((await post("/api/flujos/ajustes", { project: "demo", perfil: "../x" })).json.reason, "perfil");
});

test("the instructions round trip through the routes and GET /api/flujos/texto reads them with @instrucciones", async () => {
  const saved = await post("/api/flujos/instrucciones", { project: "demo", markdown: "- regla\n", mtime: null });
  assert.equal(saved.json.ok, true);
  const text = await get("/api/flujos/texto?project=demo&file=@instrucciones");
  assert.deepEqual(text.json, { ok: true, text: "- regla\n" });
  assert.equal((await get("/api/flujos/texto?project=demo&file=@otra")).status, 400);
  assert.equal((await get("/api/flujos/texto?project=../x&file=@instrucciones")).status, 400);
  assert.equal((await get("/api/flujos/texto?project=demo&file=../ficha.md")).status, 400);
  const stale = await post("/api/flujos/instrucciones", { project: "demo", markdown: "otra", mtime: null });
  assert.equal(stale.json.reason, "cambio_en_disco");
});

test("GET /api/flujos adds the thread states, the settings and the instructions without their text", async () => {
  const r = await get("/api/flujos");
  assert.equal(r.status, 200);
  const p = r.json.projects?.find((x) => x.slug === "demo");
  assert.ok(p);
  assert.equal(p.hilos[0].overview.estado, "quieto");
  assert.equal(p.overview.conteo.quieto, 1);
  assert.deepEqual([p.avisos, p.archivado, p.perfil], ["normal", null, null]);
  assert.equal(p.instrucciones.exists, true);
  assert.equal("markdown" in p.instrucciones, false);
  assert.equal(r.json.limits?.instrucciones, 16000);
});

test("resolving a thread through the route marks it and the listing shows it resolved", async () => {
  assert.equal((await post("/api/flujos/hilo/estado", { project: "demo", hilo: "uno", resuelto: true })).json.ok, true);
  const r = await get("/api/flujos");
  const p = r.json.projects?.find((x) => x.slug === "demo");
  assert.equal(p?.hilos[0].overview.estado, "resuelto");
});

test("GET /api/flujos/costos refuses a bad month with a fixed reason", async () => {
  const r = await get("/api/flujos/costos?mes=noviembre");
  assert.equal(r.status, 400);
  assert.deepEqual(r.json, { ok: false, reason: "mes inválido" });
});

test("groupCostsByProject groups the month's sessions by project and thread", () => {
  const analysis = /** @type {never} */ ({
    total_usd: 10,
    por_sesion: {
      s1: { usd: 1.01, mensajes: 2, recache_usd: 0.5 },
      s2: { usd: 2, mensajes: 4, recache_usd: 0 },
      s3: { usd: 3, mensajes: 1, recache_usd: 0 },
      s4: { usd: 4, mensajes: 1, recache_usd: 0 },
    },
  });
  const owners = new Map([
    ["s1", { slug: "p", hilo: "h1" }],
    ["s2", { slug: "p", hilo: "h1" }],
    ["s3", { slug: "p", hilo: null }],
  ]);
  const g = routes.groupCostsByProject("2026-12", analysis, owners);
  assert.equal(g.fuera_de_proyectos_usd, 4);
  assert.equal(g.total_usd, 10);
  const p = g.proyectos.p;
  assert.deepEqual([p.usd, p.mensajes, p.sesiones, p.sin_hilo_usd, p.recache_usd], [6.01, 7, 3, 3, 0.5]);
  assert.deepEqual(p.por_hilo.h1, { usd: 3.01, mensajes: 6, sesiones: 2, usd_por_mensaje: 0.5 });
  assert.equal(p.usd_por_mensaje, 0.86);
});

test("alertsBySession: archived projects are silent, normal projects send nothing", () => {
  const chat = (/** @type {string} */ id) => ({ session_id: id });
  const projects = /** @type {never} */ ([
    { slug: "a", archivado: null, avisos: "turnos", chats: [chat("s1")] },
    { slug: "b", archivado: "2026-12-01", avisos: "turnos", chats: [chat("s2")] },
    { slug: "c", archivado: null, avisos: "normal", chats: [chat("s3")] },
    { slug: "d", archivado: null, avisos: "solo_input", chats: [chat("s4")] },
  ]);
  assert.deepEqual(routes.alertsBySession(projects), { s1: "turnos", s2: "silencio", s4: "solo_input" });
});

test("POST /api/herencia validates the parent, project and thread; GET returns the registry", async () => {
  const parent = "aaaaaaaa-1111-4000-8000-000000000001";
  assert.equal((await post("/api/herencia", { parent: "x" })).json.ok, false);
  assert.equal((await post("/api/herencia", { parent, project: "../x" })).json.ok, false);
  assert.equal((await post("/api/herencia", { parent, project: "demo", hilo: "../x" })).json.ok, false);
  const ok = await post("/api/herencia", { parent, project: "demo", hilo: "uno" });
  assert.deepEqual([ok.json.ok, ok.json.marca], [true, "Continúa la sesión aaaaaaaa"]);
  assert.deepEqual((await get("/api/herencia")).json, {});
});
