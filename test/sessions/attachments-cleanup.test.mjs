// Attachment cleanup only removes what the panel wrote (review finding D3.5, 2026-11-30): it deleted every file older
// than 30 days in every subfolder of the attachments folder, which can be a user-chosen folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "attachments-cleanup-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { saveAttachment } = await import("../../src/sessions/attachments.mjs");
const SID = "aaaaaaaa-0000-4000-8000-0000000000aa";
const OTHER_SID = "bbbbbbbb-0000-4000-8000-0000000000bb";
const old = (/** @type {string} */ f) => {
  const t = new Date(Date.now() - 40 * 86400e3);
  fs.utimesSync(f, t, t);
};
const put = (/** @type {string} */ rel) => {
  const f = path.join(DIR, "att", ...rel.split("/"));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "x");
  old(f);
  return f;
};

test("old panel attachments are removed; unrelated folders and files are left alone", () => {
  const panelOld = put(`${OTHER_SID}/20250101-000000_old.png`);
  const userFile = put("notes/old-notes.txt");
  const userInSession = put(`${OTHER_SID}/my-own-file.txt`);
  const r = saveAttachment(SID, "new.png", Buffer.from("y"), { dir: path.join(DIR, "att") });
  assert.equal(r.ok, true);
  assert.ok(!fs.existsSync(panelOld), "an old file the panel wrote is removed");
  assert.ok(fs.existsSync(userFile), "a folder that is not a session folder is never touched");
  assert.ok(fs.existsSync(userInSession), "a file without the panel's name pattern is never touched");
});
