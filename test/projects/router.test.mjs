// "Jefe" (src/projects/router.mjs, upstream test/jefe.test.mjs of feat/jefe 0831575 and 474a8da): catalog, reading of the
// model's answer, validation against what exists and the fallback by hints. The model is injected: no `claude` runs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "router-test-"));
process.env.PANEL_CONFIG = path.join(tmp, "missing.json");
process.env.PANEL_DATA_DIR = path.join(tmp, "data");
process.env.PANEL_PROJECTS_DIR = path.join(tmp, "projects");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { catalog, folderOf, isAutomatic, normalize, openChats, readJson, route, THRESHOLD } = await import(
  "../../src/projects/router.mjs"
);

/** @typedef {import("../../src/projects/router.mjs").Catalog} Catalog */
/** @typedef {import("../../src/projects/router.mjs").RouterSession} RouterSession */

/**
 * @param {string} name
 * @param {string} goal
 */
const hilo = (name, goal) => ({
  name,
  file: `${name}.md`,
  estado: "activo",
  markdown: `# Hilo: ${name}\n## Objetivo del hilo\n${goal}\n`,
});
const FLUJOS = /** @type {Catalog} */ (
  /** @type {unknown} */ ({
    projects: [
      {
        slug: "herramientas_claude",
        title: "Herramientas de Claude: panel de sesiones",
        estado: "Panel en producción",
        ficha_path: "F/herramientas_claude/ficha.md",
        ficha_mtime: "2026-12-01T10:00:00Z",
        etiquetas: ["panel"],
        historias: [],
        proximos: [],
        hilos_meta: {},
        archivado: false,
        hilos: [hilo("panel-celular", "Ver el panel desde el celular"), hilo("escribano", "Resumir chats en hilos")],
        chats: [{ session_id: "s1", last_activity: "2026-12-01T09:00:00Z" }],
      },
      {
        slug: "alertas_dch",
        title: "Alertas de trazabilidad DCH",
        estado: "Modo config en dev",
        ficha_path: "F/alertas_dch/ficha.md",
        ficha_mtime: "2026-11-20T10:00:00Z",
        etiquetas: [],
        historias: [{ id: 83723, title: "Alertas" }],
        proximos: ["Probar en mirror"],
        hilos_meta: {},
        archivado: false,
        hilos: [hilo("modo-config", "Configurar reglas")],
        chats: [],
      },
      {
        slug: "viejo",
        title: "Proyecto archivado",
        ficha_mtime: "2026-01-01T00:00:00Z",
        archivado: true,
        hilos: [],
        chats: [],
        historias: [],
        etiquetas: [],
        proximos: [],
      },
      {
        slug: "sueltos",
        title: "Sueltos",
        sueltos: true,
        hilos: [],
        chats: [],
        historias: [],
        etiquetas: [],
        proximos: [],
      },
    ],
  })
);
const SESS = /** @type {RouterSession[]} */ ([{ session_id: "s1", cwd: "C:\\repos\\panel" }]);
/** @param {unknown} j */
const model = (j) => async () => ({
  ok: /** @type {const} */ (true),
  text: typeof j === "string" ? j : JSON.stringify(j),
  cost: 0.001,
});
/**
 * A decision that must have been made (the router answered ok).
 * @param {Awaited<ReturnType<typeof route>>} r
 */
function decided(r) {
  assert.ok(r.ok, "the router answered");
  return r;
}

test("catalog: no archived and no loose projects, with threads and their goal", () => {
  const c = catalog(FLUJOS);
  assert.match(c, /## herramientas_claude/);
  assert.match(c, /hilo panel-celular: Ver el panel desde el celular/);
  assert.match(c, /AB#83723/);
  assert.doesNotMatch(c, /viejo|## sueltos/);
  assert.ok(c.indexOf("herramientas_claude") < c.indexOf("alertas_dch"), "the most recent first");
});

test("readJson tolerates text and a code block around the answer", () => {
  assert.deepEqual(readJson('Claro:\n```json\n{"accion":"suelto"}\n```'), { accion: "suelto" });
  assert.equal(readJson("no sé"), null);
});

test("normalize: unknown thread becomes retomar; a new thread that exists becomes seguir; unknown project is null", () => {
  assert.equal(
    normalize({ accion: "seguir_hilo", proyecto: "herramientas_claude", hilo: "no-existe" }, FLUJOS)?.accion,
    "retomar",
  );
  const n = normalize({ accion: "hilo_nuevo", proyecto: "herramientas_claude", hilo_nuevo: "Panel Celular" }, FLUJOS);
  assert.equal(n?.accion, "seguir_hilo");
  assert.equal(n?.hilo, "panel-celular");
  assert.equal(
    normalize({ accion: "hilo_nuevo", proyecto: "herramientas_claude", hilo_nuevo: "Jefe de jefes" }, FLUJOS)
      ?.hilo_nuevo,
    "jefe-de-jefes",
  );
  assert.equal(normalize({ accion: "retomar", proyecto: "inventado" }, FLUJOS), null);
  assert.equal(normalize({ accion: "retomar", proyecto: "viejo" }, FLUJOS), null, "an archived project is not chosen");
  assert.equal(
    normalize({ accion: "proyecto_nuevo", proyecto_nuevo: "Costos Cloud", titulo: "Costos" }, FLUJOS)?.proyecto_nuevo,
    "costos_cloud",
  );
  assert.equal(normalize({ accion: "borrar_todo" }, FLUJOS), null);
});

test("route: high confidence launches on its own and uses the folder of the project's last chat", async () => {
  const r = decided(
    await route("quiero un jefe de jefes en el panel", {
      flujos: FLUJOS,
      sessions: SESS,
      model: model({
        accion: "hilo_nuevo",
        proyecto: "herramientas_claude",
        hilo_nuevo: "jefe",
        confianza: 0.92,
        motivo: "habla del panel",
        alternativas: [
          { accion: "seguir_hilo", proyecto: "herramientas_claude", hilo: "panel-celular" },
          { accion: "retomar", proyecto: "inventado" },
        ],
      }),
    }),
  );
  assert.equal(r.auto, true);
  assert.equal(r.fuente, "modelo");
  assert.equal(r.decision.hilo_nuevo, "jefe");
  assert.equal(r.decision.cwd, "C:\\repos\\panel");
  assert.deepEqual(
    r.alternativas.map((a) => a.hilo),
    ["panel-celular"],
    "the invented alternative is dropped",
  );
});

test("route: with doubt it does not launch; a new project is never launched on its own", async () => {
  const doubtful = decided(
    await route("revisa algo", {
      flujos: FLUJOS,
      sessions: SESS,
      model: model({ accion: "retomar", proyecto: "alertas_dch", confianza: THRESHOLD - 0.1 }),
    }),
  );
  assert.equal(doubtful.auto, false);
  const created = decided(
    await route("arma todo el control de costos cloud", {
      flujos: FLUJOS,
      sessions: SESS,
      model: model({
        accion: "proyecto_nuevo",
        proyecto_nuevo: "costos_cloud",
        titulo: "Costos cloud",
        confianza: 0.95,
      }),
    }),
  );
  assert.equal(created.auto, false);
  assert.equal(created.decision.proyecto_nuevo, "costos_cloud");
});

test("route: when the model fails it decides by hints (project name) and asks", async () => {
  const r = decided(
    await route("Proyecto alertas_dch: sigue con modo-config", {
      flujos: FLUJOS,
      sessions: SESS,
      model: async () => ({ ok: false, error: "timeout" }),
    }),
  );
  assert.equal(r.fuente, "pistas");
  assert.equal(r.auto, false);
  assert.equal(r.decision.proyecto, "alertas_dch");
  assert.equal(r.decision.hilo, "modo-config");
  const nothing = decided(await route("xyzzy plugh", { flujos: FLUJOS, sessions: SESS, model: model("basura") }));
  assert.equal(nothing.decision.accion, "suelto");
  assert.equal((await route("", { flujos: FLUJOS })).ok, false);
});

test("route: no model at all (no claude CLI) falls back to the hints, low confidence, the panel asks", async () => {
  const r = decided(await route("Proyecto alertas_dch: sigue con modo-config", { flujos: FLUJOS, sessions: SESS }));
  assert.equal(r.fuente, "pistas");
  assert.equal(r.auto, false);
  assert.equal(r.decision.confianza, 0.4);
});

test("folderOf: with no chats of the project, the folder that holds the projects folder", () => {
  assert.equal(folderOf("herramientas_claude", FLUJOS, SESS), "C:\\repos\\panel");
  assert.notEqual(folderOf("alertas_dch", FLUJOS, SESS), "");
});

test("isAutomatic: doubting between threads of the same project does not stop it; another project does", () => {
  const d = { accion: "seguir_hilo", motivo: "", proyecto: "a", hilo: "x" };
  assert.equal(
    isAutomatic(
      d,
      [
        { accion: "hilo_nuevo", motivo: "", proyecto: "a" },
        { accion: "proyecto_nuevo", motivo: "", proyecto_nuevo: "z" },
      ],
      0.78,
      "modelo",
    ),
    true,
  );
  assert.equal(isAutomatic(d, [{ accion: "retomar", motivo: "", proyecto: "b" }], 0.78, "modelo"), false);
  assert.equal(isAutomatic(d, [{ accion: "retomar", motivo: "", proyecto: "b" }], 0.9, "modelo"), true);
  assert.equal(isAutomatic(d, [], 0.9, "pistas"), false);
});

const NOW = new Date().toISOString();
const ALIVE = /** @type {RouterSession[]} */ ([
  {
    session_id: "s1aaaaaa-0000-0000-0000-000000000001",
    cwd: "C:\\repos\\panel",
    motor: "panel",
    state: "esperando",
    last_activity: NOW,
    title: "Panel celular",
  },
  {
    session_id: "s2bbbbbb-0000-0000-0000-000000000002",
    motor: "vscode",
    pid: 10,
    state: "trabajando",
    last_activity: NOW,
    title: "Alertas",
  },
  {
    session_id: "s3cccccc-0000-0000-0000-000000000003",
    motor: "otro",
    pid: 11,
    state: "esperando",
    last_activity: NOW,
    title: "Escribano",
  },
  {
    session_id: "s4dddddd-0000-0000-0000-000000000004",
    motor: "vscode",
    pid: null,
    state: "cerrada",
    last_activity: NOW,
    title: "Cerrada",
  },
]);
const FL2 = /** @type {Catalog} */ (
  /** @type {unknown} */ ({
    projects: FLUJOS.projects.map((p) =>
      p.slug === "herramientas_claude"
        ? { ...p, chats: [{ session_id: ALIVE[0]?.session_id, hilo: "panel-celular", last_activity: NOW }] }
        : p,
    ),
  })
);

test("openChats: only panel or live VS Code, no scribe and no closed ones, with their project", () => {
  const cs = openChats(ALIVE, FL2);
  assert.deepEqual(
    cs.map((c) => c.id8),
    ["s1aaaaaa", "s2bbbbbb"],
  );
  assert.equal(cs[0]?.proyecto, "herramientas_claude");
  assert.equal(cs[0]?.hilo, "panel-celular");
});

test("enviar_chat: goes to the chat by its id8; an id that does not exist is dropped", async () => {
  const r = decided(
    await route("dile al chat del celular que corra los tests", {
      flujos: FL2,
      sessions: ALIVE,
      model: model({
        accion: "enviar_chat",
        chat: "s1aaaaaa",
        confianza: 0.9,
        alternativas: [{ accion: "enviar_chat", chat: "zzzzzzzz" }],
      }),
    }),
  );
  assert.equal(r.decision.accion, "enviar_chat");
  assert.equal(r.decision.chat, ALIVE[0]?.session_id);
  assert.equal(r.decision.proyecto, "herramientas_claude");
  assert.equal(r.auto, true);
  assert.equal(
    r.alternativas.some((a) => a.chat === "zzzzzzzz"),
    false,
  );
  assert.equal(
    normalize({ accion: "enviar_chat", chat: "s3cccccc" }, FL2, openChats(ALIVE, FL2)),
    null,
    "the scribe gets no messages",
  );
});

test("tasks: two or more with their own destination, never launched on their own; a single one is ignored", async () => {
  const r = decided(
    await route("haz A en el panel y B en alertas", {
      flujos: FL2,
      sessions: ALIVE,
      model: model({
        accion: "seguir_hilo",
        proyecto: "herramientas_claude",
        hilo: "panel-celular",
        confianza: 0.95,
        tareas: [
          { texto: "haz A en el panel", accion: "seguir_hilo", proyecto: "herramientas_claude", hilo: "panel-celular" },
          { texto: "haz B en alertas", accion: "hilo_nuevo", proyecto: "alertas_dch", hilo_nuevo: "tarea b" },
          { texto: "x", accion: "retomar", proyecto: "inventado" },
        ],
      }),
    }),
  );
  assert.equal(r.tareas.length, 2);
  assert.equal(r.auto, false);
  assert.equal(r.tareas[1]?.decision.hilo_nuevo, "tarea-b");
  const one = decided(
    await route("haz A", {
      flujos: FL2,
      sessions: ALIVE,
      model: model({
        accion: "retomar",
        proyecto: "alertas_dch",
        confianza: 0.95,
        tareas: [{ texto: "haz A", accion: "retomar", proyecto: "alertas_dch" }],
      }),
    }),
  );
  assert.equal(one.tareas.length, 0);
  assert.equal(one.auto, true);
});

test("isAutomatic: writing to a chat that is working is always confirmed", () => {
  assert.equal(
    isAutomatic({ accion: "enviar_chat", motivo: "", chat: "x", chat_estado: "trabajando" }, [], 0.95, "modelo"),
    false,
  );
  assert.equal(
    isAutomatic({ accion: "enviar_chat", motivo: "", chat: "x", chat_estado: "esperando" }, [], 0.95, "modelo"),
    true,
  );
});
