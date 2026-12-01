// Sessions layer on an empty Claude home: no sessions or projects folder, then a half-written registry file.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-sessions-empty-"));
const CLAUDE = path.join(TMP, "claude");                           // does not exist yet
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.PANEL_CONFIG = path.join(TMP, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(TMP, "data");
process.env.PANEL_WORKSPACE_ROOTS = path.join(TMP, "work");
process.env.APPDATA = path.join(TMP, "appdata");
delete process.env.PANEL_ADO_ORG; delete process.env.ADO_ORG_URL;

const S = await import("../../src/sessions/index.mjs");
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const ID = "00000000-0000-4000-8000-0000000000aa";

test("empty home: no folders gives empty results and no panel.db is created by reads", () => {
  assert.equal(S.readLiveRegistry().size, 0);
  const list = S.collectSessions();
  assert.deepEqual(list.sessions, []);
  assert.equal(list.archived_count, 0);
  assert.equal(list.unseen_count, 0);
  assert.equal(list.unread_source, false);
  assert.equal(S.sessionDetail(ID).turns.length, 0);
  assert.equal(S.pendingRequest(ID), null);
  assert.equal(S.dailySummary().total, 0);
  assert.equal(S.readVscodeUnread().ids.size, 0);
  assert.equal(S.openSessionsDb({ readOnly: true }), null);
  assert.equal(fs.existsSync(path.join(TMP, "data", "panel.db")), false);
});

test("half-written registry file is skipped; panel.db is created on the first write", () => {
  fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(CLAUDE, "sessions", "1234.json"), '{"pid": 1234, "sessionId": "');
  assert.equal(S.readLiveRegistry().size, 0);
  assert.deepEqual(S.collectSessions().sessions, []);
  const meta = S.setSessionMeta(ID, { note: "first write" });
  assert.equal(meta.note, "first write");
  const db = S.openSessionsDb({ readOnly: true });
  assert.ok(db, "panel.db exists after the first write");
  db.close();
});
