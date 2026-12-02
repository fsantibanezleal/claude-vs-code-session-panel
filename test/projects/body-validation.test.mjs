// Values that come from a request body or a metadata file are unchecked until the code narrows them. These cases
// threw (a 500 from the router) before the typing pass made each field's type explicit:
//   - a proyecto.json that holds null (reading its fields broke every project listing),
//   - a non-string project, file, destination, hash or path in a write (path.join and git arguments threw).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "body-validation-test-"));
const PROJECTS = path.join(DIR, "projects");
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.PANEL_PROJECTS_DIR = PROJECTS;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_SCRIBE = "0";
process.env.PANEL_PROJECTS_GIT = "0";
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { listProjects, readMeta } = await import("../../src/projects/model.mjs");
const C = await import("../../src/projects/changes.mjs");
const H = await import("../../src/projects/history.mjs");

test("a proyecto.json holding null does not break the project listing", () => {
  fs.mkdirSync(path.join(PROJECTS, "demo", "hilos"), { recursive: true });
  fs.writeFileSync(
    path.join(PROJECTS, "demo", "ficha.md"),
    "# Ficha · demo\n\n## Hilos\n| Hilo | Sesión | Estado |\n|---|---|---|\n",
  );
  for (const text of ["null", "5", '"x"', "[]"]) {
    fs.writeFileSync(path.join(PROJECTS, "demo", "proyecto.json"), text);
    assert.deepEqual(
      readMeta("demo"),
      { etiquetas: [], historias: [], chats: [], hilos: {}, archivado: null, avisos: "normal", perfil: null },
      `proyecto.json = ${text}`,
    );
    assert.equal(listProjects([]).projects.length, 1);
  }
});

test("writes with a non-string project, file, destination or tags answer ok:false instead of throwing", () => {
  assert.equal(C.createProject("proy-ok", "Proyecto").ok, true);
  assert.equal(C.createThread("proy-ok", "hilo-uno").ok, true);
  const weird = [["proy-ok"], 123, { a: 1 }, true];
  for (const v of weird) {
    assert.equal(C.createThread(v, "hilo-dos").reason, "parametros");
    assert.equal(C.saveThread(v, "hilo-uno.md", "# x\n\ncontenido", null).reason, "no_existe");
    assert.equal(C.saveThread("proy-ok", v, "# x\n\ncontenido", null).reason, "no_existe");
    assert.equal(C.moveThread("proy-ok", "hilo-uno.md", v).reason, "destino");
    assert.equal(C.moveThread(v, "hilo-uno.md", "proy-ok").reason, "no_existe");
    assert.equal(C.archiveThread("proy-ok", v).reason, "no_existe");
    assert.equal(C.releaseReservation(v, "x").reason, "parametros");
    assert.equal(C.setTags(v, []).reason, "parametros");
    assert.equal(C.setThreadResolved(v, "hilo-uno", true).reason, "parametros");
    assert.equal(C.setThreadResolved("proy-ok", v, true).reason, "parametros");
    assert.equal(C.setSettings(v, { avisos: "turnos" }).reason, "parametros");
    assert.equal(C.saveInstructions(v, "x", null).reason, "parametros");
    assert.equal(C.saveInstructions("proy-ok", v, null).reason, "parametros");
    assert.equal(C.linkStory(v, "AB#12345").reason, "parametros");
    assert.equal(C.unlinkStory(v, "AB#12345").reason, "parametros");
    assert.equal(C.linkStories(v, [12345]).reason, "parametros");
    assert.equal(C.assignSession(v, "aaaaaaaa-0000-4000-8000-000000000001").reason, "parametros");
  }
  assert.equal(fs.existsSync(path.join(PROJECTS, "proy-ok", "hilos", "hilo-uno.md")), true, "nothing was moved");
});

test("restore and diff with a non-string hash or path answer ok:false instead of throwing", async () => {
  for (const v of [["abcdef1"], 1234567, { a: 1 }]) {
    assert.deepEqual(await C.restoreVersion(v, "proy-ok/ficha.md"), { ok: false, reason: "no_esta_en_ese_commit" });
    assert.deepEqual(await H.diffCommit(v), { ok: false, reason: "hash" });
    assert.equal(await H.contentAt(v, "proy-ok/ficha.md"), null);
  }
  assert.deepEqual(await C.restoreVersion("abcdef1", ["proy-ok/ficha.md"]), { ok: false, reason: "ruta" });
});
