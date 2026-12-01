// recordChange commits only the paths it was given and ignores a global commit.gpgsign (review finding L8, 2026-12-01):
// it checked and committed the whole index, so a file staged by an earlier failed commit went in with the next actor.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "history-commit-test-"));
const PROJECTS = path.join(DIR, "projects");
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.PANEL_PROJECTS_DIR = PROJECTS;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_SCRIBE = "0";
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const H = await import("../../src/projects/history.mjs");
await H.initHistory();

/** @param {string[]} args */
const git = (...args) => execFileSync("git", ["-C", PROJECTS, ...args], { encoding: "utf8" });
/** @param {string} rel @param {string} body */
function put(rel, body) {
  fs.mkdirSync(path.dirname(path.join(PROJECTS, rel)), { recursive: true });
  fs.writeFileSync(path.join(PROJECTS, rel), body);
}

test("the history repository is ready", () => {
  assert.equal(H.historyStatus().ready, true);
});

test("a file left staged by a failed earlier commit is not committed with the next change", () => {
  put("alfa/ficha.md", "one\n");
  put("beta/ficha.md", "two\n");
  git("add", "--", "beta/ficha.md"); // the leftover
  const h = H.recordChange({ accion: "crear", actor: "panel", proyecto: "alfa", rutas: ["alfa"] });
  assert.ok(h, "a commit was made");
  const files = git("show", "--name-only", "--format=", "HEAD").trim().split(/\r?\n/);
  assert.deepEqual(files, ["alfa/ficha.md"]);
  assert.match(git("diff", "--cached", "--name-only"), /beta\/ficha\.md/, "the leftover is still staged");
});

test("a deletion of a given path is committed", () => {
  fs.rmSync(path.join(PROJECTS, "alfa", "ficha.md"));
  const h = H.recordChange({ accion: "borrar", actor: "panel", proyecto: "alfa", rutas: ["alfa"] });
  assert.ok(h);
  assert.equal(git("show", "--name-status", "--format=", "HEAD").trim(), "D\talfa/ficha.md");
});

test("a global commit.gpgsign=true does not stop the commit", () => {
  git("config", "commit.gpgsign", "true");
  git("config", "gpg.program", "no-such-gpg-program");
  put("gamma/ficha.md", "three\n");
  const h = H.recordChange({ accion: "crear", actor: "panel", proyecto: "gamma", rutas: ["gamma"] });
  assert.ok(h, "committed with signing configured");
});
