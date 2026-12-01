// Liveness checks the process creation time, not only the PID (review finding L7, 2026-12-01): Windows reuses PIDs, so a
// registry file left by a dead session could read as alive for as long as some other process held its PID.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "proc-start-test-"));
const CLAUDE = path.join(DIR, "claude");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { createProcStartCheck, procStartCheck, queryProcStarts } = await import("../../src/sessions/proc-start.mjs");
const { readLiveRegistry } = await import("../../src/sessions/registry.mjs");

const MATCH = "134100000000000001";
const OTHER = "134100000000000999";

/** @param {Record<number, string>} table */
function fake(table) {
  /** @type {number[][]} */
  const calls = [];
  let t = 1_000_000;
  const check = createProcStartCheck({
    query: async (pids) => {
      calls.push([...pids]);
      return new Map(pids.filter((p) => p in table).map((p) => [p, /** @type {string} */ (table[p])]));
    },
    now: () => t,
    ttlMs: 300_000,
    enabled: true,
  });
  return { check, calls, advance: (/** @type {number} */ ms) => (t += ms) };
}

test("an unknown pair is alive before its check, then a mismatch is dead and a match alive", async () => {
  const { check, calls } = fake({ 10: MATCH, 11: MATCH });
  assert.equal(check.verdict(10, MATCH), true);
  assert.equal(check.verdict(11, OTHER), true);
  await check.settled();
  assert.equal(check.verdict(10, MATCH), true);
  assert.equal(check.verdict(11, OTHER), false);
  assert.equal(calls.length, 1, "one batched query for both pids");
  assert.deepEqual(calls[0]?.sort(), [10, 11]);
});

test("a registry entry rewritten for a new process on the same pid is alive at once, then checked again", async () => {
  // The cached creation time described the process that held the pid before; a new Claude Code process that got the
  // same pid writes a new procStart, and must not read as closed until the cached answer expires.
  /** @type {Record<number, string>} */
  const table = { 20: MATCH };
  const { check, calls } = fake(table);
  check.verdict(20, MATCH);
  await check.settled();
  assert.equal(check.verdict(20, MATCH), true);
  table[20] = OTHER; // the old process ended; a new one holds pid 20 and its registry file says OTHER
  assert.equal(check.verdict(20, OTHER), true, "a procStart not checked yet is not judged by another's answer");
  await check.settled();
  assert.equal(check.verdict(20, OTHER), true);
  assert.equal(check.verdict(20, MATCH), true, "the stale entry is asked again rather than judged dead at once");
  await check.settled();
  assert.equal(check.verdict(20, MATCH), false, "and is dead once its own check is in");
  assert.equal(calls.length, 3);
});

test("a pid with no process is dead after the check", async () => {
  const { check } = fake({});
  check.verdict(12, MATCH);
  await check.settled();
  assert.equal(check.verdict(12, MATCH), false);
});

test("no procStart means no check", async () => {
  const { check, calls } = fake({});
  assert.equal(check.verdict(13, undefined), true);
  await check.settled();
  assert.equal(calls.length, 0);
});

test("a failing query keeps today's behavior and is not retried before the ttl", async () => {
  let n = 0;
  const check = createProcStartCheck({
    query: async () => {
      n++;
      throw new Error("no powershell");
    },
    now: () => 1,
    ttlMs: 300_000,
    enabled: true,
  });
  check.verdict(14, MATCH);
  await check.settled();
  assert.equal(check.verdict(14, MATCH), true);
  await check.settled();
  assert.equal(n, 1);
});

test("an expired check is asked again", async () => {
  const { check, calls, advance } = fake({ 15: MATCH });
  check.verdict(15, MATCH);
  await check.settled();
  advance(300_001);
  check.verdict(15, MATCH);
  await check.settled();
  assert.equal(calls.length, 2);
});

test("not Windows: always alive, never queried", async () => {
  /** @type {number[][]} */
  const calls = [];
  const check = createProcStartCheck({
    query: async (p) => {
      calls.push(p);
      return new Map();
    },
    now: () => 1,
    ttlMs: 1,
    enabled: false,
  });
  assert.equal(check.verdict(16, MATCH), true);
  await check.settled();
  assert.equal(calls.length, 0);
});

test("the real query returns this process's creation time as an 18-digit string", {
  skip: process.platform !== "win32",
}, async () => {
  const got = await queryProcStarts([process.pid]);
  assert.match(got.get(process.pid) ?? "", /^\d{18}$/);
});

test("readLiveRegistry: a registry file without procStart keeps the plain PID check", async () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000041";
  fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
  fs.writeFileSync(
    path.join(CLAUDE, "sessions", `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: sid, cwd: "D:\\work" }),
  );
  assert.equal(readLiveRegistry().get(sid)?.alive, true);
  await procStartCheck.settled();
  assert.equal(readLiveRegistry().get(sid)?.alive, true);
});

test("readLiveRegistry: a procStart that is not the process's marks the session dead after the check", {
  skip: process.platform !== "win32",
}, async () => {
  const sid = "aaaaaaaa-0000-4000-8000-000000000042";
  const dir = path.join(CLAUDE, "sessions");
  fs.mkdirSync(dir, { recursive: true });
  // The raw text carries a value beyond 2^53: it is read as a string, never through JSON.parse.
  fs.writeFileSync(
    path.join(dir, `${process.pid}.json`),
    `{"pid":${process.pid},"sessionId":"${sid}","cwd":"D:\\\\work","procStart":${OTHER}}`,
  );
  assert.equal(readLiveRegistry().get(sid)?.alive, true, "not checked yet");
  await procStartCheck.settled();
  assert.equal(readLiveRegistry().get(sid)?.alive, false);
  const real = (await queryProcStarts([process.pid])).get(process.pid);
  assert.ok(real);
  fs.writeFileSync(
    path.join(dir, `${process.pid}.json`),
    `{"pid":${process.pid},"sessionId":"${sid}","procStart":${real}}`,
  );
  readLiveRegistry();
  await procStartCheck.settled();
  assert.equal(readLiveRegistry().get(sid)?.alive, true);
});
