// What /ver/ may serve (review finding D1.5, 2026-11-30): the resources of a generated HTML page come from its own
// folder only when that folder holds a deliverable. A page written straight into a repository root used to open the
// whole repository (every .json, .yml, .md, .txt and .csv in it).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "servable-test-")));
const ROOT = path.join(DIR, "work");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_WORKSPACE_ROOTS = ROOT;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

/** @param {string} rel @param {string} [body] */
function put(rel, body = "x") {
  const p = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
}
fs.mkdirSync(path.join(ROOT, "repo", ".git"), { recursive: true });
const rootPage = put("repo/index.html", "<html></html>");
const repoData = put("repo/data.json", "{}");
const repoNotes = put("repo/notes/plan.md");
const docPage = put("repo/docs/report/report.html", "<html></html>");
const docCss = put("repo/docs/report/app.css");
const docData = put("repo/docs/report/sub/data.json", "{}");
const docSecret = put("repo/docs/report/appsettings.json", "{}");
const otherDoc = put("repo/docs/other.json", "{}");
const topPage = put("top.html", "<html></html>");
const topData = put("other-repo-list.json", "{}");

const { resolveServable } = await import("../../src/sessions/assets.mjs");
const sessions = [
  {
    assets: [
      { path: rootPage, type: "html" },
      { path: docPage, type: "html" },
      { path: topPage, type: "html" },
    ],
  },
];
const served = (/** @type {string} */ p) => resolveServable(p, sessions) !== null;

test("the generated pages themselves are served", () => {
  assert.ok(served(rootPage));
  assert.ok(served(docPage));
  assert.ok(served(topPage));
});

test("a page in a deliverable folder loads resources from that folder and below", () => {
  assert.ok(served(docCss));
  assert.ok(served(docData));
});

test("a page at a repository root opens nothing else in the repository", () => {
  assert.equal(served(repoData), false);
  assert.equal(served(repoNotes), false);
});

test("a page directly in a workspace root opens nothing else in it", () => {
  assert.equal(served(topData), false);
});

test("files outside the page's folder and secret-looking files stay refused", () => {
  assert.equal(served(otherDoc), false);
  assert.equal(served(docSecret), false);
});
