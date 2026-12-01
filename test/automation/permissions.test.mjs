// Remote approval store on a home with no panel.db: reading a decision is a null result, never a throw.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-permissions-"));
process.env.CLAUDE_CONFIG_DIR = path.join(TMP, "claude");
process.env.PANEL_CONFIG = path.join(TMP, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(TMP, "data");

const P = await import("../../src/automation/permissions.mjs");
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test("readDecision without a panel.db returns null and creates nothing", () => {
  assert.equal(P.readDecision("00000000-0000-4000-8000-0000000000bb"), null);
  assert.equal(fs.existsSync(path.join(TMP, "data", "panel.db")), false);
});
