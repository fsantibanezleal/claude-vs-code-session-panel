// With the keyboard switched off (PANEL_KEYBOARD=0) the rescue actions refuse like every other UI action, and never run
// the script. The read-only state still answers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "vscode-rescue-off-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.PANEL_KEYBOARD = "0";
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const rescue = await import("../../src/automation/vscode-rescue.mjs");

test("show and restart refuse with keyboard_disabled and never run the script", async () => {
  let ran = 0;
  const run = async () => {
    ran++;
    return { ok: true };
  };
  assert.deepEqual(await rescue.showVscode({ run }), { ok: false, reason: "keyboard_disabled" });
  assert.deepEqual(await rescue.restartVscode({ force: true, run }), { ok: false, reason: "keyboard_disabled" });
  assert.equal(ran, 0);
});
