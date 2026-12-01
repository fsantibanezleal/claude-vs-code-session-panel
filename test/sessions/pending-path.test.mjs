// The label of a pending edit request is the file name, also for a Windows path (review finding L11, 2026-12-01):
// the summary split the path on "/" only, so C:\repo\file.mjs showed whole.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pending-path-test-"));
const CLAUDE = path.join(DIR, "claude");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { pendingRequest } = await import("../../src/sessions/pending.mjs");

/**
 * A transcript whose last assistant message asks to edit `file`, with no result yet.
 * @param {string} sid
 * @param {string} file
 */
function pendingEdit(sid, file) {
  const dir = path.join(CLAUDE, "projects", "d--work-demo");
  fs.mkdirSync(dir, { recursive: true });
  const rec = {
    type: "assistant",
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_1", name: "Edit", input: { file_path: file, old_string: "a", new_string: "b" } },
      ],
    },
  };
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${JSON.stringify(rec)}\n`);
}

test("a pending edit on a Windows path is summarized with its file name only", () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000051";
  pendingEdit(sid, "C:\\repo\\src\\file.mjs");
  const p = pendingRequest(sid);
  assert.equal(p?.kind, "edit");
  assert.equal(p?.label, "file.mjs");
  assert.equal(p?.summary, "Editar file.mjs");
});

test("a pending edit on a POSIX path keeps working", () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000052";
  pendingEdit(sid, "/home/me/repo/file.mjs");
  assert.equal(pendingRequest(sid)?.summary, "Editar file.mjs");
});
