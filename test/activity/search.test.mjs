// Transcript search never blocks the server (review finding D3.2, 2026-11-30): it read every transcript synchronously
// and its time limit was only checked after a hit, so a rare word over many large transcripts froze the panel.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "search-test-"));
const CLAUDE = path.join(DIR, "claude");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

/** @param {number} n */
const ID = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
/**
 * @param {string} type
 * @param {string} text
 */
const line = (type, text) =>
  JSON.stringify({
    type,
    timestamp: new Date().toISOString(),
    message: { role: type, content: [{ type: "text", text }] },
  });
const proj = path.join(CLAUDE, "projects", "d--work-demo");
fs.mkdirSync(proj, { recursive: true });
for (let i = 1; i <= 30; i++) {
  const words = i === 7 ? "the zanahoria plan is ready" : "nothing to see here";
  fs.writeFileSync(path.join(proj, `${ID(i)}.jsonl`), `${line("user", words)}\n${line("assistant", "ok")}\n`);
}
// No transcripts folder at all must not throw either.
const { searchTranscripts } = await import("../../src/activity/search.mjs");

test("search finds the one transcript that matches", async () => {
  const r = await searchTranscripts("zanahoria", { days: 1 });
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].session_id, ID(7));
  assert.equal(r.truncated, false);
});

test("search stops at its deadline and says so, even when nothing matched yet", async () => {
  const r = await searchTranscripts("palabra-que-no-existe", { days: 1, deadlineMs: 0 });
  assert.equal(r.truncated, true);
  assert.ok(r.read < r.scanned, `read ${r.read} of ${r.scanned} before stopping`);
});

test("search yields to the event loop between files (the server stays responsive)", async () => {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  await searchTranscripts("palabra-que-no-existe", { days: 1 });
  clearInterval(timer);
  assert.ok(ticks > 0, "other work ran while the search was going");
});
