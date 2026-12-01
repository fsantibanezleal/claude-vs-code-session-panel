// Caches that grew for the life of the process are capped, and the VS Code state lookup survives a file that goes
// between the existence check and the stat (review finding L9, 2026-12-01).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, mock, test } from "node:test";

const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "caps-test-")));
const ROOT = path.join(DIR, "work");
fs.mkdirSync(ROOT, { recursive: true });
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_WORKSPACE_ROOTS = ROOT;
process.env.APPDATA = path.join(DIR, "appdata");
process.env.PANEL_GITHUB = "0"; // a cited pull request is queued but never fetched
after(() => {
  mock.restoreAll();
  fs.rmSync(DIR, { recursive: true, force: true });
});

const { CACHE_CAP, capMap, setCapped } = await import("../../src/sessions/text.mjs");
const T = await import("../../src/sessions/transcript.mjs");
const W = await import("../../src/sessions/workspace.mjs");
const G = await import("../../src/integrations/git.mjs");
const V = await import("../../src/sessions/vscode-state.mjs");

const OVER = CACHE_CAP + 50;

test("capMap evicts the oldest entries first and setCapped makes a re-set entry the newest", () => {
  /** @type {Map<number, number>} */
  const m = new Map();
  for (let i = 0; i < 5; i++) m.set(i, i);
  capMap(m, 3);
  assert.deepEqual([...m.keys()], [2, 3, 4]);
  setCapped(m, 2, 20, 3); // re-set: now the newest
  setCapped(m, 5, 5, 3); // evicts 3, not 2
  assert.deepEqual([...m.keys()], [4, 2, 5]);
});

/** @param {number} n */
function transcripts(n) {
  const dir = path.join(DIR, "files");
  fs.mkdirSync(dir, { recursive: true });
  return Array.from({ length: n }, (_, i) => {
    const f = path.join(dir, `t${i}.jsonl`);
    fs.writeFileSync(
      f,
      `{"type":"user","timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":"hi ${i}"}}\n`,
    );
    return f;
  });
}
const files = transcripts(OVER);

test("the transcript summary cache stays at its cap", () => {
  for (const f of files) T.summarizeTranscript(f);
  assert.equal(T.cacheSizes().trCache, CACHE_CAP);
});

test("the write-scan cache stays at its cap", () => {
  for (const f of files) T.scanWrites(f);
  assert.equal(T.cacheSizes().writeScan, CACHE_CAP);
});

test("the first-event cache stays at its cap", () => {
  for (const f of files) T.firstEventAt(f);
  assert.equal(T.cacheSizes().firstEvent, CACHE_CAP);
});

test("the git-root and repo caches stay at their cap", () => {
  for (let i = 0; i < OVER; i++) {
    const d = path.join(ROOT, `r${i}`);
    fs.mkdirSync(path.join(d, ".git"), { recursive: true });
    W.gitRootOf(d);
    W.isRepo(ROOT, `r${i}`);
  }
  const sizes = W.cacheSizes();
  assert.equal(sizes.gitRootCache, CACHE_CAP);
  assert.equal(sizes.repoCache, CACHE_CAP);
});

test("the pull request cache stays at its cap", () => {
  /** @type {import("../../src/sessions/transcript.mjs").CitedPr[]} */
  const prs = Array.from({ length: OVER }, (_, i) => ({ provider: "github", repo: "o/r", id: i + 1 }));
  G.gitInfo([{ prs }]);
  assert.equal(G.cacheSizes().prs, CACHE_CAP);
});

test("a state database that goes between the existence check and the stat does not throw", () => {
  mock.method(fs, "existsSync", () => true);
  mock.method(fs, "statSync", () => {
    throw Object.assign(new Error("ENOENT: gone"), { code: "ENOENT" });
  });
  const r = V.readVscodeUnread();
  mock.restoreAll();
  assert.equal(r.available, false);
  assert.equal(r.ids.size, 0);
});
