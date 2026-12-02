// Missing data: no Claude home at all. The sweep finds nothing and never throws; deleting the trace of a session
// without files is a no-op.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "incognito-missing-test-"));
const CLAUDE = path.join(DIR, "no-claude");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.PANEL_ATTACHMENTS_DIR = path.join(DIR, "no-attachments");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const I = await import("../../src/sessions/incognito.mjs");

test("no Claude home: the sweep does nothing and does not throw", () => {
  const r = I.sweep({ isPanelOwned: () => false });
  assert.deepEqual(r.borradas, []);
  assert.equal(fs.existsSync(CLAUDE), false, "nothing was created");
});

test("no Claude home: deleteTrace of an unknown session has nothing to delete", () => {
  const r = I.deleteTrace(`${"1".repeat(8)}-0000-4000-8000-000000000000`, { isPanelOwned: () => false });
  assert.equal(r.ok, true);
  assert.deepEqual(r.borrados, []);
});
