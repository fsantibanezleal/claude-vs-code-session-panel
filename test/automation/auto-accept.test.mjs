// Auto-accept state machine (src/automation/auto-accept.mjs createAutoAccepter): injected registry, flags, clock and
// approver; nothing touches VS Code. Config is read at import, so the environment is isolated first.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "auto-accept-test-"));
process.env.PANEL_CONFIG = path.join(tmp, "missing.json");
process.env.PANEL_DATA_DIR = path.join(tmp, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { createAutoAccepter, isPermissionWait, MAX_ATTEMPTS } = await import("../../src/automation/auto-accept.mjs");

const SID = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "bbbbbbbb-0000-4000-8000-000000000002";
const waiting = (at = "2026-12-01T10:00:00.000Z") => ({
  alive: true,
  entrypoint: "claude-vscode",
  status: "waiting",
  waiting_for: "permission prompt",
  status_at: at,
  cwd: "d:/work/api",
});

/**
 * @param {{ registry?: Map<string, object>, flags?: { all: boolean, sessions: Set<string> },
 *   results?: Array<{ ok: boolean, reason?: string, verified?: boolean, via?: string }>,
 *   classify?: (sid: string) => string | null }} [opts]
 */
function harness({
  registry,
  flags = { all: false, sessions: new Set([SID]) },
  results = [],
  classify = () => "command",
} = {}) {
  const clock = { t: 1_000_000 };
  const reg = { map: registry ?? new Map([[SID, waiting()]]) };
  /** @type {{ sid: string, at: string | null | undefined }[]} */
  const calls = [];
  const acc = createAutoAccepter({
    readRegistry: () => reg.map,
    readFlags: () => flags,
    approve: async (sid, live) => {
      calls.push({ sid, at: live.status_at });
      return results.shift() ?? { ok: true, verified: true, via: "tab" };
    },
    classify,
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    verifyMs: 1000,
  });
  return { acc, calls, clock, reg };
}

test("isPermissionWait: only a live VS Code chat waiting on a permission prompt", () => {
  assert.ok(isPermissionWait(waiting()));
  assert.ok(!isPermissionWait({ ...waiting(), status: "busy" }));
  assert.ok(!isPermissionWait({ ...waiting(), waiting_for: "user input" }));
  assert.ok(!isPermissionWait({ ...waiting(), entrypoint: "cli" }));
  assert.ok(!isPermissionWait({ ...waiting(), alive: false }));
  assert.ok(!isPermissionWait(null));
});

test("a flagged session waiting on a permission is approved once, with no second click on later ticks", async () => {
  const h = harness();
  await h.acc.tick();
  await h.acc.tick();
  await h.acc.tick();
  assert.equal(h.calls.length, 1);
  assert.equal(h.acc.events()[0].status, "approved");
  assert.equal(h.acc.events()[0].reason, "tab");
});

test("sessions that are not switched on are never approved; the global switch covers every VS Code chat", async () => {
  const reg = new Map([
    [SID, waiting()],
    [OTHER, waiting()],
  ]);
  const off = harness({ registry: reg, flags: { all: false, sessions: new Set([SID]) } });
  await off.acc.tick();
  assert.deepEqual(
    off.calls.map((c) => c.sid),
    [SID],
  );
  const all = harness({ registry: new Map(reg), flags: { all: true, sessions: new Set() } });
  await all.acc.tick();
  assert.deepEqual(all.calls.map((c) => c.sid).sort(), [SID, OTHER].sort());
  const none = harness({ flags: { all: false, sessions: new Set() } });
  await none.acc.tick();
  assert.equal(none.calls.length, 0);
});

test("a question with options is skipped, never answered", async () => {
  const h = harness({ classify: () => "choice" });
  await h.acc.tick();
  await h.acc.tick();
  assert.equal(h.calls.length, 0);
  assert.equal(h.acc.events()[0].status, "skipped");
  assert.equal(h.acc.events()[0].reason, "question");
});

test("failures retry with backoff and stop after MAX_ATTEMPTS with the last reason", async () => {
  const fail = { ok: false, reason: "no_dialog" };
  const h = harness({ results: Array.from({ length: 10 }, () => ({ ...fail })) });
  await h.acc.tick();
  assert.equal(h.calls.length, 1);
  assert.equal(h.acc.events()[0].status, "retrying");
  await h.acc.tick();
  assert.equal(h.calls.length, 1, "no new attempt before the backoff");
  for (let i = 0; i < 10; i++) {
    h.clock.t += 10_000;
    await h.acc.tick();
  }
  assert.equal(h.calls.length, MAX_ATTEMPTS);
  assert.equal(h.acc.events()[0].status, "failed");
  assert.equal(h.acc.events()[0].reason, "no_dialog");
});

test("a click that did not report verification counts when the registry leaves that waiting period", async () => {
  const h = harness({ results: [{ ok: true, verified: false, via: "tab" }] });
  const orig = h.acc;
  // The session turns busy right after the click.
  const approveTick = orig.tick();
  h.reg.map = new Map([[SID, { ...waiting(), status: "busy" }]]);
  await approveTick;
  assert.equal(h.acc.events()[0].status, "approved");
});

test("a new waiting period (new statusUpdatedAt) is a new prompt and is approved again", async () => {
  const h = harness();
  await h.acc.tick();
  h.reg.map = new Map([[SID, waiting("2026-12-01T10:05:00.000Z")]]);
  await h.acc.tick();
  assert.deepEqual(
    h.calls.map((c) => c.at),
    ["2026-12-01T10:00:00.000Z", "2026-12-01T10:05:00.000Z"],
  );
});

test("a prompt answered elsewhere after a failed attempt is recorded as resolved and not retried", async () => {
  const h = harness({ results: [{ ok: false, reason: "no_dialog" }] });
  await h.acc.tick();
  h.reg.map = new Map([[SID, { ...waiting(), status: "busy" }]]);
  h.clock.t += 60_000;
  await h.acc.tick();
  assert.equal(h.calls.length, 1);
  assert.equal(h.acc.events()[0].status, "resolved");
});

test("overlapping ticks never approve twice", async () => {
  const h = harness();
  await Promise.all([h.acc.tick(), h.acc.tick(), h.acc.tick()]);
  assert.equal(h.calls.length, 1);
});

test("an approver that throws is a failed attempt, not a crash", async () => {
  const h = harness();
  const acc = createAutoAccepter({
    readRegistry: () => h.reg.map,
    readFlags: () => ({ all: true, sessions: new Set() }),
    approve: async () => {
      throw new Error("boom");
    },
    now: () => h.clock.t,
    sleep: async (ms) => {
      h.clock.t += ms;
    },
    verifyMs: 10,
  });
  await acc.tick();
  assert.equal(acc.events()[0].status, "retrying");
  assert.equal(acc.events()[0].reason, "error");
});
