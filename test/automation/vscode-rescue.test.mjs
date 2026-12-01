// VS Code rescue (upstream 0c4c0b8): the actions that touch windows share the UI queue and refuse with the keyboard off.
// The PowerShell script is replaced by a fake runner: no VS Code window is read or touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "vscode-rescue-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.PANEL_KEYBOARD = "1";
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const rescue = await import("../../src/automation/vscode-rescue.mjs");
const { runExclusive } = await import("../../src/automation/ui-worker.mjs");
const win = process.platform === "win32";

/**
 * A runner that records what it was asked and answers a healthy VS Code.
 * @param {string[]} log
 * @param {number} [delayMs]
 */
const fakeRun =
  (log, delayMs = 0) =>
  async (/** @type {string} */ action, /** @type {{ force?: boolean }} */ o = {}) => {
    log.push(`start ${action}${o.force ? " force" : ""}`);
    if (delayMs) await new Promise((ok) => setTimeout(ok, delayMs));
    log.push(`end ${action}`);
    return {
      ok: true,
      procesos: 2,
      ventanas: [{ titulo: "x", pid: 1, visible: true, minimizada: false, fuera_pantalla: false, cloaked: false }],
    };
  };

test("state adds the diagnosis to the raw state", { skip: !win }, async () => {
  const log = /** @type {string[]} */ ([]);
  const r = await rescue.vscodeState({ run: fakeRun(log) });
  assert.deepEqual(log, ["start Status", "end Status"]);
  assert.equal(r.diagnostico, "ok");
  assert.equal(r.sugerencia, null);
});

test("show and restart go through the single UI queue, one after another", { skip: !win }, async () => {
  const log = /** @type {string[]} */ ([]);
  /** @type {string[]} */
  const order = [];
  const first = runExclusive(async () => {
    order.push("approval start");
    await new Promise((ok) => setTimeout(ok, 60));
    order.push("approval end");
    return null;
  });
  const shown = rescue.showVscode({ run: fakeRun(log, 20) });
  const restarted = rescue.restartVscode({ force: true, run: fakeRun(log, 20) });
  await Promise.all([first, shown, restarted]);
  assert.deepEqual(order, ["approval start", "approval end"]);
  // Nothing of the rescue started before the first UI action ended, and the two rescue calls never overlap.
  assert.deepEqual(log, ["start Show", "end Show", "start Restart force", "end Restart"]);
});

test("a rescue never starts while an earlier UI action runs", { skip: !win }, async () => {
  /** @type {string[]} */
  const events = [];
  const slow = runExclusive(async () => {
    events.push("ui start");
    await new Promise((ok) => setTimeout(ok, 80));
    events.push("ui end");
    return null;
  });
  const run = async () => {
    events.push("rescue start");
    return { ok: true };
  };
  await Promise.all([slow, rescue.showVscode({ run })]);
  assert.deepEqual(events, ["ui start", "ui end", "rescue start"]);
});
