// A multi-byte character cut at an 8 MB chunk edge is decoded whole (review finding L10, 2026-12-01), and the scan
// cache stays at its cap (finding L9). scanEvents keeps no prompt text, so the probe is the model name of a response,
// which it does keep.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scan-utf8-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { scanEvents, scanCacheSize, SCAN_CAP } = await import("../../src/activity/activity.mjs");
const CHUNK = 8 * 1048576;
const HEAD = '{"type":"assistant","timestamp":"2026-01-01T00:00:00.000Z","message":{"id":"msg_x1","model":"claude-';
const TAIL = 'n-5","usage":{"input_tokens":1,"output_tokens":2}}}\n';

/**
 * A transcript whose second line has "ñ" (2 bytes) starting at the last byte before the 8 MB edge.
 * @param {string} name
 * @param {{ split?: number }} [opts] cut the file after the first byte of the character (the file is written in two steps)
 */
function straddling(name, opts = {}) {
  const file = path.join(DIR, name);
  const headBytes = Buffer.byteLength(HEAD);
  const padLen = CHUNK - 1 - headBytes - 1; // first line + "\n" + HEAD end at CHUNK - 1
  const first = `${'{"type":"x","pad":"'.padEnd(padLen - 2, "a")}"}\n`;
  const all = Buffer.from(`${first}${HEAD}ñ${TAIL}`, "utf8");
  assert.equal(all[CHUNK - 1], 0xc3, "the character's lead byte is the last byte of the first chunk");
  if (opts.split) {
    fs.writeFileSync(file, all.subarray(0, opts.split));
    return { file, all };
  }
  fs.writeFileSync(file, all);
  return { file, all };
}

test("a character cut at the chunk edge is decoded whole", () => {
  const { file } = straddling("edge.jsonl");
  const st = scanEvents(file);
  assert.equal(st?.msgs.get("msg_x1")?.model, "claude-ñn-5");
});

test("a character cut where the file ends is completed when the file grows", () => {
  const { file, all } = straddling("grow.jsonl", { split: CHUNK });
  assert.equal(scanEvents(file)?.msgs.size, 0, "the line is incomplete");
  fs.appendFileSync(file, all.subarray(CHUNK));
  assert.equal(scanEvents(file)?.msgs.get("msg_x1")?.model, "claude-ñn-5");
});

test("the scan cache stays at its cap", () => {
  const line = '{"type":"assistant","timestamp":"2026-01-01T00:00:00.000Z","message":{"id":"msg_a","model":"m"}}\n';
  for (let i = 0; i < SCAN_CAP + 20; i++) {
    const f = path.join(DIR, `c${i}.jsonl`);
    fs.writeFileSync(f, line);
    scanEvents(f);
  }
  assert.equal(scanCacheSize(), SCAN_CAP);
});
