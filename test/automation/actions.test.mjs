// VS Code actions (src/automation/actions.mjs): decisions from keys, and the guards that run before any UI work.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "actions-test-"));
process.env.PANEL_CONFIG = path.join(tmp, "missing.json");
process.env.PANEL_DATA_DIR = path.join(tmp, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.PANEL_KEYBOARD = "0";
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { decisionOf, respondToSession, revealSession, sendToSession } = await import("../../src/automation/actions.mjs");

test("decisionOf: explicit decision first, then the legacy keys", () => {
  assert.equal(decisionOf({ decision: "yes" }), "yes");
  assert.equal(decisionOf({ decision: "no", keys: ["1"] }), "no");
  assert.equal(decisionOf({ keys: ["1"] }), "yes");
  assert.equal(decisionOf({ keys: ["2"] }), "no");
  assert.equal(decisionOf({ keys: ["ESC"] }), "no");
  assert.equal(decisionOf({ keys: ["tab", "1"] }), "yes");
  assert.equal(decisionOf({ keys: ["x"] }), null);
  assert.equal(decisionOf({}), null);
});

test("with the keyboard switched off nothing reaches the UI worker", async () => {
  const id = "cccccccc-0000-4000-8000-000000000003";
  assert.deepEqual(await respondToSession(id, { decision: "yes" }), { ok: false, reason: "keyboard_disabled" });
  assert.deepEqual(await sendToSession(id, "hola"), { ok: false, reason: "keyboard_disabled" });
  assert.deepEqual(await revealSession(id), { ok: false, reason: "keyboard_disabled" });
});
