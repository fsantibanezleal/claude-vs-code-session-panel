// Pruebas de pseudoproyectos: escrituras + historial en git. Corren sobre una carpeta temporal (nunca la real).
//   npm test

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "flujos-test-"));
process.env.PANEL_PROJECTS_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json"); // nunca la configuracion real
process.env.PANEL_SCRIBE = "0";
const WS = fs.mkdtempSync(path.join(os.tmpdir(), "panel-ws-"));
process.env.PANEL_WORKSPACE_ROOTS = WS;

const { listProjects } = await import("../../src/projects/model.mjs");
const C = await import("../../src/projects/changes.mjs");
const H = await import("../../src/projects/history.mjs");

/** @typedef {import("../../src/projects/model.mjs").SessionRow} SessionRow */

/**
 * Session stubs with only the fields these tests need, as the rows the project code reads.
 * @param {object[]} stubs
 * @returns {SessionRow[]}
 */
const asRows = (stubs) => /** @type {SessionRow[]} */ (/** @type {unknown} */ (stubs));
/**
 * One project of listProjects, which must exist.
 * @param {string} slug
 * @param {object[]} [stubs] sessions to cross with the projects
 */
const project = (slug, stubs = []) => {
  const p = listProjects(asRows(stubs)).projects.find((x) => x.slug === slug);
  assert.ok(p, `project ${slug} is listed`);
  return p;
};

const log = () => execFileSync("git", ["-C", DIR, "log", "--format=%an|%s"], { encoding: "utf8" }).trim().split("\n");
/** @param {string} p */
const ficha = (p) => fs.readFileSync(path.join(DIR, p, "ficha.md"), "utf8");

before(async () => {
  await H.initHistory("inicial: prueba");
});
after(() => {
  for (const d of [DIR, WS]) fs.rmSync(d, { recursive: true, force: true });
});

test("historial: crea el repo con .gitignore e identidad propia", () => {
  assert.ok(fs.existsSync(path.join(DIR, ".git")));
  assert.match(fs.readFileSync(path.join(DIR, ".gitignore"), "utf8"), /\.escriba\.json/);
  const name = execFileSync("git", ["-C", DIR, "config", "user.name"], { encoding: "utf8" }).trim();
  assert.equal(name, "sistema");
  assert.equal(H.historyStatus().ready, true);
});

test("crear proyecto e hilo: archivos, fila en la tabla y commits con actor panel", async () => {
  assert.equal(C.createProject("proy_a", "Proyecto A", "objetivo A").ok, true);
  assert.equal(C.createProject("proy_b", "Proyecto B").ok, true);
  assert.equal(C.createProject("proy_a", "otra vez").reason, "ya_existe");
  assert.equal(C.createProject("../x", "mal").reason, "parametros");
  assert.equal(C.createThread("proy_a", "hilo-uno", "obj").ok, true);
  await H.waitForHistory();
  assert.match(ficha("proy_a"), /\| hilo-uno \| — \| Nuevo \| \[hilos\/hilo-uno\.md\]/);
  const l = log();
  assert.equal(l[0], "panel|crear_hilo: proy_a/hilo-uno");
  assert.ok(l.includes("panel|crear_proyecto: proy_a"));
  const p = project("proy_a");
  assert.equal(p.hilos.length, 1);
  assert.equal(p.hilos[0].exists, true);
});

test("guardar hilo: detecta conflicto por mtime y registra la edicion", async () => {
  const p = project("proy_a");
  const h = p.hilos[0];
  assert.equal(
    C.saveThread("proy_a", h.file, "# Hilo: hilo-uno\n\neditado\n", "2000-01-01T00:00:00.000Z").reason,
    "cambiado",
  );
  assert.equal(C.saveThread("proy_a", "../../x.md", "a", null).reason, "no_existe");
  const r = C.saveThread("proy_a", h.file, "# Hilo: hilo-uno\n\neditado\n", h.mtime);
  assert.equal(r.ok, true);
  await H.waitForHistory();
  assert.equal(log()[0], "panel|editar_hilo: proy_a/hilo-uno");
});

test("mover hilo: archivo y fila pasan al destino; el historial lo sigue", async () => {
  const r = C.moveThread("proy_a", "hilo-uno.md", "proy_b");
  assert.equal(r.ok, true);
  await H.waitForHistory();
  assert.ok(fs.existsSync(path.join(DIR, "proy_b", "hilos", "hilo-uno.md")));
  assert.doesNotMatch(ficha("proy_a"), /hilo-uno/);
  assert.match(ficha("proy_b"), /\| hilo-uno \| — \| Nuevo \(desde proy_a\) \|/);
  assert.equal(log()[0], "panel|mover_hilo: proy_b/hilo-uno");
  const h = await H.listHistory({ archivo: "proy_b/hilos/hilo-uno.md" });
  assert.deepEqual(
    h.items.map((x) => x.accion),
    ["mover_hilo", "editar_hilo", "crear_hilo"],
  );
  assert.equal(h.items[0].actor, "panel");
});

test("historial de un hilo nuevo no hereda el de otro hilo parecido (misma plantilla)", async () => {
  assert.equal(C.createThread("proy_a", "gemelo-uno").ok, true);
  assert.equal(C.createThread("proy_a", "gemelo-dos").ok, true);
  const h = await H.listHistory({ archivo: "proy_a/hilos/gemelo-dos.md" });
  assert.deepEqual(
    h.items.map((x) => x.accion),
    ["crear_hilo"],
  );
  assert.equal(C.archiveThread("proy_a", "gemelo-uno.md").ok, true);
  assert.equal(C.archiveThread("proy_a", "gemelo-dos.md").ok, true);
});

test("edicion externa: el barrido la atribuye a 'chat' por proyecto", async () => {
  fs.appendFileSync(path.join(DIR, "proy_b", "ficha.md"), "\n<!-- editado por un chat -->\n");
  const hs = await H.sweepExternalEdits();
  assert.equal(hs.length, 1);
  assert.equal(log()[0], "chat|edicion_externa: proy_b");
  assert.equal((await H.sweepExternalEdits()).length, 0);
});

test("escribano y reservas: actor escriba", async () => {
  C.writeThreadByScribe("proy_b", "hilo-uno.md", "# Hilo: hilo-uno\n\nresumen\n", "chat abcd1234");
  fs.appendFileSync(path.join(DIR, "proy_b", "ficha.md"), "");
  const md = ficha("proy_b").replace(
    /## En curso \/ reservas\n/,
    "## En curso / reservas\n- [2026-11-22 10:00] hilo-uno · repo/ruta · prueba\n",
  );
  fs.writeFileSync(path.join(DIR, "proy_b", "ficha.md"), md);
  await H.sweepExternalEdits();
  assert.equal(
    C.releaseReservation("proy_b", "[2026-11-22 10:00] hilo-uno · repo/ruta · prueba", { actor: "escriba" }).ok,
    true,
  );
  await H.waitForHistory();
  const l = log();
  assert.equal(l[0], "escriba|liberar_reserva: proy_b");
  assert.ok(l.includes("escriba|resumen_escriba: proy_b/hilo-uno"));
});

test("restaurar: vuelve a una version anterior como cambio nuevo", async () => {
  const h = await H.listHistory({ archivo: "proy_b/hilos/hilo-uno.md" });
  const editado = h.items.find((x) => x.accion === "editar_hilo");
  assert.ok(editado);
  // En ese commit el hilo vivia en proy_a: restaurarlo ahi lo recrea y vuelve a poner su fila en la tabla.
  const r = await C.restoreVersion(editado.hash, "proy_a/hilos/hilo-uno.md");
  assert.equal(r.ok, true);
  assert.match(ficha("proy_a"), /\| hilo-uno \| — \| Restaurado \|/);
  assert.equal((await C.restoreVersion(editado.hash, "proy_b/hilos/no-existe.md")).reason, "no_esta_en_ese_commit");
  assert.equal((await C.restoreVersion(editado.hash, "../etc/passwd")).reason, "ruta");
  const mov = h.items.find((x) => x.accion === "mover_hilo");
  assert.ok(mov);
  const ok = await C.restoreVersion(mov.hash, "proy_b/hilos/hilo-uno.md");
  assert.equal(ok.ok, true);
  await H.waitForHistory();
  assert.match(fs.readFileSync(path.join(DIR, "proy_b", "hilos", "hilo-uno.md"), "utf8"), /editado/);
  assert.equal(log()[0], "panel|restaurar: proy_b/hilo-uno");
  const d = await H.diffCommit(mov.hash);
  assert.equal(d.ok, true);
  assert.match(d.text, /hilo-uno\.md/);
  assert.deepEqual(await H.diffCommit("zzz"), { ok: false, reason: "hash" });
});

test("sacar hilo: a .archivo, fuera de la tabla, registrado", async () => {
  const r = C.archiveThread("proy_b", "hilo-uno.md");
  assert.equal(r.ok, true);
  await H.waitForHistory();
  assert.doesNotMatch(ficha("proy_b"), /\| hilo-uno \|/);
  assert.equal(fs.readdirSync(path.join(DIR, "proy_b", ".archivo")).length, 1);
  assert.equal(log()[0], "panel|sacar_hilo: proy_b/hilo-uno");
  assert.equal(project("proy_b").hilos.length, 0);
});

test("etiquetas e historias: proyecto.json, registradas en git, detectadas y chats por AB#", async () => {
  assert.equal(C.normalizeTag("  Tracking DCH! "), "tracking-dch");
  assert.equal(C.parseWorkItemId("AB#82637"), 82637);
  assert.equal(C.parseWorkItemId("https://dev.azure.com/acme/x/_workitems/edit/83723"), 83723);
  assert.equal(C.parseWorkItemId("hola"), null);

  assert.equal(C.createProject("proy_t", "Proyecto T", "", [], { etiquetas: ["DCH", "dch", "alertas"] }).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DIR, "proy_t", "proyecto.json"), "utf8")).etiquetas, [
    "dch",
    "alertas",
  ]);
  assert.equal(C.setTags("proy_t", ["dch", "Calidad de datos"]).ok, true);
  assert.equal(C.setTags("proy_t", ["dch", "calidad-de-datos"]).sin_cambios, true);
  assert.equal(log()[0], "panel|etiquetas: proy_t");

  fs.appendFileSync(path.join(DIR, "proy_t", "ficha.md"), "\nSe cita AB#81856 y AB#82637.\n");
  H.sweepExternalEdits();
  assert.equal(C.linkStory("proy_t", "AB#82637", { title: "Alertas", type: "User Story" }).ok, true);
  assert.equal(C.linkStory("proy_t", "82637").reason, "ya_vinculada");
  assert.equal(log()[0], "panel|vincular_historia: proy_t");

  const ses = [
    { session_id: "aaaaaaaa-0000-4000-8000-000000000001", first_prompt: "sin el slug", work_items: [{ id: 82637 }] },
    { session_id: "aaaaaaaa-0000-4000-8000-000000000002", first_prompt: "otra cosa", work_items: [{ id: 11111 }] },
  ];
  const p = project("proy_t", ses);
  assert.deepEqual(p.etiquetas, ["dch", "calidad-de-datos"]);
  assert.deepEqual(
    p.historias.map((h) => h.id),
    [82637],
  );
  assert.deepEqual(p.us_detectadas, [81856], "sugiere lo citado que no esta vinculado");
  assert.deepEqual(
    p.chats.map((c) => [c.session_id.slice(-1), c.via_us]),
    [["1", 82637]],
  );

  assert.equal(C.unlinkStory("proy_t", 82637).ok, true);
  assert.equal(log()[0], "panel|desvincular_historia: proy_t");
  const hist = await H.listHistory({ archivo: "proy_t/proyecto.json" });
  assert.deepEqual(
    hist.items.map((i) => i.accion).slice(0, 3),
    ["desvincular_historia", "vincular_historia", "etiquetas"],
    "proyecto.json tiene su propio historial",
  );
});

test("ado: cache con lector inyectado; un error no rompe", async () => {
  const A = await import("../../src/integrations/ado.mjs");
  A.setReader(async (/** @type {string | number} */ id) => {
    if (id === 2) throw new Error("az sin sesion");
    return { type: "User Story", title: `US ${id}`, state: "Active" };
  });
  assert.equal((await A.fetchWorkItem(1)).title, "US 1");
  const fallido = await A.fetchWorkItem(2);
  assert.ok(fallido.error);
  assert.match(fallido.error, /az sin sesion/);
  assert.equal(A.workItemInfo([1])[0].state, "Active");
  assert.match(fs.readFileSync(path.join(DIR, ".gitignore"), "utf8"), /\.ado\.json/);
});

test("asignar sesion: va a un proyecto/hilo, sale del anterior, manda sobre el nombre y queda en git", async () => {
  const SID = "bbbbbbbb-0000-4000-8000-000000000001";
  assert.equal(C.createProject("proy_s1", "Proyecto S1").ok, true);
  assert.equal(C.createProject("proy_s2", "Proyecto S2").ok, true);
  assert.equal(C.createThread("proy_s2", "frente-x").ok, true);
  assert.equal(C.assignSession("proy_s2", SID, "no-existe").reason, "hilo_no_existe");
  assert.equal(C.assignSession("proy_s1", SID).ok, true);
  const r = C.assignSession("proy_s2", SID, "frente-x");
  assert.equal(r.desde, "proy_s1");
  assert.equal(log()[0], "panel|asignar_sesion: proy_s2/frente-x");
  assert.equal(C.assignSession("proy_s2", SID, "frente-x").sin_cambios, true);

  // El primer mensaje nombra proy_s1, pero la asignacion a proy_s2 manda.
  const ses = [{ session_id: SID, first_prompt: "Proyecto proy_s1, hilo cualquiera", work_items: [] }];
  assert.equal(project("proy_s1", ses).chats.length, 0);
  const p2 = project("proy_s2", ses);
  assert.deepEqual(
    p2.chats.map((c) => [c.hilo, c.via]),
    [["frente-x", "asignada"]],
  );
  assert.deepEqual(
    p2.hilos.find((h) => h.name === "frente-x")?.chats.map((c) => c.session_id),
    [SID],
    "el escribano lo toma desde h.chats",
  );

  const { suggestAssignments } = await import("../../src/projects/suggest.mjs");
  const a = suggestAssignments(
    asRows([
      ...ses,
      {
        session_id: "bbbbbbbb-0000-4000-8000-000000000002",
        title: "Proyecto S1 otra",
        first_prompt: "sigo con proy_s1",
        work_items: [],
      },
    ]),
    listProjects(asRows(ses)),
  );
  assert.equal(a[SID].project, "proy_s2");
  const other = a["bbbbbbbb-0000-4000-8000-000000000002"];
  assert.ok(other.project === null, "the second session has no project yet");
  assert.equal(other.sugerencias[0].project, "proy_s1");

  assert.equal(C.unassignSession(SID).ok, true);
  assert.equal(log()[0], "panel|desasignar_sesion: proy_s2/frente-x");
});

test("reservas: la linea «Formato:» de la plantilla no cuenta; vincular US en lote es un commit", () => {
  fs.appendFileSync(path.join(DIR, "proy_s1", "ficha.md"), "");
  const f = path.join(DIR, "proy_s1", "ficha.md");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("- (vacío) Formato:", "- Formato:"));
  assert.equal(project("proy_s1").reservas.length, 0);
  H.sweepExternalEdits();
  const r = C.linkStories("proy_s1", ["AB#11111", 22222, "AB#11111"], { 11111: { title: "Uno" } });
  assert.deepEqual(r.ids, [11111, 22222]);
  assert.equal(log()[0], "panel|vincular_historia: proy_s1");
  assert.equal(C.linkStories("proy_s1", [11111]).sin_cambios, true);
});

test("choques: mismo archivo (sesiones no cerradas) y mismo repo (sesiones vivas); flujos no cuenta", async () => {
  const { detectClashes, repoOf } = await import("../../src/activity/clashes.mjs");

  const f = (/** @type {string} */ rel) => path.join(WS, rel).toLowerCase();
  const now = new Date().toISOString();
  const S = [
    {
      session_id: "1",
      state: "en_pausa",
      pid: 1,
      edited_files: [
        { file: f("app_api/a.py"), at: now },
        { file: path.join(DIR, "x", "ficha.md").toLowerCase(), at: now },
      ],
    },
    {
      session_id: "2",
      state: "trabajando",
      pid: 2,
      edited_files: [
        { file: f("app_api/a.py"), at: now },
        { file: path.join(DIR, "x", "ficha.md").toLowerCase(), at: now },
      ],
    },
    { session_id: "3", state: "en_pausa", pid: 3, edited_files: [{ file: f("app_api/b.py"), at: now }] },
    { session_id: "4", state: "cerrada", pid: null, edited_files: [{ file: f("app_api/a.py"), at: now }] },
  ];
  assert.equal(repoOf(f("app_api/a.py"))?.repo, "app_api");
  const c = detectClashes(asRows(S));
  assert.deepEqual(
    c.map((x) => [x.nivel, x.repo, x.sesiones.length]),
    [
      ["archivo", "app_api", 2],
      ["repo", "app_api", 3],
    ],
  );
  assert.equal(detectClashes(asRows(S), { ruta: "app_api/b.py" }).length, 1, "b.py: solo el choque de repo");
  assert.equal(detectClashes(asRows(S), { ruta: "app_web" }).length, 0);
});

test("sesion origen: la sesion que la tabla de hilos cita es chat del proyecto (hilo abierto primero) sin asignarla", () => {
  const SID = "cccccccc-0000-4000-8000-000000000001";
  assert.equal(C.createProject("proy_o", "Proyecto O").ok, true);
  assert.equal(C.createThread("proy_o", "diseno").ok, true);
  assert.equal(C.createThread("proy_o", "pipeline").ok, true);
  const f = path.join(DIR, "proy_o", "ficha.md");
  fs.writeFileSync(
    f,
    fs
      .readFileSync(f, "utf8")
      .replace("| diseno | — | Nuevo |", "| diseno | cccccccc | Cerrado (en develop) |")
      .replace("| pipeline | — | Nuevo |", "| pipeline | cccccccc | Activo |"),
  );
  const ses = [
    {
      session_id: SID,
      title: "otra cosa",
      first_prompt: "sin nombrar nada",
      work_items: [],
      note: "esperando prod",
      note_kind: "bloqueo",
    },
  ];
  const p = project("proy_o", ses);
  assert.deepEqual(
    p.chats.map((c) => [c.hilo, c.via, c.note_kind]),
    [["pipeline", "origen", "bloqueo"]],
  );
  H.sweepExternalEdits();
});

test("asignar sesion: una ficha que existe pero no se puede leer da hilo_no_existe, no una excepcion", () => {
  const SID = "00000000-0000-4000-8000-0000000000dd";
  assert.equal(C.createProject("proy_u", "Proyecto U").ok, true);
  const f = path.join(DIR, "proy_u", "ficha.md");
  fs.rmSync(f);
  fs.mkdirSync(f); // existsSync(ficha) es true pero leerla falla (EISDIR): read() devuelve null
  assert.equal(C.assignSession("proy_u", SID, "frente-x").reason, "hilo_no_existe");
});

test("projects v2: resolve/reopen a thread, settings and instructions in proyecto.json without losing the rest", async () => {
  assert.equal(C.createProject("proy_v2", "Proyecto v2", "", [], { etiquetas: ["panel"] }).ok, true);
  assert.equal(C.createThread("proy_v2", "uno").ok, true);
  const meta = () => JSON.parse(fs.readFileSync(path.join(DIR, "proy_v2", "proyecto.json"), "utf8"));

  assert.equal(C.setThreadResolved("proy_v2", "uno", true).ok, true);
  assert.ok(meta().hilos.uno.resuelto);
  assert.equal(C.setThreadResolved("proy_v2", "uno", false).ok, true);
  assert.ok(meta().hilos.uno.reabierto && !meta().hilos.uno.resuelto);
  assert.equal(C.setThreadResolved("proy_v2", "../x", true).reason, "parametros");

  assert.equal(C.setSettings("proy_v2", { avisos: "turnos", perfil: "mecanica", archivado: true }).ok, true);
  assert.equal(C.setSettings("proy_v2", { avisos: "otro" }).reason, "avisos");
  let m = meta();
  assert.deepEqual([m.avisos, m.perfil, typeof m.archivado, m.etiquetas], ["turnos", "mecanica", "string", ["panel"]]);
  // Another write of proyecto.json (tags) keeps the new fields.
  assert.equal(C.setTags("proy_v2", ["panel", "v2"]).ok, true);
  m = meta();
  assert.deepEqual([m.avisos, m.perfil, !!m.hilos.uno], ["turnos", "mecanica", true]);
  assert.equal(C.setSettings("proy_v2", { archivado: false, avisos: "normal", perfil: null }).ok, true);
  m = meta();
  assert.deepEqual(["archivado" in m, "avisos" in m, "perfil" in m], [false, false, false]);

  const r = C.saveInstructions("proy_v2", "- Responde en español.\r\n", null);
  assert.equal(r.ok, true);
  assert.equal(C.saveInstructions("proy_v2", "otra", null).reason, "cambio_en_disco");
  assert.equal(C.saveInstructions("proy_v2", "x".repeat(16001), r.mtime).reason, "muy_largo");
  const p = project("proy_v2");
  assert.deepEqual([p.instrucciones.exists, p.instrucciones.chars, p.avisos, p.archivado], [true, 23, "normal", null]);
  assert.equal(C.saveInstructions("proy_v2", "  ", p.instrucciones.mtime).borrado, true);
  assert.equal(fs.existsSync(path.join(DIR, "proy_v2", "instrucciones.md")), false);
  await H.waitForHistory();
  assert.ok(log().some((l) => l.startsWith("panel|instrucciones: proy_v2")));
  assert.ok(log().some((l) => l.startsWith("panel|resolver_hilo: proy_v2/uno")));
});

test("projects v2: instructions are restorable from the history like the card", async () => {
  assert.equal(C.createProject("proy_v2r", "Proyecto v2 restaurar").ok, true);
  const first = C.saveInstructions("proy_v2r", "- primera\n", null);
  assert.equal(first.ok, true);
  await H.waitForHistory();
  const commit = execFileSync("git", ["-C", DIR, "log", "--format=%H", "-1", "--", "proy_v2r/instrucciones.md"], {
    encoding: "utf8",
  }).trim();
  assert.equal(C.saveInstructions("proy_v2r", "- segunda\n", first.mtime).ok, true);
  assert.equal((await C.restoreVersion(commit, "proy_v2r/instrucciones.md")).ok, true);
  assert.equal(fs.readFileSync(path.join(DIR, "proy_v2r", "instrucciones.md"), "utf8"), "- primera\n");
});

test("projects v2: a traversal project or thread never reaches the disk (writers refuse it)", async () => {
  // A ficha.md one level above the projects folder would make "../" look like an existing project.
  const outside = path.join(path.dirname(DIR), `outside-${path.basename(DIR)}`);
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "ficha.md"), "# Ficha · fuera\n");
  try {
    for (const bad of ["..", "../x", "..\\x", ".", ".hidden", "a/b", ""]) {
      assert.equal(C.setThreadResolved(bad, "uno", true).ok, false, `project ${JSON.stringify(bad)}`);
      assert.equal(C.setSettings(bad, { avisos: "turnos" }).ok, false, `project ${JSON.stringify(bad)}`);
      assert.equal(C.saveInstructions(bad, "x", null).ok, false, `project ${JSON.stringify(bad)}`);
    }
    for (const bad of ["..", "../x", "a/b", ".hidden", "", "x\0y"])
      assert.equal(C.setThreadResolved("proy_v2", bad, true).ok, false, `thread ${JSON.stringify(bad)}`);
    assert.equal(fs.existsSync(path.join(outside, "proyecto.json")), false);
    assert.equal(fs.existsSync(path.join(outside, "instrucciones.md")), false);
    assert.equal(fs.existsSync(path.join(path.dirname(DIR), "proyecto.json")), false);
    assert.equal(
      (await C.restoreVersion("HEAD", "../x/instrucciones.md")).reason,
      "ruta",
      "restore refuses a path outside",
    );
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
