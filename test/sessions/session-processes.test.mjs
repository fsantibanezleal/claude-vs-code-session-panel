// processesOfSession (upstream db69f00 procesosDeSesion): every live process that has one session open, with the same
// liveness as the live registry (PID alive and its creation time), and the fields the panel row carries.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "session-processes-test-"));
const CLAUDE = path.join(DIR, "claude");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { processesOfSession } = await import("../../src/sessions/registry.mjs");
const { classifyRequest, pendingRequest } = await import("../../src/sessions/pending.mjs");
const { sessionRow } = await import("../../src/sessions/collect.mjs");

const SID = "aaaaaaaa-0000-4000-8000-000000000071";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000072";
fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
/**
 * @param {number} pid
 * @param {string} sessionId
 * @param {string} entrypoint
 */
const registry = (pid, sessionId, entrypoint) =>
  fs.writeFileSync(
    path.join(CLAUDE, "sessions", `${pid}.json`),
    JSON.stringify({ pid, sessionId, cwd: DIR, entrypoint, status: "idle", startedAt: Date.now() }),
  );

test("lists every live process of the session, with its entrypoint, and no dead or foreign one", () => {
  registry(process.pid, SID, "claude-vscode");
  registry(process.ppid, SID, "sdk-cli"); // alive too: the parent of the test process
  registry(2_147_483_000, SID, "cli"); // no such process
  registry(process.pid + 100_000, OTHER, "claude-vscode"); // another session
  const found = processesOfSession(SID);
  assert.deepEqual(found.map((p) => p.entrypoint).sort(), ["claude-vscode", "sdk-cli"]);
  assert.ok(found.every((p) => Number.isInteger(p.pid)));
  assert.deepEqual(processesOfSession(OTHER), [], "that one is dead");
  assert.deepEqual(processesOfSession("aaaaaaaa-0000-4000-8000-0000000000ff"), []);
});

test("an unreadable registry folder is an empty list", () => {
  fs.writeFileSync(path.join(CLAUDE, "sessions", "9.json"), "{not json");
  assert.doesNotThrow(() => processesOfSession(SID));
});

test("classifyRequest gives the pendingRequest format for a tool call that waits", () => {
  const cmd = classifyRequest(
    { id: "t1", name: "Bash", input: { command: "echo hi", description: "Say hi" } },
    "2026-12-01T00:00:00Z",
  );
  assert.equal(cmd.kind, "command");
  assert.equal(cmd.id, "t1");
  assert.equal(cmd.at, "2026-12-01T00:00:00Z");
  assert.equal(cmd.summary, "Say hi");
  const plan = classifyRequest({ id: "t2", name: "ExitPlanMode", input: { plan: "do it" } });
  assert.equal(plan.kind, "plan");
  assert.equal(plan.at, null);
  const choice = classifyRequest({
    id: "t3",
    name: "AskUserQuestion",
    input: { questions: [{ question: "¿Color?", options: [{ label: "Rojo" }] }] },
  });
  assert.equal(choice.kind, "choice");
  assert.equal(choice.manual, true);
});

test("pendingRequest still reads the transcript tail through classifyRequest", () => {
  const dir = path.join(CLAUDE, "projects", "d--work-demo");
  fs.mkdirSync(dir, { recursive: true });
  const rec = {
    type: "assistant",
    timestamp: "2026-12-01T00:00:00Z",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_9", name: "Bash", input: { command: "ls" } }],
    },
  };
  fs.writeFileSync(path.join(dir, `${OTHER}.jsonl`), `${JSON.stringify(rec)}\n`);
  const p = pendingRequest(OTHER);
  assert.equal(p?.kind, "command");
  assert.equal(p?.id, "toolu_9");
  assert.equal(p?.at, "2026-12-01T00:00:00Z");
});

test("a session row carries context_tokens, the size of the context at its last call", () => {
  const dir = path.join(CLAUDE, "projects", "d--work-demo");
  const sid = "aaaaaaaa-0000-4000-8000-000000000073";
  const rec = {
    type: "assistant",
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      model: "claude-opus-5-5",
      content: [{ type: "text", text: "hi" }],
      usage: { input_tokens: 10, cache_read_input_tokens: 200_000, cache_creation_input_tokens: 500 },
    },
  };
  const prompt = { type: "user", timestamp: new Date().toISOString(), message: { role: "user", content: "hello" } };
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${JSON.stringify(prompt)}\n${JSON.stringify(rec)}\n`);
  const row = sessionRow(sid);
  assert.equal(row?.context_tokens, 200_510);
});
