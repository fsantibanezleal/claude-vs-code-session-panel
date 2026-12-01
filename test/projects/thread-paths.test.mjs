// Thread files never leave their project's hilos/ folder (review finding D1.1, 2026-11-30): a Hilos-table row whose
// name contains ../ became a file path, and the scribe wrote its summary there.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "thread-paths-test-"));
const PROJECTS = path.join(DIR, "projects");
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.PANEL_PROJECTS_DIR = PROJECTS;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_SCRIBE = "0";
process.env.PANEL_PROJECTS_GIT = "0";
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { listProjects } = await import("../../src/projects/model.mjs");
const C = await import("../../src/projects/changes.mjs");

const FICHA = `# Ficha · demo

## Estado actual
En curso.

## Hilos
| Hilo | Sesión | Estado |
|---|---|---|
| ../../escape | abcd1234 | Activo |
| ..\\..\\escape2 | abcd1235 | Activo |
| ok-thread | abcd5678 | Activo |
`;

test("a Hilos-table name with ../ never becomes a thread file outside the project", () => {
  fs.mkdirSync(path.join(PROJECTS, "demo", "hilos"), { recursive: true });
  fs.writeFileSync(path.join(PROJECTS, "demo", "ficha.md"), FICHA, "utf8");
  const p = listProjects([]).projects.find((x) => x.slug === "demo");
  assert.ok(p, "the project is listed");
  for (const h of p.hilos) assert.match(String(h.file), /^[\w.-]+\.md$/, `thread file "${h.file}" is a plain name`);
  for (const h of p.hilos) assert.ok(!String(h.file).includes(".."), `thread file "${h.file}" has no ..`);
  assert.ok(
    p.hilos.some((h) => h.file === "ok-thread.md"),
    "valid rows are kept",
  );
});

test("the scribe's writer refuses a thread file or project that leaves the projects folder", () => {
  const outside = [path.join(PROJECTS, "escape.md"), path.join(DIR, "escape.md"), path.join(DIR, "x", "hilos", "a.md")];
  for (const [project, file] of [
    ["demo", "../../escape.md"],
    ["demo", "..\\..\\escape.md"],
    ["../x", "a.md"],
  ]) {
    try {
      C.writeThreadByScribe(project, file, "# Hilo: x\n");
    } catch {
      /* refusing by throwing is fine */
    }
  }
  for (const f of outside) assert.ok(!fs.existsSync(f), `nothing written at ${f}`);
});
