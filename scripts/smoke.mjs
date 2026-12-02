#!/usr/bin/env node
/**
 * End-to-end smoke gate: starts the real server (src/server/main.mjs) on a free port against a GENERATED Claude home
 * and data folder, probes the page, every static asset, the API, one real write and adversarial input, runs the CLI,
 * then stops the server. Nothing of yours is read or written: ~/.claude, your config.json and your data folder are
 * never touched.
 *
 *   npm run smoke                       (= node scripts/smoke.mjs)
 *   node scripts/smoke.mjs --keep       keep the temporary folder for inspection
 *
 * Isolation: CLAUDE_CONFIG_DIR, PANEL_CONFIG (a file that does not exist), PANEL_DATA_DIR and TEMP/TMP all point into
 * one temporary folder under os.tmpdir() (set TEMP/TMP before running to move it). Every inherited PANEL_* variable
 * is dropped. The scribe (claude -p), the keyboard / UI Automation, GitHub and Azure DevOps lookups and the projects
 * git history are switched off, so the run never drives VS Code, calls a model or goes to the network.
 *
 * Exit code: 0 when every probe passes, 1 otherwise (the server's stderr tail is printed on failure).
 */
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { errorField, errorMessage } from "../src/errors.mjs";
import { findBrowser, loadInBrowser } from "./lib/browser-check.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KEEP = process.argv.includes("--keep");
const REQUEST_TIMEOUT_MS = 10_000;
const BOOT_TIMEOUT_MS = 15_000;

// Folders of earlier runs that could not be deleted yet (a browser still closing): swept after an hour.
for (const d of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("panel-smoke-"))) {
  const full = path.join(os.tmpdir(), d);
  try {
    if (Date.now() - fs.statSync(full).mtimeMs > 3600e3) fs.rmSync(full, { recursive: true, force: true });
  } catch {
    /* still locked: next run */
  }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "panel-smoke-"));
const claudeHome = path.join(tmp, "claude");
const dataDir = path.join(tmp, "data");
const workRoot = path.join(tmp, "work");
const workDir = path.join(workRoot, "smoke-repo");
const sid = crypto.randomUUID();

// ---------- fixture: one live VS Code session with a two-turn transcript ----------
function writeFixture() {
  fs.mkdirSync(path.join(claudeHome, "sessions"), { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  const now = Date.now();
  // pid = this process, so the server sees a live session (the live registry in src/sessions checks the pid).
  fs.writeFileSync(
    path.join(claudeHome, "sessions", `${process.pid}.json`),
    JSON.stringify({
      pid: process.pid,
      sessionId: sid,
      cwd: workDir,
      startedAt: now - 120_000,
      kind: "interactive",
      entrypoint: "claude-vscode",
      name: "Smoke session",
      status: "idle",
      statusUpdatedAt: now,
      updatedAt: now,
    }),
  );
  const slug = path.resolve(workDir).replace(/[^A-Za-z0-9]/g, "-");
  const dir = path.join(claudeHome, "projects", slug);
  fs.mkdirSync(dir, { recursive: true });
  const at = (/** @type {number} */ agoMs) => new Date(now - agoMs).toISOString();
  const base = { sessionId: sid, cwd: workDir, isSidechain: false };
  const lines = [
    {
      ...base,
      type: "user",
      uuid: crypto.randomUUID(),
      timestamp: at(90_000),
      message: { role: "user", content: "Smoke check: describe the smoke repository" },
    },
    {
      ...base,
      type: "assistant",
      uuid: crypto.randomUUID(),
      timestamp: at(80_000),
      message: {
        role: "assistant",
        model: "claude-smoke",
        content: [{ type: "text", text: "The smoke repository holds one README file." }],
        usage: { input_tokens: 12, output_tokens: 9, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
  ];
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
}

// ---------- isolated environment ----------
/** @returns {NodeJS.ProcessEnv} */
function isolatedEnv() {
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^PANEL_/i.test(k) || /^(ADO_ORG_URL|CLAUDE_CONFIG_DIR|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/i.test(k)) continue;
    env[k] = v;
  }
  return Object.assign(env, {
    CLAUDE_CONFIG_DIR: claudeHome,
    PANEL_CONFIG: path.join(tmp, "no-config.json"),
    PANEL_DATA_DIR: dataDir,
    PANEL_WORKSPACE_ROOTS: workRoot,
    PANEL_SCRIBE: "0",
    // The CLI the panel runs for panel-owned sessions and asks for its version at start: node, never the real claude.
    PANEL_CLAUDE_EXE: process.execPath,
    PANEL_KEYBOARD: "0",
    PANEL_GITHUB: "0",
    PANEL_PROJECTS_GIT: "0",
    TEMP: tmp,
    TMP: tmp,
  });
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });

/**
 * @typedef {{ method?: string, url?: string, headers?: Record<string, string>, body?: string | null, host?: string | null }} Req
 * The fields of the JSON answers the probes read; every one is optional because a probe also checks error answers.
 * @typedef {{ escriba?: boolean, teclado?: boolean, sesiones_cli?: boolean, jefe?: boolean, jarvis?: boolean, voz?: boolean, voz_permisos?: boolean, roots?: unknown[], cli_sessions?: unknown,
 *   claude_home?: string, data_dir?: string, mes?: string, total_usd?: number, llamadas?: number,
 *   sessions?: { session_id: string, motor?: string | null, cache?: { ctx: number } | null }[], turns?: unknown[], note?: string, available?: boolean, keyboard?: boolean, all?: boolean,
 *   enabled?: boolean, escuchando?: string[],
 *   ok?: boolean, reason?: string, choques?: unknown[], otras?: unknown[], text?: string, marca?: string,
 *   proyectos?: Record<string, unknown>, projects?: { slug: string, avisos?: string, perfil?: string | null,
 *   hilos?: { overview?: { estado?: string } }[], instrucciones?: Record<string, unknown> }[] }} ResponseJson
 * @typedef {{ status: number, ms: number, headers?: import("node:http").IncomingHttpHeaders, type?: string, text?: string,
 *   json?: ResponseJson | null, error?: string }} Res
 * @param {number} port @param {Req} [opts] @returns {Promise<Res>}
 */
function request(port, { method = "GET", url = "/", headers = {}, body = null, host = null } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: url,
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          host: host ?? `127.0.0.1:${port}`,
          ...(body != null ? { "content-type": "application/json" } : {}),
          ...headers,
        },
      },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* not JSON */
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            type: String(res.headers["content-type"] ?? ""),
            text,
            json,
            ms: Date.now() - t0,
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "TIMEOUT" })));
    req.on("error", (/** @type {NodeJS.ErrnoException} */ e) =>
      resolve({ status: 0, error: e.code ?? e.message, ms: Date.now() - t0 }),
    );
    if (body != null) req.write(body);
    req.end();
  });
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Whether a TCP connection to host:port is accepted (a refused, dropped or unreachable one is false).
 * @param {string} host
 * @param {number} port
 * @returns {Promise<boolean>}
 */
const tcpAccepts = (host, port) =>
  new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 1500 });
    s.on("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.on("timeout", () => {
      s.destroy();
      resolve(false);
    });
    s.on("error", () => resolve(false));
  });

/**
 * @param {number} port
 * @param {import("node:child_process").ChildProcess} child
 * @returns {Promise<boolean>}
 */
async function waitForHealth(port, child) {
  const until = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < until) {
    if (child.exitCode !== null) return false;
    const r = await request(port, { url: "/health" });
    if (r.status === 200 && r.text === "ok") return true;
    await sleep(200);
  }
  return false;
}

/** Front-end assets (src/web/js, src/web/css) as served URLs; every relative module import must resolve to one of them. */
function staticFiles() {
  const files = [];
  for (const sub of ["js", "css", "img"]) {
    for (const f of fs
      .readdirSync(path.join(ROOT, "src", "web", sub))
      .filter((x) => /^[a-z0-9_-]+\.(js|css|svg)$/i.test(x)))
      files.push(`${sub}/${f}`);
  }
  const missing = new Set();
  for (const f of files.filter((x) => x.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(ROOT, "src", "web", ...f.split("/")), "utf8");
    for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["']\.\/([^"']+)["']/g))
      if (!files.includes(`js/${m[1]}`)) missing.add(`${f} -> ./${m[1]}`);
  }
  for (const page of ["index.html", "mobile.html"]) {
    const html = fs.readFileSync(path.join(ROOT, "src", "web", page), "utf8");
    for (const m of html.matchAll(/(?:href|src)="\/static\/([^"]+)"/g))
      if (!files.includes(m[1])) missing.add(`${page} -> /static/${m[1]}`);
  }
  return { files, missing: [...missing] };
}

// ---------- probes ----------
/** @type {{ name: string, ok: boolean, status: number | string, ms: number | string, why: string }[]} */
const results = [];
/**
 * Records one probe result: `verdict` is true for a pass, else why it failed (any other value is a failure).
 * @param {string} name
 * @param {{ status?: number | string, ms?: number | string } | null | undefined} r
 * @param {unknown} verdict
 */
function record(name, r, verdict) {
  const ok = verdict === true;
  results.push({
    name,
    ok,
    status: r?.status ?? "-",
    ms: r?.ms ?? "-",
    why: ok ? "" : String(verdict || "unexpected response"),
  });
}
/**
 * @param {Res} r
 * @returns {r is Res & { json: ResponseJson }}
 */
const isJson = (r) => r.status === 200 && r.json !== null && r.json !== undefined;

/** @param {number} port */
async function probe(port) {
  // Page and token.
  const health = await request(port, { url: "/health" });
  record("GET /health returns ok", health, health.status === 200 && health.text === "ok");

  const page = await request(port, { url: "/" });
  const token = page.text?.match(/<meta name="monitor-token" content="([0-9a-f]{48})">/)?.[1] ?? null;
  record(
    "GET / serves the panel with a per-boot token",
    page,
    (page.status === 200 && page.type?.startsWith("text/html") && !!token && !page.text?.includes("{{")) ||
      `token=${!!token}`,
  );
  if (!token) return;
  record(
    "GET / forbids remote images (content-security-policy img-src)",
    page,
    /img-src 'self'/.test(String(page.headers?.["content-security-policy"] ?? "")) ||
      `csp=${page.headers?.["content-security-policy"]}`,
  );
  const auth = { "x-monitor-token": token };

  // Static assets.
  const { files, missing } = staticFiles();
  record(
    `front-end module imports resolve (${files.length} files)`,
    { status: "-", ms: 0 },
    missing.length === 0 || `missing: ${missing.join(", ")}`,
  );
  for (const f of files) {
    const r = await request(port, { url: `/static/${f}` });
    const want = f.endsWith(".css") ? "text/css" : f.endsWith(".svg") ? "image/svg+xml" : "text/javascript";
    record(`GET /static/${f}`, r, (r.status === 200 && r.type?.startsWith(want)) || `type=${r.type}`);
  }

  // Read API against the fixture.
  const cfg = await request(port, { url: "/api/config" });
  record(
    "GET /api/config reports scribe and keyboard off",
    cfg,
    isJson(cfg) && cfg.json.escriba === false && cfg.json.teclado === false,
  );

  const diag = await request(port, { url: "/api/diagnostico" });
  record(
    "GET /api/diagnostico points at the isolated folders",
    diag,
    (isJson(diag) &&
      path.resolve(diag.json.claude_home ?? "") === path.resolve(claudeHome) &&
      path.resolve(diag.json.data_dir ?? "") === path.resolve(dataDir)) ||
      `claude_home=${diag.json?.claude_home} data_dir=${diag.json?.data_dir}`,
  );

  record(
    "GET /api/config tells the page about panel sessions and the workspace roots",
    cfg,
    (isJson(cfg) && cfg.json.sesiones_cli === true && Array.isArray(cfg.json.roots)) ||
      `sesiones_cli=${cfg.json?.sesiones_cli}`,
  );
  record(
    "GET /api/diagnostico reports the panel sessions settings",
    diag,
    (isJson(diag) && typeof diag.json.cli_sessions === "object" && diag.json.cli_sessions !== null) ||
      `cli_sessions=${JSON.stringify(diag.json?.cli_sessions)}`,
  );

  // Phone access is off by default: the state says so and nothing listens beyond the loopback.
  const lan = await request(port, { url: "/api/lan" });
  record(
    "GET /api/lan reports the phone access off and not listening",
    lan,
    (isJson(lan) &&
      lan.json.enabled === false &&
      Array.isArray(lan.json.escuchando) &&
      lan.json.escuchando.length === 0) ||
      `lan=${JSON.stringify(lan.json)}`,
  );
  const external = Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i?.address ?? "");
  const open = [];
  for (const address of external) if (await tcpAccepts(address, port)) open.push(address);
  record(
    `with the phone access off nothing listens beyond 127.0.0.1 (${external.length} other address(es) tried)`,
    { status: "-", ms: 0 },
    open.length === 0 || `accepted on ${open.join(", ")}`,
  );
  const foreign = await request(port, { url: "/api/lan", host: "192.168.1.50:7820" });
  record(
    "the PC server refuses a private-address Host (phone traffic only comes through the paired network server)",
    foreign,
    foreign.status === 421,
  );

  // The Jefe, Jarvis and voice are off by default: the page is told so and their routes refuse.
  record(
    "GET /api/config reports the Jefe, Jarvis and voice switched off",
    cfg,
    (isJson(cfg) &&
      cfg.json.jefe === false &&
      cfg.json.jarvis === false &&
      cfg.json.voz === false &&
      cfg.json.voz_permisos === false) ||
      `config=${JSON.stringify([cfg.json?.jefe, cfg.json?.jarvis, cfg.json?.voz, cfg.json?.voz_permisos])}`,
  );
  const jefeOff = await request(port, {
    method: "POST",
    url: "/api/jefe",
    headers: auth,
    body: JSON.stringify({ texto: "revisa el panel" }),
  });
  record(
    "POST /api/jefe with the Jefe off answers 404 jefe_desactivado (nothing is routed or launched)",
    jefeOff,
    (jefeOff.status === 404 && jefeOff.json?.reason === "jefe_desactivado") || `${jefeOff.status} ${jefeOff.text}`,
  );
  const jarvisOff = await request(port, { url: "/api/jarvis" });
  record(
    "GET /api/jarvis with Jarvis off answers 404 jarvis_desactivado",
    jarvisOff,
    (jarvisOff.status === 404 && jarvisOff.json?.reason === "jarvis_desactivado") ||
      `${jarvisOff.status} ${jarvisOff.text}`,
  );
  const voiceOff = await request(port, {
    method: "POST",
    url: `/api/sesiones/${sid}/responder`,
    headers: auth,
    body: JSON.stringify({ keys: ["1"], por_voz: true, expect: "x" }),
  });
  record(
    "an answer by voice with voice.approvals off is refused (voz_permisos_apagado)",
    voiceOff,
    voiceOff.json?.reason === "voz_permisos_apagado" || `${voiceOff.status} ${voiceOff.text}`,
  );

  const ses = await request(port, { url: "/api/sesiones?hours=1" });
  const row = ses.json?.sessions?.find((s) => s.session_id === sid);
  record(
    "GET /api/sesiones lists the fixture session",
    ses,
    (isJson(ses) && !!row) || `sessions=${ses.json?.sessions?.length}`,
  );

  record(
    "GET /api/sesiones marks the VS Code session with its engine and its cache",
    ses,
    (row?.motor === "vscode" && row.cache?.ctx === 12) || `motor=${row?.motor} cache=${JSON.stringify(row?.cache)}`,
  );

  const det = await request(port, { url: `/api/sesiones/${sid}/detalle` });
  record(
    "GET /api/sesiones/<id>/detalle returns its turns",
    det,
    (isJson(det) && Array.isArray(det.json.turns) && det.json.turns.length > 0) || `turns=${det.json?.turns?.length}`,
  );

  for (const url of [
    `/api/sesiones/${sid}/fila`,
    `/api/sesiones/${sid}/pendiente`,
    "/api/flujos",
    "/api/flujos/sesiones",
    "/api/actividad",
    "/api/buscar?q=smoke",
    "/api/git",
    "/api/pendientes",
    "/api/permisos",
    "/api/choques",
    "/api/vscode",
  ]) {
    const r = await request(port, { url });
    record(`GET ${url}`, r, isJson(r));
  }
  const clashes = await request(port, { url: "/api/choques?ruta=repo/file.js&excluir=aaaaaaaa" });
  record(
    "GET /api/choques?ruta= also lists the other sessions that edited it",
    clashes,
    (isJson(clashes) && Array.isArray(clashes.json.choques) && Array.isArray(clashes.json.otras)) ||
      clashes.text?.slice(0, 120),
  );
  const month = new Date().toISOString().slice(0, 7);
  const costs = await request(port, { url: `/api/costos?mes=${month}` });
  record(
    "GET /api/costos answers the month analysis",
    costs,
    (isJson(costs) && costs.json.mes === month && typeof costs.json.total_usd === "number") ||
      costs.text?.slice(0, 120),
  );
  const badMonth = await request(port, { url: "/api/costos?mes=noviembre" });
  record("GET /api/costos with a bad month is a 400", badMonth, badMonth.status === 400);
  const hoy = await request(port, { url: "/api/hoy" });
  record("GET /api/hoy", hoy, hoy.status === 200 && hoy.type?.startsWith("text/markdown"));

  // One real write into the isolated database.
  const meta = await request(port, {
    method: "POST",
    url: `/api/sesiones/${sid}/meta`,
    headers: auth,
    body: JSON.stringify({ note: "smoke" }),
  });
  record(
    "POST /api/sesiones/<id>/meta with the token writes",
    meta,
    (isJson(meta) && meta.json.note === "smoke") || meta.text?.slice(0, 120),
  );

  // VS Code automation and auto-accept with the keyboard off: switches answer, nothing reaches the UI worker.
  const aa = await request(port, { url: "/api/autoaccept" });
  record(
    "GET /api/autoaccept: keyboard off (VS Code tabs not covered), the switch still acts on panel sessions",
    aa,
    isJson(aa) && aa.json.keyboard === false && aa.json.available === true && aa.json.all === false,
  );
  const aaSet = await request(port, {
    method: "POST",
    url: "/api/autoaccept",
    headers: auth,
    body: JSON.stringify({ all: true }),
  });
  const aaGet = await request(port, { url: "/api/autoaccept" });
  record(
    "POST /api/autoaccept stores the global switch",
    aaGet,
    (isJson(aaSet) && isJson(aaGet) && aaGet.json.all === true) || aaSet.text?.slice(0, 120),
  );
  /** @type {Array<[string, Req]>} */
  const automationCases = [
    [
      "open goes through the automation (off here)",
      { method: "POST", url: `/api/sesiones/${sid}/abrir`, headers: auth, body: "{}" },
    ],
    ["locate goes through the automation (off here)", { url: `/api/sesiones/${sid}/ubicacion` }],
    ["the window snapshot goes through the automation (off here)", { url: "/api/automation/snapshot" }],
    [
      "an approval with a reviewed request id is refused while off",
      {
        method: "POST",
        url: `/api/sesiones/${sid}/responder`,
        headers: auth,
        body: JSON.stringify({ decision: "yes", expect: "toolu_x" }),
      },
    ],
  ];
  // The VS Code rescue acts on windows like every UI action: refused while the keyboard is off, and a restart needs
  // the explicit confirmation before anything else.
  automationCases.push(
    [
      "show VS Code goes through the UI queue (off here)",
      { method: "POST", url: "/api/vscode/mostrar", headers: auth, body: "{}" },
    ],
    [
      "restart VS Code goes through the UI queue (off here)",
      { method: "POST", url: "/api/vscode/reiniciar", headers: auth, body: JSON.stringify({ confirmar: true }) },
    ],
  );
  const noConfirm = await request(port, { method: "POST", url: "/api/vscode/reiniciar", headers: auth, body: "{}" });
  record(
    "restart VS Code without the confirmation is a 400",
    noConfirm,
    (noConfirm.status === 400 && noConfirm.json?.reason === "confirmar") || noConfirm.text?.slice(0, 120),
  );
  // Panel-owned sessions: nothing is started here (the CLI is node, never claude); the refusals prove the routes are wired
  // and that a VS Code session is not taken for the panel's.
  const badNew = await request(port, {
    method: "POST",
    url: "/api/sesiones/nueva",
    headers: auth,
    body: JSON.stringify({ cwd: path.join(tmp, "missing"), prompt: "smoke" }),
  });
  record(
    "POST /api/sesiones/nueva with a missing folder is a 400 and starts nothing",
    badNew,
    (badNew.status === 400 && badNew.json?.reason === "cwd") || badNew.text?.slice(0, 120),
  );
  const notPanel = await request(port, {
    method: "POST",
    url: `/api/sesiones/${sid}/permiso`,
    headers: auth,
    body: JSON.stringify({ decision: "allow" }),
  });
  record(
    "POST /api/sesiones/<id>/permiso on a VS Code session is refused (409)",
    notPanel,
    (notPanel.status === 409 && notPanel.json?.reason === "dormida") || notPanel.text?.slice(0, 120),
  );
  const notLive = await request(port, { url: `/api/sesiones/${sid}/vivo` });
  record(
    "GET /api/sesiones/<id>/vivo is only for panel sessions (404)",
    notLive,
    (notLive.status === 404 && notLive.json?.reason === "no_es_del_panel") || notLive.text?.slice(0, 120),
  );
  for (const [name, req] of automationCases) {
    const r = await request(port, req);
    record(
      name,
      r,
      (isJson(r) && r.json.ok === false && r.json.reason === "keyboard_disabled") || r.text?.slice(0, 120),
    );
  }

  // Projects v2 (upstream 03d684c, 302baab): a project with a thread, its instructions, settings, thread state, costs,
  // alerts and the inheritance registration, over the real routes (the project history is off in this run).
  /**
   * @param {string} url
   * @param {unknown} body
   */
  const postJson = (url, body) => request(port, { method: "POST", url, headers: auth, body: JSON.stringify(body) });
  const mkProject = await postJson("/api/flujos/proyecto", { slug: "smoke_v2", title: "Smoke v2", objetivo: "probar" });
  const mkThread = await postJson("/api/flujos/hilo", { project: "smoke_v2", name: "uno", objetivo: "x" });
  record(
    "Projects v2: a project and a thread are created for the probes",
    mkThread,
    (isJson(mkProject) && mkProject.json.ok === true && isJson(mkThread) && mkThread.json.ok === true) ||
      `${mkProject.text?.slice(0, 80)} ${mkThread.text?.slice(0, 80)}`,
  );
  const saveIns = await postJson("/api/flujos/instrucciones", {
    project: "smoke_v2",
    markdown: "- regla\n",
    mtime: null,
  });
  const readIns = await request(port, { url: "/api/flujos/texto?project=smoke_v2&file=%40instrucciones" });
  record(
    "POST /api/flujos/instrucciones saves instrucciones.md and GET /api/flujos/texto reads it (@instrucciones)",
    readIns,
    (isJson(saveIns) && saveIns.json.ok === true && isJson(readIns) && readIns.json.text === "- regla\n") ||
      `${saveIns.text?.slice(0, 80)} ${readIns.text?.slice(0, 80)}`,
  );
  // The scribe is off in the smoke run: the proposal route answers that, and a traversal name is a 400 before anything.
  const proposeOff = await postJson("/api/flujos/instrucciones/proponer", { project: "smoke_v2" });
  const proposeBad = await postJson("/api/flujos/instrucciones/proponer", { project: "../escape" });
  record(
    "POST /api/flujos/instrucciones/proponer answers escriba_apagado with the scribe off and refuses a traversal project",
    proposeOff,
    (isJson(proposeOff) &&
      proposeOff.json.reason === "escriba_apagado" &&
      proposeBad.status === 400 &&
      proposeBad.json?.ok === false) ||
      `${proposeOff.text?.slice(0, 80)} ${proposeBad.status}`,
  );
  const settings = await postJson("/api/flujos/ajustes", {
    project: "smoke_v2",
    avisos: "solo_input",
    perfil: "mecanica",
  });
  const resolved = await postJson("/api/flujos/hilo/estado", { project: "smoke_v2", hilo: "uno", resuelto: true });
  const listing = await request(port, { url: "/api/flujos" });
  const v2 = listing.json?.projects?.find((/** @type {{ slug: string }} */ x) => x.slug === "smoke_v2");
  record(
    "GET /api/flujos adds thread states, settings and instructions (without their text); a resolved thread shows as such",
    listing,
    (isJson(settings) &&
      settings.json.ok === true &&
      isJson(resolved) &&
      resolved.json.ok === true &&
      v2?.hilos?.[0]?.overview?.estado === "resuelto" &&
      v2?.avisos === "solo_input" &&
      v2?.perfil === "mecanica" &&
      v2?.instrucciones?.exists === true &&
      !("markdown" in v2.instrucciones)) ||
      JSON.stringify(v2)?.slice(0, 200),
  );
  await postJson("/api/flujos/hilo/estado", { project: "smoke_v2", hilo: "uno", resuelto: false });
  const monthNow = new Date().toISOString().slice(0, 7);
  const projectCosts = await request(port, { url: `/api/flujos/costos?mes=${monthNow}` });
  record(
    "GET /api/flujos/costos answers the month per project",
    projectCosts,
    (isJson(projectCosts) && projectCosts.json.ok === true && typeof projectCosts.json.proyectos === "object") ||
      projectCosts.text?.slice(0, 120),
  );
  const badProjectMonth = await request(port, { url: "/api/flujos/costos?mes=junio" });
  record(
    "GET /api/flujos/costos with a bad month is a 400 with a fixed reason",
    badProjectMonth,
    (badProjectMonth.status === 400 && badProjectMonth.json?.reason === "mes inválido") ||
      badProjectMonth.text?.slice(0, 120),
  );
  const alerts = await request(port, { url: "/api/flujos/avisos" });
  record(
    "GET /api/flujos/avisos lists the sessions of projects with their own alerts",
    alerts,
    isJson(alerts) && !Array.isArray(alerts.json),
  );
  const inherit = await postJson("/api/herencia", { parent: sid, project: "smoke_v2", hilo: "uno" });
  const inherited = await request(port, { url: "/api/herencia" });
  record(
    "POST /api/herencia registers a continued session and GET /api/herencia answers",
    inherited,
    (isJson(inherit) &&
      inherit.json.ok === true &&
      inherit.json.marca === `Continúa la sesión ${sid.slice(0, 8)}` &&
      isJson(inherited)) ||
      inherit.text?.slice(0, 120),
  );

  // Adversarial input: always a 4xx (or a refusal), never a 500 or a hang.
  const metaUrl = `/api/sesiones/${sid}/meta`;
  /** @type {Array<[string, Req, (r: Res) => boolean]>} */
  const cases = [
    [
      "foreign Host header is refused (DNS rebinding)",
      { url: "/health", host: "evil.example" },
      (r) => r.status === 421,
    ],
    ["POST without the token is refused", { method: "POST", url: metaUrl, body: "{}" }, (r) => r.status === 403],
    [
      "POST with a wrong token is refused",
      { method: "POST", url: metaUrl, headers: { "x-monitor-token": "0".repeat(48) }, body: "{}" },
      (r) => r.status === 403,
    ],
    [
      "POST with malformed JSON is refused",
      { method: "POST", url: metaUrl, headers: auth, body: "{not json" },
      (r) => r.status === 400,
    ],
    [
      "the auto-accept switch needs the token",
      { method: "POST", url: "/api/autoaccept", body: JSON.stringify({ all: false }) },
      (r) => r.status === 403,
    ],
    [
      "POST over the body limit is refused",
      { method: "POST", url: metaUrl, headers: auth, body: JSON.stringify({ note: "x".repeat(20_000) }) },
      (r) => r.status === 413,
    ],
    ["static path traversal is not served", { url: "/static/..%2Fconfig.mjs" }, (r) => r.status === 404],
    ["/ver refuses a file no session generated", { url: "/ver/C:/Windows/win.ini" }, (r) => r.status === 404],
    [
      "project text refuses a traversal slug",
      { url: "/api/flujos/texto?project=..%2F..&file=x.md" },
      (r) => r.status === 400,
    ],
    ["a non-UUID session id has no route", { url: "/api/sesiones/not-a-session/detalle" }, (r) => r.status === 404],
    ["a wrong method on a known path is 405", { method: "DELETE", url: "/health" }, (r) => r.status === 405],
    ["an unknown path is 404", { url: "/does-not-exist" }, (r) => r.status === 404],
    ["a 5000-character search is handled", { url: `/api/buscar?q=${"a".repeat(5000)}` }, (r) => isJson(r)],
    [
      "open refuses a non-vscode:// URL",
      {
        method: "POST",
        url: "/api/abrir",
        headers: auth,
        body: JSON.stringify({ url: "file:///C:/Windows/System32/calc.exe", send: true }),
      },
      (r) => isJson(r) && r.json.ok === false && r.json.reason === "url_no_permitida",
    ],
    [
      "send is off when the keyboard is disabled",
      { method: "POST", url: `/api/sesiones/${sid}/enviar`, headers: auth, body: JSON.stringify({ text: "hello" }) },
      (r) => isJson(r) && r.json.ok === false && r.json.reason === "keyboard_disabled",
    ],
    [
      "reveal refuses a missing file",
      {
        method: "POST",
        url: "/api/revelar",
        headers: auth,
        body: JSON.stringify({ path: path.join(tmp, "missing.txt") }),
      },
      (r) => isJson(r) && r.json.ok === false,
    ],
    [
      "instructions refuse a traversal project",
      {
        method: "POST",
        url: "/api/flujos/instrucciones",
        headers: auth,
        body: JSON.stringify({ project: "../escape", markdown: "x", mtime: null }),
      },
      (r) => isJson(r) && r.json.ok === false && !fs.existsSync(path.join(dataDir, "instrucciones.md")),
    ],
    [
      "thread state refuses a traversal thread",
      {
        method: "POST",
        url: "/api/flujos/hilo/estado",
        headers: auth,
        body: JSON.stringify({ project: "smoke_v2", hilo: "../escape", resuelto: true }),
      },
      (r) => isJson(r) && r.json.ok === false,
    ],
    [
      "settings refuse a dot-only project",
      {
        method: "POST",
        url: "/api/flujos/ajustes",
        headers: auth,
        body: JSON.stringify({ project: "..", avisos: "turnos" }),
      },
      (r) => isJson(r) && r.json.ok === false && !fs.existsSync(path.join(dataDir, "proyecto.json")),
    ],
    [
      "project text refuses an unknown special file",
      { url: "/api/flujos/texto?project=smoke_v2&file=%40otra" },
      (r) => r.status === 400,
    ],
    [
      "inheritance refuses a traversal project",
      {
        method: "POST",
        url: "/api/herencia",
        headers: auth,
        body: JSON.stringify({ parent: sid, project: "../escape" }),
      },
      (r) => isJson(r) && r.json.ok === false,
    ],
    [
      "project creation refuses a traversal slug",
      {
        method: "POST",
        url: "/api/flujos/proyecto",
        headers: auth,
        body: JSON.stringify({ slug: "../escape", title: "x", objetivo: "x", semillas: [] }),
      },
      (r) => r.status < 500 && r.status !== 0 && r.json?.ok !== true && !fs.existsSync(path.join(dataDir, "escape")),
    ],
  ];
  for (const [name, req, check] of cases) {
    const r = await request(port, req);
    record(
      name,
      r,
      check(r) || (r.error ? `error=${r.error}` : `status=${r.status} ${String(r.text ?? "").slice(0, 80)}`),
    );
  }

  // No probe may have produced a server error or a hang.
  const bad = results.filter((x) => x.status === 500 || (typeof x.ms === "number" && x.ms >= REQUEST_TIMEOUT_MS));
  record(
    "no 500 and no hang across all probes",
    { status: "-", ms: 0 },
    bad.length === 0 || bad.map((b) => b.name).join("; "),
  );
}

/** @param {NodeJS.ProcessEnv} env */
function runCli(env) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "src", "cli", "sessions.mjs"), "--json"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  let found = false;
  try {
    found = JSON.stringify(JSON.parse(r.stdout)).includes(sid);
  } catch {
    /* not JSON */
  }
  record(
    "node src/cli/sessions.mjs --json lists the fixture session",
    { status: r.status ?? "-", ms: "-" },
    (r.status === 0 && found) || `exit=${r.status} ${String(r.stderr ?? "").slice(0, 120)}`,
  );
}

/** @param {NodeJS.ProcessEnv} env */
function runCliHelp(env) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "src", "cli", "sessions.mjs"), "--help"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  record(
    "node src/cli/sessions.mjs --help prints the usage (choques, vscode, terminar) and exits 0",
    { status: r.status ?? "-", ms: "-" },
    (r.status === 0 && /choques <ruta>/.test(r.stdout) && /terminar <id>/.test(r.stdout)) || `exit=${r.status}`,
  );
}

// The page as a browser runs it: every module loads and initializes, every request it makes is answered, and the
// fixture session and the top bar render. Edge or Chrome (or PANEL_BROWSER), headless, with a throwaway profile.
const FACTS = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {
    session: document.body.innerText.includes("Smoke check") || document.body.innerText.includes("Smoke session"),
    topbar: !!document.querySelector("#btn-autoall")?.textContent.trim() && !!document.querySelector("#btn-perm svg"),
    vscodeButton: !!document.querySelector("#btn-vscode svg") && !!document.querySelector("#dlg-vscode #vs-mostrar"),
    title: document.title,
  };
  // Panel-owned sessions (on in this run): the "Nueva CLI" button, its dialog and the task profile suggested from the message.
  const nueva = document.querySelector("#btn-nueva");
  out.nuevaVisible = !!nueva && !nueva.hidden;
  nueva?.click();
  await wait(300);
  const dlg = document.querySelector("#dlg-nueva");
  const form = document.querySelector("#nueva-form");
  out.nuevaDialog = !!dlg?.open && form?.perfil?.options.length === 5;
  if (form) {
    form.prompt.value = "Implementa un endpoint nuevo y agrega tests";
    form.prompt.dispatchEvent(new Event("input", { bubbles: true }));
    out.profile = [form.perfil.value, form.model.value, form.effort.value].join("/");
  }
  dlg?.close();
  // Incognito chat: its button, its dialog with the panel-CLI choice (panel sessions on) and the mark put on the message.
  out.incognitoButton = !!document.querySelector("#btn-incognito svg");
  document.querySelector("#btn-incognito")?.click();
  await wait(300);
  const idlg = document.querySelector("#dlg-incognito");
  const iform = document.querySelector("#incognito-form");
  const icli = idlg?.querySelector("[data-inc=cli]");
  out.incognitoDialog = !!idlg?.open && !!iform?.prompt && !!icli;
  if (iform && icli) {
    iform.prompt.value = "una pregunta privada";
    icli.click();
    await wait(300);
    out.incognitoMark = document.querySelector("#nueva-form")?.prompt.value === "[incognito] una pregunta privada";
  }
  idlg?.close();
  document.querySelector("#dlg-nueva")?.close();
  // The fixture session is a VS Code one: its detail offers "Pasar a CLI" (no claude runs in this fixture).
  document.querySelector(".item[data-id]")?.click();
  await wait(700);
  out.toPanelButton = !!document.querySelector('[data-act="al-panel"]');
  out.vscodeOpen = !!document.querySelector('[data-act="open"]');
  // The month cost tab of the Day dialog (GET /api/costos).
  document.querySelector("#btn-hoy")?.click();
  await wait(800);
  document.querySelector('[data-dtab="mes"]')?.click();
  for (let i = 0; i < 40 && !document.querySelector("#dlg-dia .costwrap.mes, #dlg-dia .dbody .empty"); i++) await wait(250);
  out.monthTab = document.querySelector("#dlg-dia .costwrap.mes .mkpis") ? "costs" : document.querySelector("#dlg-dia .dbody .empty") ? "empty" : "none";
  document.querySelector("#dlg-dia")?.close();
  // Projects v2 under the page's CSP (scripts only from the panel, no inline script): the project of the API probes shows
  // its thread states, settings and instructions; the play button of a next step prefills "Nuevo hilo"; the editor of
  // the instructions opens with the saved text; changing the alerts select writes proyecto.json.
  document.querySelector('[data-layout="proyectos"]')?.click();
  for (let i = 0; i < 40 && !document.querySelector('.pj-item[data-pj="smoke_v2"]'); i++) await wait(250);
  document.querySelector('.pj-item[data-pj="smoke_v2"]')?.click();
  await wait(600);
  out.projectStates = !!document.querySelector(".pj-hiloscard .pj-ov") && /hilos por estado/i.test(document.body.innerText);
  out.projectSettings = !!document.querySelector('.pj-ajustes select[data-ajuste="avisos"]') && !!document.querySelector('.pj-ajustes select[data-ajuste="perfil"]');
  out.projectInstructionsCard = !!document.querySelector("[data-insedit]");
  document.querySelector(".pj-play")?.click();
  await wait(400);
  out.playPrefill = document.querySelector("#pjhilo [data-n]")?.value ?? null;
  document.querySelector("#pjhilo")?.close();
  document.querySelector("[data-insedit]")?.click();
  for (let i = 0; i < 20 && !document.querySelector("#pjins [data-ta]"); i++) await wait(150);
  out.instructionsText = document.querySelector("#pjins [data-ta]")?.value ?? null;
  out.proposeButton = !!document.querySelector("#pjins [data-proponer]");
  document.querySelector("#pjins")?.close();
  const alertsSel = document.querySelector('.pj-ajustes select[data-ajuste="avisos"]');
  if (alertsSel) {
    alertsSel.value = "turnos";
    alertsSel.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(1200);
    const listing = await fetch("/api/flujos", { cache: "no-store" }).then((x) => x.json());
    out.alertsSaved = listing.projects.find((p) => p.slug === "smoke_v2")?.avisos ?? null;
  }
  // Ajustes > Celular: the phone access tab reads /api/lan and shows it off, with no QR and no device.
  document.querySelector("#btn-settings")?.click();
  await wait(300);
  document.querySelector('#settings [data-tab="celular"]')?.click();
  await wait(900);
  const lanPane = document.querySelector("#settings [data-lan]")?.innerText ?? "";
  out.lanTab = lanPane.includes("Acceso desde el celular") && lanPane.includes("Apagado") && lanPane.includes("Ninguno") && !document.querySelector("#settings .lan-qr");
  // Jefe, Jarvis and voice off: no button, no dialog, no bubble, no voice tab or help row, and Alt+J does nothing.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "j", altKey: true, bubbles: true }));
  await wait(200);
  out.jefeOff = document.querySelector("#btn-jefe")?.hidden === true && document.querySelector("#btn-voice")?.hidden === true && !document.querySelector("#dlg-jefe") && !document.querySelector("#voice") && !document.querySelector('#settings [data-tab="voz"]') && [...document.querySelectorAll("[data-voice-only]")].every((e) => e.hidden);
  return out;
})()`;

// The same page with panel-owned sessions switched off: nothing of them shows and every button is the VS Code one.
const FACTS_OFF = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Incognito chat with panel sessions off: the button and the dialog stay, without the panel-CLI choice.
  document.querySelector("#btn-incognito")?.click();
  await wait(300);
  const idlg = document.querySelector("#dlg-incognito");
  const incognitoVs = !!document.querySelector("#btn-incognito svg") && !!idlg?.open && !!idlg.querySelector("[name=prompt]") && !idlg.querySelector("[data-inc=cli]");
  idlg?.close();
  document.querySelector(".item[data-id]")?.click();
  await wait(700);
  const text = document.body.innerText;
  return {
    session: text.includes("Smoke check") || text.includes("Smoke session"),
    incognitoVs,
    nuevaHidden: document.querySelector("#btn-nueva")?.hidden === true,
    noNuevaDialog: !document.querySelector("#dlg-nueva"),
    noPanelPill: !document.querySelector(".panelpill"),
    noToPanel: !document.querySelector('[data-act="al-panel"], [data-act="a-vscode"], [data-act="interrumpir"], [data-motor]'),
    vscodeOpen: !!document.querySelector('[data-act="open"]'),
    noCliText: !/Pasar a CLI|Continuar con CLI|otro proceso/.test(text),
  };
})()`;

/**
 * Loads the page in the headless browser and returns what went wrong on it plus the value of `evaluate`; records a
 * failure and returns null when the browser could not run.
 * @param {number} port
 * @param {string} evaluate
 * @param {string} name probe name, used when the browser did not run
 * @param {string} [urlPath] the page to load
 */
async function loadPage(port, evaluate, name, urlPath = "/") {
  const exe = findBrowser();
  if (!exe) {
    record(name, { status: "-", ms: 0 }, "no Edge or Chrome found (set PANEL_BROWSER to a Chromium-based browser)");
    return null;
  }
  const t0 = Date.now();
  let out;
  try {
    // Its own folder, outside the run folder: a closing browser may hold it for a while (swept by a later run).
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "panel-smoke-browser-"));
    out = await loadInBrowser(`http://127.0.0.1:${port}${urlPath}`, { exe, profileDir, evaluate });
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch {
      /* still held by the closing browser: swept by a later run */
    }
  } catch (e) {
    record(name, { status: 0, ms: Date.now() - t0 }, errorMessage(e));
    return null;
  }
  return { at: { status: "-", ms: Date.now() - t0 }, problems: out.problems, facts: out.facts };
}

// The phone page (/m) as a browser runs it under its CSP: modules load, the fixture session shows in Chats, the tabs
// switch, the new-session form opens and the project and search views answer. Any CSP violation is a console error.
const FACTS_MOBILE = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { title: document.querySelector("#title")?.textContent };
  await wait(1200);
  out.home = !!document.querySelector("#view .hero-ok, #view .card, #view .list");
  out.homeSession = document.body.innerText.includes("Smoke session") || document.body.innerText.includes("Smoke check");
  out.tabs = document.querySelectorAll("#tabs [data-tab]").length;
  document.querySelector('#tabs [data-tab="chats"]')?.click();
  await wait(900);
  out.chatsView = !!document.querySelector("#view .filter[data-chats]") && document.querySelector("#title")?.textContent === "Chats";
  out.chatsSession = document.body.innerText.includes("Smoke session") || document.body.innerText.includes("Smoke check");
  document.querySelector('#view .row[data-go^="s="]')?.click();
  await wait(1200);
  out.chatOpens = document.querySelector("#dock")?.hidden === false && document.body.innerText.includes("Smoke check");
  document.querySelector("#back")?.click();
  await wait(500);
  document.querySelector('#tabs [data-tab="proyectos"]')?.click();
  await wait(1200);
  out.projectsView = document.querySelector("#title")?.textContent === "Proyectos" && !!document.querySelector("#view .empty, #view .list");
  document.querySelector("#fab, #act-search")?.click();
  await wait(500);
  out.searchOrNew = !!document.querySelector("#f-search, #f-new");
  document.querySelector("#act-menu")?.click();
  await wait(500);
  out.menuSheet = document.querySelector("#sheet")?.hidden === false && !!document.querySelector('#sheet [data-vs="mostrar"]');
  // Jefe and Jarvis off: the home has no Jefe form; the phone never carries voice.
  document.querySelector("#sheet-bg")?.click();
  document.querySelector('#tabs [data-tab="inicio"]')?.click();
  await wait(700);
  out.noJefeBox = !document.querySelector("#f-jefe") && !document.querySelector("#btn-voice, #voice");
  return out;
})()`;

/** @param {number} port */
async function mobileProbe(port) {
  const page = await loadPage(port, FACTS_MOBILE, "the phone page runs in a headless browser", "/m");
  if (!page) return;
  const { at, problems: p } = page;
  const f = /** @type {Record<string, unknown> | null} */ (page.facts);
  const list = (/** @type {string[]} */ xs) => xs.slice(0, 4).join(" | ");
  record(
    "phone page (/m): no exception, no console error (CSP violations included), every request answered",
    at,
    p.exceptions.length + p.console.length + p.failed.length + p.http.length === 0 ||
      list([...p.exceptions, ...p.console, ...p.failed, ...p.http]),
  );
  record(
    "phone page (/m): home renders, three tabs, Chats lists the fixture session and opens it with the reply dock",
    at,
    (!!f?.home && f?.tabs === 3 && !!f?.chatsView && !!f?.chatsSession && !!f?.chatOpens) || JSON.stringify(f),
  );
  record(
    "phone page (/m): Proyectos, the new-session or search view and the menu sheet open",
    at,
    (!!f?.projectsView && !!f?.searchOrNew && !!f?.menuSheet) || JSON.stringify(f),
  );
  record(
    "phone page (/m): with the Jefe and Jarvis off the home has no Jefe form, and there is no voice",
    at,
    !!f?.noJefeBox || JSON.stringify(f),
  );
}

/** @param {number} port */
async function frontEndProbe(port) {
  const page = await loadPage(port, FACTS, "front end runs in a headless browser");
  if (!page) return;
  const { at, problems: p } = page;
  const f =
    /** @type {{ session?: boolean, topbar?: boolean, vscodeButton?: boolean, nuevaVisible?: boolean, nuevaDialog?: boolean, profile?: string, incognitoButton?: boolean, incognitoDialog?: boolean, incognitoMark?: boolean, toPanelButton?: boolean, vscodeOpen?: boolean, monthTab?: string, projectStates?: boolean, projectSettings?: boolean, projectInstructionsCard?: boolean, playPrefill?: string | null, instructionsText?: string | null, proposeButton?: boolean, alertsSaved?: string | null, lanTab?: boolean, jefeOff?: boolean } | null} */ (
      page.facts
    );
  const list = (/** @type {string[]} */ xs) => xs.slice(0, 4).join(" | ");
  record("front end: no uncaught exception (every module loads)", at, p.exceptions.length === 0 || list(p.exceptions));
  record("front end: no console error", at, p.console.length === 0 || list(p.console));
  record(
    "front end: every request answered (no failed load, no HTTP error)",
    at,
    p.failed.length + p.http.length === 0 || list([...p.failed, ...p.http]),
  );
  record(
    "front end: renders the fixture session and the top bar",
    at,
    (!!f?.session && !!f?.topbar) || JSON.stringify(f),
  );
  record("front end: the VS Code rescue button and its dialog are present", at, !!f?.vscodeButton || JSON.stringify(f));
  record(
    "front end: the Nueva CLI button opens its dialog and the task profile follows the first message",
    at,
    (!!f?.nuevaVisible && !!f?.nuevaDialog && f?.profile === "implementacion/opusplan/medium") || JSON.stringify(f),
  );
  record(
    "front end: the Incógnito button opens its dialog with the panel-CLI choice and the CLI path marks the message",
    at,
    (!!f?.incognitoButton && !!f?.incognitoDialog && !!f?.incognitoMark) || JSON.stringify(f),
  );
  record(
    "front end: a VS Code session offers Pasar a CLI next to VS Code (no claude runs in this fixture)",
    at,
    (!!f?.toPanelButton && !!f?.vscodeOpen) || JSON.stringify(f),
  );
  record(
    "front end: the Costos del mes tab of the Day dialog answers with the month or its empty message",
    at,
    f?.monthTab === "costs" || f?.monthTab === "empty" || JSON.stringify(f),
  );
  record(
    "front end: Projects shows the thread states, the alerts and profile selects and the instructions card",
    at,
    (!!f?.projectStates && !!f?.projectSettings && !!f?.projectInstructionsCard) || JSON.stringify(f),
  );
  record(
    "front end: the play button of a next step prefills Nuevo hilo and the instructions editor opens with the saved text",
    at,
    (f?.playPrefill === "definir-primer-hilo-trabajo" && f?.instructionsText === "- regla\n") || JSON.stringify(f),
  );
  record(
    "front end: the instructions editor has the Proponer button (the scribe's draft, saved only with Guardar)",
    at,
    !!f?.proposeButton || JSON.stringify(f),
  );
  record(
    "front end: changing the alerts select of a project writes proyecto.json",
    at,
    f?.alertsSaved === "turnos" || JSON.stringify(f),
  );
  record(
    "front end: Ajustes > Celular shows the phone access off, with no pairing code and no device",
    at,
    !!f?.lanTab || JSON.stringify(f),
  );
  record(
    "front end: with the Jefe, Jarvis and voice off there is no Jefe button, no microphone, no dialog and no voice tab",
    at,
    !!f?.jefeOff || JSON.stringify(f),
  );
}

/**
 * The page with `PANEL_CLI_SESSIONS=0` (a second server over the same Claude home and its own data folder; stopped by
 * the PID this run started): nothing of the panel-owned sessions shows, the page is silent and every button is the
 * VS Code one.
 * @param {NodeJS.ProcessEnv} env
 */
async function frontEndOffProbe(env) {
  const name = "front end with panel sessions off";
  const port = await freePort();
  const offData = path.join(tmp, "data-off");
  fs.mkdirSync(offData, { recursive: true });
  const off = spawn(process.execPath, [path.join(ROOT, "src", "server", "main.mjs"), "--port", String(port)], {
    cwd: ROOT,
    env: { ...env, PANEL_CLI_SESSIONS: "0", PANEL_DATA_DIR: offData },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  off.stdout.on("data", () => {});
  off.stderr.on("data", () => {});
  try {
    if (!(await waitForHealth(port, off))) {
      record(name, { status: 0, ms: BOOT_TIMEOUT_MS }, `second server did not answer /health (exit=${off.exitCode})`);
      return;
    }
    const page = await loadPage(port, FACTS_OFF, name);
    if (!page) return;
    const { at, problems: p } = page;
    const f = /** @type {Record<string, boolean> | null} */ (page.facts);
    const list = (/** @type {string[]} */ xs) => xs.slice(0, 4).join(" | ");
    record(
      "front end (panel sessions off): no exception, no console error, no failed request",
      at,
      p.exceptions.length + p.console.length + p.failed.length + p.http.length === 0 ||
        list([...p.exceptions, ...p.console, ...p.failed, ...p.http]),
    );
    record(
      "front end (panel sessions off): the Incógnito dialog opens with only the VS Code choice",
      at,
      !!f?.incognitoVs || JSON.stringify(f),
    );
    record(
      "front end (panel sessions off): no Nueva CLI, no CLI badge or button, the VS Code button stays",
      at,
      (!!f?.session &&
        !!f.nuevaHidden &&
        !!f.noNuevaDialog &&
        !!f.noPanelPill &&
        !!f.noToPanel &&
        !!f.vscodeOpen &&
        !!f.noCliText) ||
        JSON.stringify(f),
    );
  } finally {
    if (off.exitCode === null) {
      off.kill();
      const until = Date.now() + 5000;
      while (off.exitCode === null && off.signalCode === null && Date.now() < until) await sleep(100);
    }
  }
}

// The same page with the Jefe, Jarvis and voice switched ON (and its approvals): the Jefe button opens its dialog with both
// modes, the voice only shows where the browser can (and then says plainly where the audio goes), hands-free is off until
// its own switch, and nothing listens: no microphone is opened and nothing is spoken (the page only reads what is there).
const FACTS_ON = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  out.jefeButton = document.querySelector("#btn-jefe")?.hidden === false;
  document.querySelector("#btn-jefe")?.click();
  await wait(400);
  const d = document.querySelector("#dlg-jefe");
  out.dialog = !!d?.open && [...d.querySelectorAll("[data-modo]")].filter((b) => !b.hidden).length === 2;
  d?.querySelector('[data-modo="jarvis"]')?.click();
  await wait(200);
  const voice = d?.querySelector("#jarvis-voice");
  const handsFree = voice?.querySelector("[name=manos]");
  out.voiceShown = voice?.hidden === false;
  out.voiceButton = document.querySelector("#btn-voice")?.hidden === false;
  out.voiceConsistent = out.voiceShown === out.voiceButton;
  out.handsFreeOff = !out.voiceShown || (handsFree?.checked === false && !document.querySelector("#voice"));
  out.dialogPrivacy = !out.voiceShown || /Google/.test(voice.innerText) && /Microsoft/.test(voice.innerText);
  d?.close();
  document.querySelector("#btn-settings")?.click();
  await wait(300);
  out.voiceTab = !!document.querySelector('#settings [data-tab="voz"]');
  document.querySelector('#settings [data-tab="voz"]')?.click();
  await wait(300);
  const pane = document.querySelector("#settings .spane")?.innerText ?? "";
  out.settingsPrivacy = /Google/.test(pane) && /Microsoft/.test(pane) && /audio/.test(pane);
  out.approvalsOn = !out.voiceShown || (pane.includes("Permisos y preguntas por voz") && pane.includes("Activado"));
  return out;
})()`;

/**
 * The page with `PANEL_JEFE`, `PANEL_JARVIS`, `PANEL_VOICE` and `PANEL_VOICE_APPROVALS` on (a second server over the same
 * Claude home and its own data folder; stopped by the PID this run started).
 * @param {NodeJS.ProcessEnv} env
 */
async function frontEndOnProbe(env) {
  const name = "front end with the Jefe, Jarvis and voice on";
  const port = await freePort();
  const onData = path.join(tmp, "data-on");
  fs.mkdirSync(onData, { recursive: true });
  const on = spawn(process.execPath, [path.join(ROOT, "src", "server", "main.mjs"), "--port", String(port)], {
    cwd: ROOT,
    env: {
      ...env,
      PANEL_JEFE: "1",
      PANEL_JARVIS: "1",
      PANEL_VOICE: "1",
      PANEL_VOICE_APPROVALS: "1",
      PANEL_DATA_DIR: onData,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  on.stdout.on("data", () => {});
  on.stderr.on("data", () => {});
  try {
    if (!(await waitForHealth(port, on))) {
      record(name, { status: 0, ms: BOOT_TIMEOUT_MS }, `second server did not answer /health (exit=${on.exitCode})`);
      return;
    }
    const cfg = await request(port, { url: "/api/config" });
    record(
      "with the Jefe, Jarvis and voice on the page is told so",
      cfg,
      (isJson(cfg) &&
        cfg.json.jefe === true &&
        cfg.json.jarvis === true &&
        cfg.json.voz === true &&
        cfg.json.voz_permisos === true) ||
        JSON.stringify(cfg.json),
    );
    const page = await loadPage(port, FACTS_ON, name);
    if (!page) return;
    const { at, problems: p } = page;
    const f = /** @type {Record<string, boolean> | null} */ (page.facts);
    const list = (/** @type {string[]} */ xs) => xs.slice(0, 4).join(" | ");
    record(
      "front end (Jefe, Jarvis, voice on): no exception, no console error (CSP included), no failed request",
      at,
      p.exceptions.length + p.console.length + p.failed.length + p.http.length === 0 ||
        list([...p.exceptions, ...p.console, ...p.failed, ...p.http]),
    );
    record(
      "front end (Jefe, Jarvis, voice on): the Jefe button opens its dialog with the Derivar and Jarvis modes",
      at,
      (!!f?.jefeButton && !!f.dialog) || JSON.stringify(f),
    );
    record(
      "front end (Jefe, Jarvis, voice on): voice shows only where the browser can, hands-free is off, and the audio's destination is said (Google, Microsoft) in the dialog and in Ajustes",
      at,
      (!!f?.voiceConsistent &&
        !!f.handsFreeOff &&
        !!f.dialogPrivacy &&
        !!f.voiceTab &&
        !!f.settingsPrivacy &&
        !!f.approvalsOn) ||
        JSON.stringify(f),
    );
  } finally {
    if (on.exitCode === null) {
      on.kill();
      const until = Date.now() + 5000;
      while (on.exitCode === null && on.signalCode === null && Date.now() < until) await sleep(100);
    }
  }
}

// ---------- main ----------
/** @type {import("node:child_process").ChildProcessByStdio<null, import("node:stream").Readable, import("node:stream").Readable> | null} */
let child = null;
let stderr = "";
let exitCode = 1;
try {
  writeFixture();
  const env = isolatedEnv();
  const port = await freePort();
  child = spawn(process.execPath, [path.join(ROOT, "src", "server", "main.mjs"), "--port", String(port)], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", (d) => {
    stderr = (stderr + d).slice(-4000);
  });
  console.log(`smoke: server PID ${child.pid} on 127.0.0.1:${port}, isolated folder ${tmp}`);

  if (!(await waitForHealth(port, child))) {
    record(
      `server answers /health within ${BOOT_TIMEOUT_MS / 1000} s`,
      { status: 0, ms: BOOT_TIMEOUT_MS },
      `exit=${child.exitCode}`,
    );
  } else {
    await probe(port);
    runCli(env);
    runCliHelp(env);
    await frontEndProbe(port);
    await mobileProbe(port);
    await frontEndOffProbe(env);
    await frontEndOnProbe(env);
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results)
    console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  (${r.status}, ${r.ms} ms)${r.ok ? "" : `  <- ${r.why}`}`);
  console.log(`smoke: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length && stderr.trim()) console.error(`server stderr (tail):\n${stderr.trim()}`);
  exitCode = failed.length ? 1 : 0;
} catch (e) {
  console.error(`smoke: ${e instanceof Error ? e.stack : String(e)}`);
  exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    child.kill();
    const until = Date.now() + 5000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < until) await sleep(100);
  }
  if (KEEP) console.log(`smoke: kept ${tmp}`);
  else {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (e) {
      console.warn(`smoke: could not delete ${tmp} yet (${errorField(e, "code")}); a later run sweeps it`);
    }
  }
}
process.exit(exitCode);
