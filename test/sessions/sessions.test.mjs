// Sessions layer: live registry, session rows and states, detail, pending request, asset filter and servable check.
// Runs on a temporary Claude home (never the real ~/.claude); config is read at import, so env is set first.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-sessions-"));
const CLAUDE = path.join(TMP, "claude");
const WORK_ROOT = path.join(TMP, "work");
const WORK = path.join(WORK_ROOT, "repo-a");
fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
fs.mkdirSync(path.join(WORK, ".git"), { recursive: true });
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.PANEL_CONFIG = path.join(TMP, "no-config.json"); // missing file: defaults
process.env.PANEL_DATA_DIR = path.join(TMP, "data");
process.env.PANEL_WORKSPACE_ROOTS = WORK_ROOT;
process.env.APPDATA = path.join(TMP, "appdata"); // keeps the VS Code state lookup off the real profile
delete process.env.PANEL_ADO_ORG;
delete process.env.ADO_ORG_URL;

const S = await import("../../src/sessions/index.mjs");
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const SLUG = path.resolve(WORK).replace(/[^A-Za-z0-9]/g, "-");
const ids = {
  perm: "00000000-0000-4000-8000-000000000001",
  busy: "00000000-0000-4000-8000-000000000002",
  idle: "00000000-0000-4000-8000-000000000003",
  detail: "00000000-0000-4000-8000-000000000004",
  bash: "00000000-0000-4000-8000-000000000005",
  ask: "00000000-0000-4000-8000-000000000006",
  done: "00000000-0000-4000-8000-000000000007",
  gone: "00000000-0000-4000-8000-000000000008",
};
const now = Date.now();
const at = (/** @type {number} */ agoMs) => new Date(now - agoMs).toISOString();

/** One live registry file for this process's pid (tests run in sequence, so each rewrites it). */
/**
 * @param {string} sessionId
 * @param {Record<string, unknown>} [extra]
 */
function setLive(sessionId, extra = {}) {
  const file = path.join(CLAUDE, "sessions", `${process.pid}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      pid: process.pid,
      sessionId,
      cwd: WORK,
      startedAt: now - 120_000,
      kind: "interactive",
      entrypoint: "claude-vscode",
      name: "Fixture",
      status: "idle",
      statusUpdatedAt: now,
      updatedAt: now,
      ...extra,
    }),
  );
}

/**
 * @param {string} sessionId
 * @param {Record<string, unknown>[]} records
 */
function writeTranscript(sessionId, records) {
  const dir = path.join(CLAUDE, "projects", SLUG);
  fs.mkdirSync(dir, { recursive: true });
  const base = { sessionId, cwd: WORK, isSidechain: false };
  const lines = records.map((r, i) => ({ ...base, uuid: `u-${sessionId.slice(-3)}-${i}`, ...r }));
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
}

const userMsg = (/** @type {string} */ text, /** @type {number} */ agoMs) => ({
  type: "user",
  timestamp: at(agoMs),
  message: { role: "user", content: text },
});
const assistantText = (/** @type {string} */ text, /** @type {number} */ agoMs) => ({
  type: "assistant",
  timestamp: at(agoMs),
  message: { role: "assistant", model: "claude-fixture", content: [{ type: "text", text }] },
});
const assistantTool = (
  /** @type {string} */ name,
  /** @type {Record<string, unknown>} */ input,
  /** @type {string} */ id,
  /** @type {number} */ agoMs,
) => ({
  type: "assistant",
  timestamp: at(agoMs),
  message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
});
const toolResult = (/** @type {string} */ id, /** @type {number} */ agoMs) => ({
  type: "user",
  timestamp: at(agoMs),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] },
});

const rowOf = (/** @type {string} */ id) => {
  const row = S.collectSessions({ only: [id], includeArchived: true }).sessions[0];
  assert.ok(row, `no row for ${id}`);
  return row;
};

test("readLiveRegistry: alive and dead pid, and never opens a *.key file", () => {
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid; // finished child: its pid is no longer alive
  setLive(ids.idle);
  fs.writeFileSync(
    path.join(CLAUDE, "sessions", `${dead}.json`),
    JSON.stringify({ pid: dead, sessionId: ids.gone, cwd: WORK, status: "idle" }),
  );
  fs.writeFileSync(
    path.join(CLAUDE, "sessions", "4242.key"),
    JSON.stringify({ sessionId: ids.done, token: "not-a-real-token" }),
  );
  fs.writeFileSync(path.join(CLAUDE, "sessions", `${process.pid}.json.key`), "{}");
  /** @type {string[]} */
  const opened = [];
  const realRead = fs.readFileSync;
  fs.readFileSync = /** @type {typeof fs.readFileSync} */ (
    function patched(p, ...rest) {
      opened.push(String(p));
      return Reflect.apply(realRead, fs, [p, ...rest]);
    }
  );
  let reg;
  try {
    reg = S.readLiveRegistry();
  } finally {
    fs.readFileSync = realRead;
  }
  assert.equal(reg.get(ids.idle)?.alive, true);
  assert.equal(reg.get(ids.idle)?.pid, process.pid);
  assert.equal(reg.get(ids.gone)?.alive, false);
  assert.equal(reg.has(ids.done), false, "the .key file is ignored");
  assert.ok(opened.length >= 2 && opened.every((p) => !/\.key$/i.test(p)), "no *.key file was read");
  fs.rmSync(path.join(CLAUDE, "sessions", `${dead}.json`));
});

test("collectSessions: a permission prompt (waiting + waitingFor) is necesita_input", () => {
  writeTranscript(ids.perm, [userMsg("Fix the build", 60_000), assistantText("Working on it.", 50_000)]);
  setLive(ids.perm, { status: "waiting", waitingFor: "permission prompt" });
  const row = rowOf(ids.perm);
  assert.equal(row.state, "necesita_input");
  assert.equal(row.needs_input_detail, "Pide permiso para ejecutar una herramienta");
  assert.equal(row.session_id, ids.perm);
  assert.equal(row.pid, process.pid);
  assert.equal(row.cwd, WORK);
  assert.equal(row.workspace, "repo-a");
  assert.match(row.open_url, /^vscode:\/\/anthropic\.claude-code\/open\?session=/);
});

test("collectSessions: busy is trabajando, idle after an assistant reply is esperando", () => {
  writeTranscript(ids.busy, [userMsg("Refactor the parser", 60_000)]);
  setLive(ids.busy, { status: "busy" });
  assert.equal(rowOf(ids.busy).state, "trabajando");

  writeTranscript(ids.idle, [userMsg("Describe the repo", 90_000), assistantText("It holds one README file.", 80_000)]);
  setLive(ids.idle, { status: "idle" });
  const row = rowOf(ids.idle);
  assert.equal(row.state, "esperando");
  assert.equal(row.first_prompt, "Describe the repo");
  assert.equal(row.last_response, "It holds one README file.");
  assert.equal(row.model, "claude-fixture");
  assert.equal(row.asks_question, false);
});

test("collectSessions: a closed session with a transcript is cerrada; list is sorted and counted", () => {
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  writeTranscript(ids.gone, [userMsg("Old question", 3_600_000), assistantText("Old answer.", 3_500_000)]);
  setLive(ids.idle, { status: "idle" });
  fs.writeFileSync(
    path.join(CLAUDE, "sessions", `${dead}.json`),
    JSON.stringify({ pid: dead, sessionId: ids.gone, cwd: WORK, status: "idle" }),
  );
  try {
    const list = S.collectSessions({ only: [ids.gone, ids.idle], includeArchived: true });
    const byId = Object.fromEntries(list.sessions.map((s) => [s.session_id, s]));
    assert.equal(byId[ids.gone].state, "cerrada");
    assert.equal(byId[ids.gone].pid, null);
    assert.equal(list.sessions[0].session_id, ids.idle, "live sessions sort before closed ones");
    assert.equal(list.unread_source, false);
  } finally {
    fs.rmSync(path.join(CLAUDE, "sessions", `${dead}.json`));
  }
});

test("sessionRow: validates the id and returns the same row shape", () => {
  setLive(ids.idle);
  assert.throws(() => S.sessionRow("../x"), /session_id/);
  assert.equal(S.sessionRow(ids.idle)?.session_id, ids.idle);
  assert.equal(S.sessionRow("00000000-0000-4000-8000-0000000000ff"), null);
});

test("sessionDetail: turns carry prompt, last reply and tool count", () => {
  writeTranscript(ids.detail, [
    userMsg("First request", 300_000),
    assistantTool("Bash", { command: "npm test", description: "Run tests" }, "toolu_d1", 290_000),
    toolResult("toolu_d1", 280_000),
    assistantText("Tests pass.", 270_000),
    userMsg("Second request", 200_000),
    assistantText("Done with the second.", 190_000),
  ]);
  setLive(ids.detail);
  const d = S.sessionDetail(ids.detail);
  assert.equal(d.session_id, ids.detail);
  assert.equal(d.turns.length, 2);
  assert.equal(d.turns[0].prompt, "First request");
  assert.equal(d.turns[0].reply, "Tests pass.");
  assert.equal(d.turns[0].tool_count, 1);
  assert.deepEqual(d.turns[0].tools, [{ tool: "Bash", label: "Run tests" }]);
  assert.equal(d.turns[1].reply, "Done with the second.");
  assert.equal(S.sessionDetail(ids.detail, { maxTurns: 1 }).turns.length, 1);
  assert.deepEqual(S.sessionDetail("00000000-0000-4000-8000-0000000000ff").turns, []);
  assert.throws(() => S.sessionDetail("nope"), /session_id/);
});

test("pendingRequest: trailing Bash tool_use without a result is a command", () => {
  writeTranscript(ids.bash, [
    userMsg("Run the tests", 60_000),
    assistantTool("Bash", { command: "npm test", description: "Run the test suite" }, "toolu_b1", 50_000),
  ]);
  setLive(ids.bash, { status: "waiting", waitingFor: "permission prompt" });
  const p = S.pendingRequest(ids.bash);
  assert.ok(p);
  assert.equal(p.kind, "command");
  assert.equal(p.tool, "Bash");
  assert.equal(p.manual, false);
  assert.equal(p.summary, "Run the test suite");
  assert.ok("detail" in p);
  assert.deepEqual(p.detail && "command" in p.detail ? p.detail.command : undefined, "npm test");
  assert.equal(p.id, "toolu_b1");
});

test("pendingRequest: AskUserQuestion is a manual choice; a resolved tool_use is null", () => {
  writeTranscript(ids.ask, [
    userMsg("Pick a colour", 60_000),
    assistantTool(
      "AskUserQuestion",
      {
        questions: [
          {
            question: "Which colour?",
            header: "Colour",
            multiSelect: false,
            options: [
              { label: "Red", description: "warm" },
              { label: "Blue", description: "cool" },
            ],
          },
        ],
      },
      "toolu_a1",
      50_000,
    ),
  ]);
  setLive(ids.ask, { status: "waiting", waitingFor: "permission prompt" });
  const p = S.pendingRequest(ids.ask);
  assert.ok(p);
  assert.equal(p.kind, "choice");
  assert.equal(p.manual, true);
  assert.equal(p.summary, "Which colour?");
  assert.ok("questions" in p);
  assert.deepEqual(
    p.questions?.[0]?.options.map((o) => o.label),
    ["Red", "Blue"],
  );

  writeTranscript(ids.done, [
    userMsg("Run it", 60_000),
    assistantTool("Bash", { command: "ls" }, "toolu_c1", 50_000),
    toolResult("toolu_c1", 40_000),
  ]);
  setLive(ids.done);
  assert.equal(S.pendingRequest(ids.done), null);
  assert.equal(S.pendingRequest("00000000-0000-4000-8000-0000000000ff"), null);
});

test("SECRET_RE: blocks secret-looking names, allows ordinary documents", () => {
  for (const f of [
    ".env",
    ".env.local",
    "C:\\x\\token.json",
    "cfg/x.pem",
    "a/b/id.key",
    "my-password.txt",
    "app/credentials.yml",
    "api/appsettings.Production.json",
    "fn/local.settings.json",
    ".claude/settings.local.json",
    "home/.npmrc",
    "C:\\u\\.ssh\\id_ed25519",
    "ops/kubeconfig-prod",
    "deploy/secrets/db.json",
    "svc/api_key.txt",
  ]) {
    assert.equal(S.SECRET_RE.test(f), true, f);
  }
  for (const f of [
    "report.md",
    "C:\\x\\notes\\plan.html",
    "docs/diagram.svg",
    "docs/settings.md",
    "notes/keynote-plan.md",
  ])
    assert.equal(S.SECRET_RE.test(f), false, f);
  assert.equal(S.ASSET_TYPES.md, "markdown");
});

test("assets and resolveServable: only a file a session produced, inside a workspace root", () => {
  const report = path.join(WORK, "report.md");
  fs.writeFileSync(report, "# Report\n");
  const stray = path.join(WORK, "other.md");
  fs.writeFileSync(stray, "# Not produced by any session\n");
  fs.writeFileSync(path.join(WORK, ".env"), "SECRET=1\n");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "panel-outside-"));
  const outsideFile = path.join(outside, "note.md");
  fs.writeFileSync(outsideFile, "# Outside every root\n");
  try {
    const id = "00000000-0000-4000-8000-000000000009";
    writeTranscript(id, [
      userMsg("Write the report", 60_000),
      assistantText(
        `Done: [the report](report.md), also \`.env\` and [elsewhere](${outsideFile.replace(/\\/g, "/")}).`,
        50_000,
      ),
    ]);
    setLive(id);
    const row = rowOf(id);
    const names = row.assets.map((a) => a.name);
    assert.ok(names.includes("report.md"), "mentioned existing file becomes an asset");
    assert.ok(!names.includes(".env"), "secret-looking file never listed");
    assert.equal(row.assets.find((a) => a.name === "report.md")?.servable, true);
    assert.equal(
      row.assets.find((a) => a.name === "note.md")?.servable,
      false,
      "outside the roots: listed, not servable",
    );

    assert.equal(S.resolveServable(report, [row]), fs.realpathSync(report));
    assert.equal(S.resolveServable(stray, [row]), null, "no session created it");
    assert.equal(S.resolveServable(report, []), null, "no sessions at all");
    assert.equal(
      S.resolveServable(path.join(WORK, ".env"), [{ assets: [{ path: path.join(WORK, ".env"), type: "datos" }] }]),
      null,
      "secret",
    );
    assert.equal(
      S.resolveServable(outsideFile, [{ assets: [{ path: outsideFile, type: "markdown" }] }]),
      null,
      "outside the workspace roots",
    );
    assert.equal(S.resolveServable(path.join(WORK, "missing.md"), [row]), null);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("small helpers: clip, ago, openUrl, NOTE_KINDS, setSessionMeta", () => {
  assert.equal(S.clip("a  b\n c", 100), "a b c");
  assert.equal(S.clip("x".repeat(20), 10), `${"x".repeat(9)}…`);
  assert.equal(S.clip(""), "");
  assert.equal(S.clip(null), null);
  assert.equal(S.ago(null), "—");
  assert.equal(S.ago(new Date(Date.now() - 30_000).toISOString()), "30s");
  assert.equal(S.openUrl("a b"), "vscode://anthropic.claude-code/open?session=a%20b");
  assert.deepEqual(S.NOTE_KINDS, ["bloqueo", "validacion", "listo", "info"]);
  const m = S.setSessionMeta(ids.idle, { pinned: true, note: "hello", note_kind: "listo" });
  assert.ok(m);
  assert.equal(m.pinned, 1);
  assert.equal(m.note, "hello");
  assert.equal(m.note_kind, "listo");
  assert.equal(S.setSessionMeta(ids.idle, { note_kind: "bogus" })?.note_kind, null);
  assert.throws(() => S.setSessionMeta("bad", {}), /session_id/);
  const row = rowOf(ids.idle);
  assert.equal(row.pinned, true);
  assert.equal(row.note, "hello");
});

test("module contract: summarizeTranscript is cached per file and dailySummary groups today's sessions", () => {
  const file = path.join(CLAUDE, "projects", SLUG, `${ids.idle}.jsonl`);
  const a = S.summarizeTranscript(file);
  assert.equal(S.summarizeTranscript(file), a, "same object while the file is unchanged");
  assert.equal(S.summarizeTranscript(path.join(TMP, "missing.jsonl")), null);
  const day = S.dailySummary();
  assert.equal(typeof day.total, "number");
  assert.match(day.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Array.isArray(day.groups));
});
