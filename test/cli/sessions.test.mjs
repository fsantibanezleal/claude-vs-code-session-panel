// CLI para agentes (claude-sessions), whoEdits (upstream quienEdita) y el diagnostico de VS Code. Corre sobre carpetas
// temporales: nunca lee la configuracion, las sesiones ni los proyectos reales, y nunca toca VS Code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-"));
const WS = path.join(TMP, "ws");
fs.mkdirSync(path.join(WS, "api", ".git"), { recursive: true });
fs.mkdirSync(path.join(WS, "web", ".git"), { recursive: true });
const PROJ = path.join(TMP, "projects");
fs.mkdirSync(path.join(PROJ, "demo", "hilos"), { recursive: true });
fs.writeFileSync(
  path.join(PROJ, "demo", "ficha.md"),
  [
    "# Ficha · Demo",
    "",
    "> Actualizada: 2026-01-01",
    "",
    "## Estado actual",
    "Todo bien.",
    "",
    "## Bloqueos",
    "1. Falta algo.",
    "",
    "## En curso / reservas",
    "- [2026-01-01 10:00] hilo-a · api/src/x.js · prueba",
    "",
    "## Hilos",
    "| Hilo | Estado | Bitácora |",
    "|---|---|---|",
    "| hilo-a | Activo | [hilos/hilo-a.md](hilos/hilo-a.md) |",
    "",
  ].join("\n"),
);
fs.writeFileSync(path.join(PROJ, "demo", "hilos", "hilo-a.md"), "# Hilo: hilo-a\n");

const ENV = {
  ...process.env,
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_PROJECTS_DIR: PROJ,
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_WORKSPACE_ROOTS: WS,
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"), // sin sesiones
  CLAUDE_CODE_SESSION_ID: "",
};
Object.assign(process.env, {
  PANEL_CONFIG: ENV.PANEL_CONFIG,
  PANEL_PROJECTS_DIR: PROJ,
  PANEL_DATA_DIR: ENV.PANEL_DATA_DIR,
  PANEL_WORKSPACE_ROOTS: WS,
  CLAUDE_CONFIG_DIR: ENV.CLAUDE_CONFIG_DIR,
});

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli", "sessions.mjs");
/** @param {...string} args */
const run = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: ENV, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};

const { whoEdits } = await import("../../src/activity/clashes.mjs");
const { diagnose } = await import("../../src/automation/vscode-rescue.mjs");
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// ---------------- whoEdits ----------------
const now = new Date().toISOString();
/**
 * @param {string} id
 * @param {string[]} files
 * @param {Record<string, unknown>} [extra]
 */
const ses = (id, files, extra = {}) =>
  /** @type {import("../../src/projects/model.mjs").SessionRow} */ (
    /** @type {unknown} */ ({
      session_id: id,
      title: `ses ${id.slice(0, 4)}`,
      state: "esperando",
      pid: 1,
      open_url: "",
      git_branch: "main",
      edited_files: files.map((f) => ({ file: path.join(WS, f), at: now })),
      ...extra,
    })
  );
const A = "aaaaaaaa-0000-0000-0000-000000000001",
  B = "bbbbbbbb-0000-0000-0000-000000000002",
  Cc = "cccccccc-0000-0000-0000-000000000003";
const sessions = [ses(A, ["api/src/x.js"]), ses(B, ["api/README.md"]), ses(Cc, ["api/src/x.js"], { state: "cerrada" })];

test("whoEdits: mismo archivo = nivel archivo; otro archivo del repo (viva) = nivel repo; cerradas no cuentan", () => {
  const r = whoEdits(sessions, "api/src/x.js");
  assert.deepEqual(
    r.map((x) => [x.session_id, x.nivel]),
    [
      [A, "archivo"],
      [B, "repo"],
    ],
  );
  assert.deepEqual(r[0].archivos, ["api/src/x.js"]);
});

test("whoEdits: excluye a quien pregunta (id o prefijo), acepta ruta absoluta y carpeta", () => {
  assert.deepEqual(
    whoEdits(sessions, "api/src/x.js", { excluir: "aaaaaaaa" }).map((x) => x.session_id),
    [B],
  );
  assert.equal(whoEdits(sessions, path.join(WS, "api", "src", "x.js"))[0].nivel, "archivo");
  assert.equal(whoEdits(sessions, "api/src")[0].session_id, A);
  assert.deepEqual(whoEdits(sessions, "web/index.html"), []);
});

test("whoEdits: una sesion sin proceso no cuenta a nivel repo, y lo viejo queda fuera de la ventana", () => {
  const muerta = [ses(B, ["api/README.md"], { pid: null })];
  assert.deepEqual(whoEdits(muerta, "api/src/x.js"), []);
  const vieja = [
    ses(A, [], { edited_files: [{ file: path.join(WS, "api", "src", "x.js"), at: "2020-01-01T00:00:00Z" }] }),
  ];
  assert.deepEqual(whoEdits(vieja, "api/src/x.js", { horas: 12 }), []);
});

// ---------------- diagnose (VS Code) ----------------
/** @param {Record<string, unknown>} o */
const w = (o) => ({
  titulo: "x - Visual Studio Code",
  pid: 1,
  visible: true,
  minimizada: false,
  fuera_pantalla: false,
  cloaked: false,
  ...o,
});

test("diagnose: sin_vscode, fantasma, ok, minimizada, oculta, otro_escritorio", () => {
  assert.equal(diagnose({ procesos: 0, ventanas: [] }).diagnostico, "sin_vscode");
  const f = diagnose({ procesos: 12, ventanas: [] });
  assert.equal(f.diagnostico, "fantasma");
  assert.equal(f.sugerencia, "reiniciar");
  assert.equal(diagnose({ procesos: 9, ventanas: [w({}), w({ visible: false })] }).diagnostico, "ok");
  assert.equal(diagnose({ procesos: 9, ventanas: [w({ minimizada: true })] }).diagnostico, "minimizada");
  const o = diagnose({ procesos: 9, ventanas: [w({ visible: false }), w({ fuera_pantalla: true })] });
  assert.equal(o.diagnostico, "oculta");
  assert.equal(o.sugerencia, "mostrar");
  assert.equal(diagnose({ procesos: 9, ventanas: [w({ cloaked: true })] }).diagnostico, "otro_escritorio");
});

test("diagnose: una sola ventana sin envolver en lista (ConvertTo-Json de PowerShell 5.1)", () => {
  const d = diagnose({ procesos: 3, ventanas: w({}) });
  assert.equal(d.diagnostico, "ok");
  assert.equal(d.ventanas.length, 1);
  assert.equal(d.ventanas[0].sana, true);
});

// ---------------- CLI como proceso ----------------
test("cli: ayuda y uso incorrecto (codigo 2)", () => {
  assert.equal(run("ayuda").code, 0);
  assert.match(run("--help").out, /choques <ruta>/);
  assert.equal(run("choques").code, 2);
  assert.equal(run("ficha").code, 2);
  assert.equal(run("vscode", "algo").code, 2);
  assert.equal(run("terminar", "no-es-un-id!").code, 2);
});

test("cli: vscode reiniciar sin --si no hace nada (codigo 2, pide confirmar)", () => {
  const r = run("vscode", "reiniciar", "--json");
  assert.equal(r.code, 2);
  assert.equal(r.json().reason, "confirmar");
});

test("cli: choques sin otras sesiones = libre (codigo 0), con JSON estable", () => {
  const r = run("choques", "api/src/x.js", "--json");
  assert.equal(r.code, 0);
  const j = r.json();
  assert.equal(j.ok, true);
  assert.equal(j.libre, true);
  assert.deepEqual(j.otras, []);
});

test("cli: proyectos y ficha leen la carpeta de proyectos configurada", () => {
  const p = run("proyectos", "--json");
  assert.equal(p.code, 0);
  const demo = p.json().proyectos.find((/** @type {{ slug: string }} */ x) => x.slug === "demo");
  assert.ok(demo);
  assert.equal(demo.reservas.length, 1);
  assert.equal(demo.reservas[0].target, "api/src/x.js");
  const f = run("ficha", "demo", "--json");
  assert.equal(f.code, 0);
  assert.deepEqual(f.json().bloqueos, ["Falta algo."]);
  assert.match(run("ficha", "demo").out, /^# Ficha · Demo/);
  assert.equal(run("ficha", "no-existe").code, 1);
});

test("cli: sin subcomando sigue siendo el resumen de sesiones de siempre", () => {
  const r = run("--json");
  assert.equal(r.code, 0);
  assert.ok(Array.isArray(r.json().sessions));
});

// ---------------- actions on the running panel (src/cli/actions.mjs, upstream f32245e) ----------------
test("acciones: uso incorrecto → 2; panel apagado → 1 con motivo, sin colgarse", () => {
  assert.equal(run("responder").code, 2);
  assert.equal(run("enviar").code, 2);
  assert.equal(run("hilo", "demo", "hilo-a").code, 2, "falta --resuelto o --reabrir");
  assert.equal(run("nueva", "hola").code, 2, "falta --cwd");
  assert.equal(run("derivar", "x").code, 2);
  const apagado = spawnSync(process.execPath, [CLI, "pendientes", "--json"], {
    env: { ...ENV, PANEL_PORT: "1" },
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(apagado.status, 1);
  assert.equal(JSON.parse(apagado.stdout).ok, false);
});

test("acciones: la CLI nunca responde el permiso de Jarvis ni el de la sesión que pregunta (self_approval)", () => {
  const JARVIS = "aaaaaaaa-0000-4000-8000-0000000000a1";
  const MINE = "bbbbbbbb-0000-4000-8000-0000000000b1";
  fs.mkdirSync(ENV.PANEL_DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(ENV.PANEL_DATA_DIR, "jarvis.json"), JSON.stringify({ session_id: JARVIS }));
  // Refused before any lookup and before the panel is asked: even with the panel off the reason is the refusal.
  for (const id of [JARVIS, JARVIS.slice(0, 8)]) {
    const r = spawnSync(process.execPath, [CLI, "responder", id, "--aprobar", "--json"], {
      env: { ...ENV, PANEL_PORT: "1" },
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(r.status, 1, id);
    assert.equal(JSON.parse(r.stdout).reason, "self_approval", id);
  }
  const own = spawnSync(process.execPath, [CLI, "responder", MINE.slice(0, 8), "--rechazar", "--json"], {
    env: { ...ENV, PANEL_PORT: "1", CLAUDE_CODE_SESSION_ID: MINE },
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(own.status, 1);
  assert.equal(
    JSON.parse(own.stdout).reason,
    "self_approval",
    "the session that asks cannot answer its own permission",
  );
  // Another session is not refused for that reason (here it is simply not found).
  const other = spawnSync(process.execPath, [CLI, "responder", "cccccccc", "--aprobar", "--json"], {
    env: { ...ENV, PANEL_PORT: "1" },
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(JSON.parse(other.stdout).reason, "no_encontrada");
  fs.rmSync(path.join(ENV.PANEL_DATA_DIR, "jarvis.json"), { force: true });
});

test("acciones: ayuda lista los siete comandos nuevos", () => {
  const h = run("ayuda").out;
  for (const c of ["pendientes", "responder", "enviar", "archivar", "hilo", "nueva", "derivar"])
    assert.match(h, new RegExp(`\n  ${c} `), c);
});
