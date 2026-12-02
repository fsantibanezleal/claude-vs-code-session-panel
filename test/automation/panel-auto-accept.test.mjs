// Auto-accept for panel-owned sessions (upstream db69f00 autoAceptarDesdeDb, plus the panel's global switch): a panel
// session auto-accepts when its own flag or the global switch is on, and each approval is listed with the others.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "panel-auto-accept-test-"));
process.env.PANEL_CONFIG = path.join(tmp, "missing.json");
process.env.PANEL_DATA_DIR = path.join(tmp, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.PANEL_KEYBOARD = "0";
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { autoAcceptStatus, isAutoAccepted, recordPanelAutoAccept, setAutoAcceptAll } = await import(
  "../../src/automation/auto-accept.mjs"
);
const { setSessionMeta } = await import("../../src/sessions/index.mjs");

const SID = "aaaaaaaa-0000-4000-8000-000000000061";
const OTHER = "bbbbbbbb-0000-4000-8000-000000000062";

test("with no flag and no global switch nothing auto-accepts, not even without a database", () => {
  assert.equal(isAutoAccepted(SID), false);
});

test("the session's own auto_accept flag turns it on for that session only", () => {
  setSessionMeta(SID, { auto_accept: true });
  assert.equal(isAutoAccepted(SID), true);
  assert.equal(isAutoAccepted(OTHER), false);
  setSessionMeta(SID, { auto_accept: false });
  assert.equal(isAutoAccepted(SID), false);
});

test("the global switch turns it on for every session", () => {
  setAutoAcceptAll(true);
  assert.equal(isAutoAccepted(SID), true);
  assert.equal(isAutoAccepted(OTHER), true);
  setAutoAcceptAll(false);
  assert.equal(isAutoAccepted(OTHER), false);
});

test("a panel session's approvals show in the status like the VS Code ones, newest first", () => {
  recordPanelAutoAccept(SID, "Bash", "req-1");
  recordPanelAutoAccept(OTHER, "Edit", "req-2");
  const events = autoAcceptStatus({ limit: 10 }).events;
  const mine = events.filter((e) => e.reason === "panel_cli");
  assert.equal(mine.length, 2);
  assert.deepEqual(
    mine.map((e) => [e.session_id, e.status, e.tool]),
    [
      [OTHER, "approved", "Edit"],
      [SID, "approved", "Bash"],
    ],
  );
  assert.equal(autoAcceptStatus({ limit: 1 }).events.length, 1, "the limit applies to the merged list");
});
