// scanWrites decodes each chunk on character boundaries (review finding L10, 2026-12-01): a chunk start inside a
// multi-byte character skips its continuation bytes, and a chunk end inside one stops before the character.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "write-utf8-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { utf8Window } = await import("../../src/sessions/text.mjs");
const { scanWrites } = await import("../../src/sessions/transcript.mjs");

const CHUNK = 8 * 1048576;
const buf = Buffer.from("a\u00f1b\u20acc\u{1F600}d", "utf8"); // 1 + 2 + 1 + 3 + 1 + 4 + 1 bytes

test("utf8Window drops continuation bytes at the start and an incomplete character at the end", () => {
  assert.equal(utf8Window(buf, { first: true, last: true }), "a\u00f1b\u20acc\u{1F600}d");
  // bytes 2.. start inside the n-tilde (offset 1 is its lead byte, 2 its continuation)
  assert.equal(utf8Window(buf.subarray(2), { first: false, last: true }), "b\u20acc\u{1F600}d");
  // cut after the lead byte of the euro sign (offset 4) and after two bytes of the emoji
  assert.equal(utf8Window(buf.subarray(0, 5), { first: true, last: false }), "a\u00f1b");
  assert.equal(utf8Window(buf.subarray(0, 11), { first: true, last: false }), "a\u00f1b\u20acc");
  // the last chunk of a file ends where the file ends: nothing is dropped
  assert.equal(utf8Window(buf.subarray(0, 5), { first: true, last: true }).length, 4);
});

test("a path whose multi-byte character is cut by the 8 MB chunk edge is recorded exactly", () => {
  const file = path.join(DIR, "t.jsonl");
  const rec = (/** @type {string} */ p) =>
    `{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"${p}","content":"x"}}]}}
`;
  const want = "C:/work/ñandú/informe-final.md";
  const line = rec(want);
  const prefix = Buffer.byteLength(line.slice(0, line.indexOf("ñ")));
  const padLen = CHUNK - 1 - prefix; // the lead byte of the first n-tilde is the last byte of the first chunk
  const pad = `${'{"type":"x","pad":"'.padEnd(padLen - 3, "a")}"}
`;
  const all = Buffer.from(pad + line + rec("/z/y/after.md"), "utf8");
  assert.equal(all[CHUNK - 1], 0xc3);
  fs.writeFileSync(file, all);
  const got = scanWrites(file).map((w) => w.path);
  assert.deepEqual(got.sort(), ["z:/y/after.md", want].sort());
});
