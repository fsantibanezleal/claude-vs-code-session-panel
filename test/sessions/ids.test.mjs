// Session ids are UUIDs (review finding L1, 2026-12-01): an id taken from a registry file name, its sessionId field or a
// transcript file name was never validated and reached a row as it was.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ids-test-"));
const CLAUDE = path.join(DIR, "claude");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const GOOD = "aaaaaaaa-0000-4000-8000-000000000001";
const UPPER = "BBBBBBBB-0000-4000-8000-000000000002";
fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
const reg = (/** @type {number} */ pid, /** @type {unknown} */ sessionId) =>
  fs.writeFileSync(path.join(CLAUDE, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId, cwd: "D:work" }));
reg(1001, GOOD);
reg(1002, UPPER);
reg(1003, "../../etc/passwd");
reg(1004, "not-a-uuid");
const proj = path.join(CLAUDE, "projects", "d--work-demo");
fs.mkdirSync(proj, { recursive: true });
for (const id of [GOOD, "evil name", "..x"]) fs.writeFileSync(path.join(proj, `${id}.jsonl`), "{}\n");

const { readLiveRegistry } = await import("../../src/sessions/registry.mjs");
const { recentTranscripts } = await import("../../src/sessions/transcript.mjs");

test("the live registry lists only UUID session ids, lower-cased", () => {
  const ids = [...readLiveRegistry().keys()].sort();
  assert.deepEqual(ids, [GOOD, UPPER.toLowerCase()]);
});

test("recentTranscripts drops transcripts whose file name is not a UUID", () => {
  const ids = recentTranscripts(24).map((t) => t.sessionId);
  assert.deepEqual(ids, [GOOD]);
});
