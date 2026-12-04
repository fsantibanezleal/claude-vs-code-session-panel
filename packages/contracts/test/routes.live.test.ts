/**
 * The route table against the real server: the panel server runs on the isolated fixture (a generated Claude home and
 * data folder, the same isolation as the smoke gate), every route of the table is called, and each answer is validated
 * with the schema of its entry (status 200: `response`; any other status: the `failures` entry for that status, so an
 * undocumented status fails). A schema must declare every field the server sends and every field it declares must
 * parse. Routes that need a live VS Code, a real `claude` or the network are called on their refusal path (keyboard off,
 * panel sessions off, Jefe off); their success shapes are validated from recorded samples in schemas.test.ts.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { fillPath, ROUTES, type RouteSpec, routes } from "../src/index.ts";
import { type FixtureReply, type FixtureServer, startFixtureServer } from "./fixture-server.ts";
import { assertShape } from "./harness.ts";

interface Call {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  rawBody?: Buffer;
  headers?: Record<string, string>;
  /** The status the server must answer; 200 unless a failure is documented. */
  status?: number;
  server?: FixtureServer;
}

const covered = new Set<string>();
const NOTES = new Map<string, string>();
let main: FixtureServer;
let extra: FixtureServer;

/** Calls a route, checks status, content type and schema, and records the route as covered. */
async function call(route: RouteSpec, c: Call = {}): Promise<FixtureReply> {
  const server = c.server ?? main;
  const url =
    fillPath(route.path, { id: server.sid, dir: "js", file: "app.js", path: "C:/none/missing.html", ...c.params }) +
    (c.query ? `?${new URLSearchParams(c.query)}` : "");
  const reply = await server.request(url, {
    method: route.method,
    ...(c.body !== undefined ? { body: c.body } : {}),
    ...(c.rawBody ? { rawBody: c.rawBody } : {}),
    ...(c.headers ? { headers: c.headers } : {}),
  });
  const want = c.status ?? 200;
  assert.equal(
    reply.status,
    want,
    `${route.id}: status ${reply.status}, wanted ${want}; body ${reply.text.slice(0, 300)}`,
  );
  const label = `${route.id} ${want}`;
  const schema = want === 200 ? route.response : route.failures?.[want];
  assert.ok(schema, `${route.id}: status ${want} is not documented in the table`);
  const isJson = route.kind === "json" || (route.kind === "sse" && want !== 200);
  if (want !== 200 && !reply.type.includes("json")) assertShape(schema, reply.text, label);
  else if (isJson) assertShape(schema, reply.json, label);
  else assertShape(schema, reply.text, label);
  if (want === 200) {
    const prefix = { html: "text/html", text: "text/plain", markdown: "text/markdown" }[route.kind as string];
    if (prefix) assert.ok(reply.type.startsWith(prefix), `${route.id}: content type ${reply.type}`);
  }
  covered.add(route.id);
  return reply;
}

// biome-ignore lint/suspicious/noExplicitAny: the tests read nested fields of the served JSON by path
type Json = any;
const j = (r: FixtureReply): Json => r.json;

before(async () => {
  [main, extra] = await Promise.all([
    startFixtureServer(),
    startFixtureServer({
      PANEL_JEFE: "1",
      PANEL_JARVIS: "1",
      PANEL_VOICE: "1",
      PANEL_VOICE_APPROVALS: "1",
    }),
  ]);
});
after(async () => {
  await Promise.all([main?.stop(), extra?.stop()]);
});

describe("page and skeleton", () => {
  it("serves the panel page, the phone page and the index alias with the write token", async () => {
    for (const r of [routes.pageRoot, routes.pageMobile, routes.pageIndex]) {
      const reply = await call(r);
      assert.match(reply.text, /<meta name="monitor-token" content="[0-9a-f]{48}">/);
    }
  });
  it("answers /health, the public config and the diagnostics", async () => {
    await call(routes.health);
    const cfg = await call(routes.config);
    assert.equal(j(cfg).sesiones_cli, true);
    const diag = await call(routes.diagnostics);
    assert.equal(path.resolve(j(diag).claude_home), path.resolve(main.claudeHome));
  });
  it("serves static front-end files and refuses a missing or foreign path with a documented 404", async () => {
    await call(routes.static);
    await call(routes.static, { params: { dir: "css", file: "app.css" } });
    await call(routes.static, { params: { dir: "js", file: "no-such-file.js" }, status: 404 });
    await call(routes.view, { status: 404 });
  });
  it("answers the VS Code state and the rescue actions (keyboard off refuses them)", async () => {
    await call(routes.vscodeState);
    const show = await call(routes.vscodeShow, { body: {} });
    assert.equal(j(show).reason, "keyboard_disabled");
    await call(routes.vscodeRestart, { body: {}, status: 400 });
    const restart = await call(routes.vscodeRestart, { body: { confirmar: true } });
    assert.equal(j(restart).reason, "keyboard_disabled");
  });
});

describe("sessions, activity, search and git", () => {
  it("lists the sessions and the single row, with the engine and cache marks", async () => {
    const list = await call(routes.sessionsList, { query: { hours: "1" } });
    assert.equal(j(list).sessions.length, 1);
    assert.equal(j(list).sessions[0].motor, "vscode");
    await call(routes.sessionsList, { query: { hours: "2", archivadas: "1", pausa_h: "1", conflicto_h: "2" } });
    await call(routes.sessionRow);
    await call(routes.sessionRow, { params: { id: "00000000-0000-4000-8000-000000000000" }, status: 404 });
  });
  it("answers detail, pending, clashes, activity, costs, search, git, today and the pending list", async () => {
    await call(routes.sessionDetail, { query: { turnos: "3" } });
    await call(routes.sessionDetail, { params: { id: "00000000-0000-4000-8000-000000000000" } });
    await call(routes.sessionPending);
    await call(routes.clashes);
    await call(routes.clashes, { query: { ruta: "repo/file.js", horas: "5", excluir: "aaaaaaaa" } });
    await call(routes.activity);
    await call(routes.activity, { query: { dia: new Date().toISOString().slice(0, 10) } });
    const month = new Date().toISOString().slice(0, 7);
    await call(routes.costs, { query: { mes: month, forzar: "1" } });
    await call(routes.costs, { query: { mes: "noviembre" }, status: 400 });
    await call(routes.search, { query: { q: "contract", dias: "3" } });
    await call(routes.git);
    await call(routes.pending);
    const today = await call(routes.today);
    assert.ok(today.text.length > 0);
  });
  it("writes the metadata of a session and answers the stored row", async () => {
    const r = await call(routes.sessionMeta, {
      body: { pinned: true, note: "contract", note_kind: "info", custom_title: "Titled", seen: true },
    });
    assert.equal(j(r).note, "contract");
    await call(routes.sessionMeta, { body: { pinned: false } });
  });
  it("refuses the VS Code actions with the keyboard off, and answers an attachment", async () => {
    for (const [r, body] of [
      [routes.sessionSend, { text: "hola" }],
      [routes.sessionClose, {}],
      [routes.sessionAnswer, { decision: "yes", expect: "toolu_x" }],
      [routes.sessionOpen, {}],
    ] as const) {
      const reply = await call(r, { body });
      assert.equal(j(reply).reason, "keyboard_disabled", r.id);
    }
    assert.equal(j(await call(routes.sessionLocate)).reason, "keyboard_disabled");
    assert.equal(j(await call(routes.automationSnapshot)).reason, "keyboard_disabled");
    const att = await call(routes.sessionAttach, {
      query: { name: "note.txt" },
      rawBody: Buffer.from("hello attachment"),
    });
    assert.equal(j(att).ok, true);
    await call(routes.sessionAttach, { query: { name: "empty.txt" }, rawBody: Buffer.alloc(0) });
  });
  it("answers the reveal routes on their refusal paths (nothing is opened)", async () => {
    await call(routes.sessionReveal, { body: { nombre: "no-such-file.md" } });
    await call(routes.reveal, { body: { path: path.join(main.tmp, "missing", "nothing.txt") } });
    await call(routes.openChat, { body: { url: "https://example.invalid/" } });
  });
  it("answers the panel-session routes on a VS Code session (none of them is the panel's)", async () => {
    await call(routes.sessionNew, { body: { cwd: path.join(main.tmp, "missing"), prompt: "x" }, status: 400 });
    await call(routes.sessionTask, { body: { accion: "detener" } });
    await call(routes.sessionPermission, { body: { decision: "allow" }, status: 409 });
    await call(routes.sessionInterrupt, { body: {} });
    await call(routes.sessionMotor, { body: { model: "sonnet" }, status: 409 });
    await call(routes.sessionToVscode, { body: {} });
    await call(routes.sessionToPanel, { body: {}, status: 200 });
    await call(routes.sessionLive, { status: 404 });
  });
  it("answers auto-accept and the permissions routes, including a recorded hook request", async () => {
    await call(routes.autoAcceptState, { query: { limit: "5" } });
    const set = await call(routes.autoAcceptSet, { body: { all: true } });
    assert.equal(j(set).all, true);
    await call(routes.autoAcceptSet, { body: { all: false } });
    await call(routes.permissions);
    // The PermissionRequest hook is not an HTTP route: record one request the way the hook does, in the panel database.
    const db = new DatabaseSync(path.join(main.dataDir, "panel.db"));
    const now = new Date();
    db.prepare(
      `INSERT INTO permission_requests (id, session_id, cwd, agent, tool_name, tool_input, summary, risky, risk_reason, created_at, expires_at, status)
       VALUES (?, ?, ?, NULL, 'Bash', ?, 'Run a command', 1, 'borrado recursivo', ?, ?, 'pending')`,
    ).run(
      "perm-1",
      main.sid,
      main.workDir,
      JSON.stringify({ command: "rm -rf build", file_path: "a.txt" }),
      now.toISOString(),
      new Date(now.getTime() + 600_000).toISOString(),
    );
    db.close();
    const listed = await call(routes.permissions);
    assert.equal(j(listed).requests.length, 1);
    assert.equal(j(listed).requests[0].risky, true);
    const mode = await call(routes.permissionsMode, { body: { on: true, hours: 1 } });
    assert.equal(j(mode).on, true);
    await call(routes.permissionsMode, { body: { on: false } });
    const decided = await call(routes.permissionsDecide, { body: { ids: ["perm-1"], decision: "deny" } });
    assert.equal(j(decided).changed, 0, "setting the mode off expired the pending request");
    await call(routes.permissionsDecide, { body: { ids: ["perm-1"], decision: "maybe" }, status: 500 });
  });
});

describe("projects, scribe, history and inheritance", () => {
  it("creates projects and threads and lists them with the live chat", async () => {
    const mk = await call(routes.projectCreate, {
      body: { slug: "contract_a", title: "Contract A", objetivo: "probar", etiquetas: ["soporte"] },
    });
    assert.equal(j(mk).ok, true);
    await call(routes.projectCreate, { body: { slug: "../bad", title: "x" } });
    await call(routes.projectCreate, { body: { slug: "contract_b", title: "Contract B" } });
    const th = await call(routes.threadCreate, { body: { project: "contract_a", name: "uno", objetivo: "x" } });
    assert.equal(j(th).ok, true);
    await call(routes.threadCreate, { body: { project: "contract_a", name: "dos", objetivo: "y" } });
    const assign = await call(routes.assign, {
      body: { session: main.sid, project: "contract_a", hilo: "uno", reciente: true },
    });
    assert.equal(j(assign).ok, true);
    const list = await call(routes.projects);
    const a = j(list).projects.find((p: Json) => p.slug === "contract_a");
    assert.ok(a);
    assert.equal(a.hilos.length, 2);
    assert.ok(a.chats.some((c: Json) => c.session_id === main.sid));
    await call(routes.assign, { body: { session: main.sid, project: "no_such_project" } });
    await call(routes.assignments);
  });
  it("saves and reads texts: thread, card, instructions", async () => {
    const list = j(await call(routes.projects));
    const a = list.projects.find((p: Json) => p.slug === "contract_a");
    const file: string = a.hilos[0].file;
    const text = await call(routes.projectText, { query: { project: "contract_a", file } });
    assert.equal(j(text).ok, true);
    await call(routes.projectText, { query: { project: "contract_a", file: "" } });
    await call(routes.projectText, { query: { project: "contract_a", file: "nothing.md" } });
    await call(routes.projectText, { query: { project: "../escape" }, status: 400 });
    const saved = await call(routes.threadSave, {
      body: { project: "contract_a", file, markdown: `${j(text).text}\n- a line\n`, mtime: a.hilos[0].mtime },
    });
    assert.equal(j(saved).ok, true);
    await call(routes.threadSave, {
      body: { project: "contract_a", file, markdown: "x", mtime: "1999-01-01T00:00:00.000Z" },
    });
    const ins = await call(routes.instructionsSave, {
      body: { project: "contract_a", markdown: "- regla\n", mtime: null },
    });
    assert.equal(j(ins).ok, true);
    await call(routes.instructionsSave, {
      body: { project: "contract_a", markdown: "- otra\n", mtime: "1999-01-01T00:00:00.000Z" },
    });
    await call(routes.instructionsSave, { body: { project: "contract_a", markdown: "x".repeat(17_000), mtime: null } });
    const off = await call(routes.instructionsPropose, { body: { project: "contract_a" } });
    assert.equal(j(off).reason, "escriba_apagado");
    await call(routes.instructionsPropose, { body: { project: "../escape" }, status: 400 });
  });
  it("moves, archives, resolves and configures threads and projects", async () => {
    await call(routes.threadState, { body: { project: "contract_a", hilo: "uno", resuelto: true } });
    await call(routes.threadState, { body: { project: "contract_a", hilo: "uno", resuelto: false } });
    await call(routes.projectSettings, { body: { project: "contract_a", avisos: "solo_input", perfil: "mecanica" } });
    await call(routes.projectSettings, { body: { project: "contract_a", archivado: true } });
    await call(routes.projectSettings, { body: { project: "contract_a", archivado: false } });
    await call(routes.tagsSet, { body: { project: "contract_a", etiquetas: ["entregas", "soporte"] } });
    await call(routes.tagsSet, { body: { project: "contract_a", etiquetas: ["entregas", "soporte"] } });
    const mv = await call(routes.threadMove, {
      body: { project: "contract_a", file: "dos.md", destino: "contract_b" },
    });
    assert.equal(j(mv).ok, true);
    await call(routes.threadMove, { body: { project: "contract_a", file: "dos.md", destino: "contract_b" } });
    const out = await call(routes.threadArchive, { body: { project: "contract_b", file: "dos.md" } });
    assert.equal(j(out).ok, true);
    await call(routes.threadArchive, { body: { project: "contract_b", file: "nothing.md" } });
    await call(routes.reservationRelease, { body: { project: "contract_a", line: 1 } });
  });
  it("links work items with ADO off, and reads the alerts, costs and inheritance", async () => {
    await call(routes.storyLink, { body: { project: "contract_a", id: 4242 } });
    await call(routes.storyLink, { body: { project: "contract_a", id: "abc" } });
    await call(routes.storiesLink, { body: { project: "contract_a", ids: [4243, 4244] } });
    await call(routes.storiesLink, { body: { project: "contract_a", ids: [] } });
    const listed = j(await call(routes.projects));
    const a = listed.projects.find((p: Json) => p.slug === "contract_a");
    assert.ok(a.historias.length >= 1, "the linked stories are listed");
    await call(routes.storyUnlink, { body: { project: "contract_a", id: 4244 } });
    await call(routes.storiesRefresh, { body: { project: "contract_a" } });
    await call(routes.storiesRefresh, { body: { project: "nope" } });
    const month = new Date().toISOString().slice(0, 7);
    await call(routes.projectCosts, { query: { mes: month } });
    await call(routes.projectCosts, { query: { mes: "junio" }, status: 400 });
    const alerts = await call(routes.projectAlerts);
    assert.equal(typeof j(alerts), "object");
    const inh = await call(routes.inherit, { body: { parent: main.sid, project: "contract_a", hilo: "uno" } });
    assert.equal(j(inh).ok, true);
    await call(routes.inherit, { body: { parent: "not-a-uuid" } });
    await call(routes.inheritances);
  });
  it("answers the scribe and finish routes, the history and the restore", async () => {
    await call(routes.sessionScribe);
    await call(routes.sessionScribe, { params: { id: "00000000-0000-4000-8000-000000000000" } });
    await call(routes.sessionScribeSave, { body: { session: main.sid } });
    await call(routes.scribeNow, { body: { project: "contract_a", hilo: "uno" } });
    await call(routes.sessionFinishStatus);
    const fin = await call(routes.sessionFinish, { body: { session: main.sid, cerrar: false } });
    assert.ok(j(fin).ok === true || typeof j(fin).reason === "string");
    await call(routes.sessionFinish, { body: { session: "not-a-uuid" } });
    await call(routes.sessionFinishStatus);
    await call(routes.history);
    await call(routes.history, { query: { project: "contract_a", file: "contract_a/ficha.md", limit: "5" } });
    await call(routes.historyDiff, { query: { hash: "abc" } });
    await call(routes.historyRestore, { body: { hash: "abc", file: "contract_a/ficha.md" } });
    const un = await call(routes.unassign, { body: { session: main.sid } });
    assert.equal(j(un).ok, true);
    await call(routes.unassign, { body: { session: main.sid } });
  });
});

describe("phone access, Jefe and Jarvis", () => {
  it("answers the phone access routes (switching it on is refused for a foreign address)", async () => {
    const st = await call(routes.lanState);
    assert.equal(j(st).enabled, false);
    await call(routes.lanActivate, { body: { on: false } });
    const bad = await call(routes.lanActivate, { body: { on: true, address: "203.0.113.9" } });
    assert.equal(j(bad).reason, "direccion");
    const pair = await call(routes.lanPair, { body: {} });
    assert.equal(j(pair).reason, "apagado");
    await call(routes.lanRevoke, { body: { id: "nobody" } });
  });
  it("refuses the Jefe and Jarvis routes while they are off (the default)", async () => {
    await call(routes.jefe, { body: { texto: "revisa el panel" }, status: 404 });
    await call(routes.jefeLaunch, { body: { opcion: { accion: "suelto", motivo: "x" }, prompt: "x" }, status: 404 });
    await call(routes.jarvisState, { status: 404 });
    await call(routes.jarvisTalk, { body: { texto: "hola" }, status: 404 });
    await call(routes.jarvisReset, { body: {}, status: 404 });
  });
  it("routes a message with the Jefe on (no model: hints only) and answers Jarvis without launching anything", async () => {
    const s = extra;
    await call(routes.projectCreate, { server: s, body: { slug: "jefe_proj", title: "Jefe proj", objetivo: "x" } });
    await call(routes.threadCreate, { server: s, body: { project: "jefe_proj", name: "uno", objetivo: "x" } });
    const decision = await call(routes.jefe, { server: s, body: { texto: "continuar con jefe_proj uno" } });
    assert.equal(j(decision).ok, true);
    assert.equal(j(decision).fuente, "pistas");
    await call(routes.jefe, { server: s, body: { texto: "x" } });
    await call(routes.jefeLaunch, { server: s, body: { opcion: { accion: "suelto", motivo: "x" }, prompt: "" } });
    await call(routes.jefeLaunch, { server: s, body: { opcion: { accion: "nope", motivo: "x" }, prompt: "hola" } });
    const st = await call(routes.jarvisState, { server: s });
    assert.equal(j(st).session_id, null);
    await call(routes.jarvisTalk, { server: s, body: { texto: "x" } });
    const reset = await call(routes.jarvisReset, { server: s, body: {} });
    assert.equal(j(reset).anterior, null);
    const cfg = await extra.request("/api/config");
    assert.equal((cfg.json as Json).jefe, true);
    assert.equal((cfg.json as Json).voz_permisos, true);
    await call(routes.config, { server: s });
    await call(routes.diagnostics, { server: s });
    // A voice answer is fenced to Jarvis: for any other session it is refused.
    const voice = await call(routes.sessionAnswer, { server: s, body: { keys: ["1"], por_voz: true, expect: "x" } });
    assert.equal(j(voice).reason, "voz_solo_jarvis");
  });
});

describe("what the router answers before a handler runs", () => {
  it("403 without the token, 403 from another origin, 400 for malformed JSON, 413 past the limit", async () => {
    const meta = routes.sessionMeta;
    const url = fillPath(meta.path, { id: main.sid });
    const noToken = await main.request(url, {
      method: "POST",
      body: {},
      headers: { "x-monitor-token": "0".repeat(48) },
    });
    assert.equal(noToken.status, 403);
    assertShape(meta.failures?.[403] as never, noToken.json, "403 wrong token");
    const foreign = await main.request(url, { method: "POST", body: {}, headers: { origin: "http://evil.example" } });
    assert.equal(foreign.status, 403);
    assertShape(meta.failures?.[403] as never, foreign.json, "403 foreign origin");
    const malformed = await main.request(url, { method: "POST", rawBody: Buffer.from("{not json") });
    assert.equal(malformed.status, 400);
    assertShape(meta.failures?.[400] as never, malformed.json, "400 malformed");
    const big = await main.request(url, {
      method: "POST",
      rawBody: Buffer.from(JSON.stringify({ note: "x".repeat(9000) })),
    });
    assert.equal(big.status, 413);
    assertShape(meta.failures?.[413] as never, big.json, "413 too large");
  });
});

describe("coverage", () => {
  it("every route of the table was called and validated", () => {
    const missing = ROUTES.filter((r) => !covered.has(r.id)).map((r) => r.id);
    assert.deepEqual(missing, [], `table routes the live test never called: ${missing.join(", ")}`);
    assert.ok(NOTES.size >= 0);
  });
});
