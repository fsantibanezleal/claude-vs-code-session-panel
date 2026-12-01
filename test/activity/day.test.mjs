// The Day view covers any day, however old (review finding D3.6, 2026-11-30): it collected only the sessions of the
// last 168 hours, so a day further back showed no sessions, tokens or cost, with no warning.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "day-test-"));
const CLAUDE = path.join(DIR, "claude");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const OLD = "aaaaaaaa-0000-4000-8000-000000000020";
const NEW = "aaaaaaaa-0000-4000-8000-000000000021";
const LATE = "aaaaaaaa-0000-4000-8000-000000000022";
const proj = path.join(CLAUDE, "projects", "d--work-demo");
fs.mkdirSync(proj, { recursive: true });

/** @param {Date} d */
const dayOf = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/**
 * A two-record exchange (one prompt, one reply with usage) at `at`, written with that modification time.
 * @param {string} id
 * @param {Date} at
 * @param {string} msg
 */
function transcript(id, at, msg) {
  const user = {
    type: "user",
    timestamp: at.toISOString(),
    cwd: "D:\\work\\demo",
    sessionId: id,
    message: { role: "user", content: `please review the plan ${id.slice(-2)}` },
  };
  const reply = {
    type: "assistant",
    timestamp: new Date(at.getTime() + 5 * 60e3).toISOString(),
    sessionId: id,
    message: {
      id: msg,
      model: "claude-opus-5-5",
      role: "assistant",
      content: [{ type: "text", text: "done" }],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  };
  const file = path.join(proj, `${id}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify(user)}\n${JSON.stringify(reply)}\n`);
  const mtime = new Date(at.getTime() + 5 * 60e3);
  fs.utimesSync(file, mtime, mtime);
  return file;
}

const oldAt = new Date();
oldAt.setDate(oldAt.getDate() - 20);
oldAt.setHours(10, 0, 0, 0);
const OLD_DAY = dayOf(oldAt);
transcript(OLD, oldAt, "msg_old");
const todayAt = new Date();
todayAt.setHours(0, 30, 0, 0);
transcript(NEW, todayAt, "msg_new");
// Started after the old day ended: never part of it.
const lateAt = new Date(oldAt);
lateAt.setDate(lateAt.getDate() + 2);
const lateFile = transcript(LATE, lateAt, "msg_late");

const { dayActivity } = await import("../../src/activity/activity.mjs");
const { firstEventAt } = await import("../../src/sessions/transcript.mjs");

test("a day 20 days back lists the session that worked that day, with its tokens", () => {
  const d = dayActivity(OLD_DAY);
  assert.equal(d.day, OLD_DAY);
  assert.deepEqual(
    d.sessions.map((s) => s.session_id),
    [OLD],
  );
  assert.equal(d.sessions[0].prompts, 1);
  assert.equal(d.sessions[0].tokens.in, 10);
  assert.equal(d.total.prompts, 1);
});

test("today lists only today's session", () => {
  const d = dayActivity(undefined);
  assert.deepEqual(
    d.sessions.map((s) => s.session_id),
    [NEW],
  );
});

test("firstEventAt reads the earliest timestamp from the head of a transcript", () => {
  assert.equal(firstEventAt(lateFile), lateAt.getTime());
  assert.equal(firstEventAt(path.join(proj, "missing.jsonl")), null);
});
