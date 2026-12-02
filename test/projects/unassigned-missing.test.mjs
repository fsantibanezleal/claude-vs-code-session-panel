// Missing data: no projects folder and no Claude home. The "sueltos" step does nothing, creates nothing and never
// throws; the view of its chats is empty.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "unassigned-missing-test-"));
const PROJECTS = path.join(DIR, "no-projects");
process.env.PANEL_PROJECTS_DIR = PROJECTS;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.PANEL_PROJECTS_GIT = "0";
process.env.PANEL_SCRIBE = "0";
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "no-claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { listProjects } = await import("../../src/projects/model.mjs");
const S = await import("../../src/projects/unassigned.mjs");

test("without a projects folder the step does nothing, creates nothing and does not throw", async () => {
  let called = false;
  /** @type {import("../../src/projects/unassigned.mjs").UnassignedDeps} */
  const deps = {
    readDelta: () => ({ text: "", next: 0 }),
    runClaude: async () => {
      called = true;
      return { ok: false, error: "must not run" };
    },
    setRunning: () => {},
  };
  assert.equal(await S.unassignedStep([], listProjects([]), deps), false);
  assert.equal(called, false);
  assert.equal(fs.existsSync(PROJECTS), false, "no folder was created");
  assert.deepEqual(S.unassignedChats([]), []);
  assert.equal(S.unassignedStatus().chats, 0);
});
