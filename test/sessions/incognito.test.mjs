// Incognito chats (upstream 4cac045, fcb73e8): the mark on a row, which sessions are due for deletion, and the
// deletion itself. The deletion is the one part of the panel that removes files it did not write, so every rule that
// limits it has a test: only an incognito session that is closed and not panel-owned, only a valid id, only inside the
// folders Claude Code and the panel use, never through a link, history.jsonl rewritten through a temporary file.
// Everything runs on temporary folders; the real ~/.claude is never touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "incognito-test-"));
const HOME = path.join(DIR, "claude");
const ATT = path.join(DIR, "attachments");
const OUTSIDE = path.join(DIR, "outside");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.PANEL_ATTACHMENTS_DIR = ATT;
process.env.CLAUDE_CONFIG_DIR = HOME;
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(OUTSIDE, { recursive: true });
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const I = await import("../../src/sessions/incognito.mjs");
const { collectSessions, openSessionsDb, setSessionMeta } = await import("../../src/sessions/index.mjs");
const { PERMISOS_SQL } = await import("../../src/automation/permissions.mjs");

/** Ids built at run time: eight equal characters. @param {string | number} n */
const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const notOwned = () => false;
const PROJECT_DIR = path.join(HOME, "projects", "c--work-repo");
const HISTORY = path.join(HOME, "history.jsonl");

/** @param {string} f @param {string} [text] */
const put = (f, text = "x") => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};
/** The files a closed session leaves behind. @param {string} sid @param {{ first?: string }} [o] */
function plant(sid, { first = "[incognito] algo privado" } = {}) {
  const paths = {
    transcript: put(
      path.join(PROJECT_DIR, `${sid}.jsonl`),
      `${JSON.stringify({ type: "user", message: { content: first } })}\n`,
    ),
    subagent: put(path.join(PROJECT_DIR, sid, "subagents", "agent-1.jsonl"), "{}\n"),
    debug: put(path.join(HOME, "debug", `${sid}.txt`)),
    fileHistory: put(path.join(HOME, "file-history", sid, "v1")),
    sessionEnv: put(path.join(HOME, "session-env", sid, "env")),
    todos: put(path.join(HOME, "todos", `${sid}-agent-${sid}.json`), "[]"),
    attachments: put(path.join(ATT, sid, "20260101-000000_captura.png")),
  };
  // The transcript counts as old: no recent activity.
  const old = new Date(Date.now() - 3600e3);
  fs.utimesSync(paths.transcript, old, old);
  return paths;
}
/** Files that must survive every case. */
function decoys() {
  return {
    outside: put(path.join(OUTSIDE, "keep.txt"), "keep"),
    otherSession: put(
      path.join(PROJECT_DIR, `${id("e")}.jsonl`),
      `${JSON.stringify({ type: "user", message: { content: "normal" } })}\n`,
    ),
    otherDebug: put(path.join(HOME, "debug", `${id("e")}.txt`)),
    otherTodos: put(path.join(HOME, "todos", `${id("e")}-agent-${id("e")}.json`), "[]"),
    note: put(path.join(HOME, "debug", "notes-of-the-user.txt")),
  };
}
/** @param {Record<string, string>} paths */
const existing = (paths) =>
  Object.entries(paths)
    .filter(([, p]) => fs.existsSync(p))
    .map(([k]) => k);
/** @param {Record<string, string>} paths */
const allThere = (paths) => existing(paths).length === Object.keys(paths).length;
/** @param {string} sid @param {string} [other] */
const writeHistory = (sid, other = id("e")) =>
  fs.writeFileSync(
    HISTORY,
    `${[
      { display: "secreto", sessionId: sid },
      { display: "otro", sessionId: other },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n")}\n`,
  );

/** Rows of a session in the four panel.db tables. @param {string} sid */
function dbRows(sid) {
  const db = openSessionsDb();
  try {
    let n = 0;
    for (const t of ["agent_sessions", "agent_session_meta", "panel_cli_sesiones", "permission_requests"])
      n += Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE session_id = ?`).get(sid)?.n ?? 0);
    return n;
  } finally {
    db.close();
  }
}
/** @param {string} sid */
function plantDb(sid) {
  const db = openSessionsDb();
  try {
    db.exec(PERMISOS_SQL);
    db.exec("CREATE TABLE IF NOT EXISTS panel_cli_sesiones (session_id TEXT PRIMARY KEY, cwd TEXT NOT NULL)");
    db.prepare("INSERT INTO agent_sessions (session_id, first_prompt) VALUES (?, ?)").run(sid, "[incognito] hook");
    db.prepare("INSERT INTO panel_cli_sesiones (session_id, cwd) VALUES (?, ?)").run(sid, "D:/work");
    db.prepare("INSERT INTO permission_requests (id, session_id) VALUES (?, ?)").run(`req-${sid}`, sid);
  } finally {
    db.close();
  }
  setSessionMeta(sid, { pinned: true });
}
/**
 * Links `link` to `target` as a junction (no privilege needed on Windows, a directory symlink elsewhere).
 * @param {string} target
 * @param {string} link
 * @returns {boolean} false when this machine does not allow it
 */
function tryLink(target, link) {
  try {
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link, "junction");
    return true;
  } catch {
    return false;
  }
}

test("the mark: a row whose first message starts with [incognito] carries incognito", () => {
  const sid = id(1);
  plant(sid, { first: "  [Incógnito] pregunta" });
  const normal = id(2);
  plant(normal, { first: "pregunta normal" });
  const rows = collectSessions({ hours: 168, includeArchived: true }).sessions;
  assert.equal(rows.find((r) => r.session_id === sid)?.incognito, true);
  assert.equal(rows.find((r) => r.session_id === normal)?.incognito, false);
  for (const f of [sid, normal]) fs.rmSync(path.join(PROJECT_DIR, `${f}.jsonl`), { force: true });
});

test("dueForDeletion: only closed, quiet incognito sessions that are not panel-owned", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  /** @param {string | number} n @param {Record<string, unknown>} [o] */
  const row = (n, o = {}) =>
    /** @type {import("../../src/sessions/collect.mjs").SessionRow} */ (
      /** @type {unknown} */ ({
        session_id: id(n),
        pid: null,
        incognito: true,
        last_activity: "2026-11-30T11:00:00Z",
        ...o,
      })
    );
  const xs = [
    row(5),
    row(6, { pid: 123 }), // alive
    row(7, { last_activity: "2026-11-30T11:59:30Z" }), // quiet for less than the grace period
    row(8), // panel-owned
    row(9, { incognito: false }), // not incognito
  ];
  assert.deepEqual(
    I.dueForDeletion(xs, { now, isPanelOwned: (s) => s === id(8) }).map((s) => s.session_id),
    [id(5)],
  );
});

test("deleteTrace removes every file of the session and its rows, and nothing else (decoys survive)", () => {
  const sid = id(3);
  const mine = plant(sid);
  const keep = decoys();
  writeHistory(sid);
  plantDb(sid);
  plantDb(id("e"));
  assert.equal(dbRows(sid), 4);
  const r = I.deleteTrace(sid, { isPanelOwned: notOwned });
  assert.equal(r.ok, true);
  assert.deepEqual(existing(mine), [], "every file of the session is gone");
  assert.ok(allThere(keep), "the decoys survive");
  const hist = fs.readFileSync(HISTORY, "utf8");
  assert.doesNotMatch(hist, /secreto/);
  assert.match(hist, /otro/);
  assert.equal(dbRows(sid), 0, "its panel.db rows are gone");
  assert.equal(dbRows(id("e")), 4, "other sessions keep theirs");
  assert.ok(!fs.readdirSync(HOME).some((f) => f.includes("tmp")), "no temporary file is left");
});

test("deleteTrace refuses a session that is not marked incognito", () => {
  const sid = id(4);
  const mine = plant(sid, { first: "una pregunta normal" });
  const r = I.deleteTrace(sid, { isPanelOwned: notOwned });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "no_incognito");
  assert.ok(allThere(mine), "nothing was deleted");
});

test("deleteTrace refuses a session that is alive", () => {
  const sid = id(5);
  const mine = plant(sid);
  fs.mkdirSync(path.join(HOME, "sessions"), { recursive: true });
  const reg = path.join(HOME, "sessions", `${process.pid}.json`);
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: sid, cwd: "D:/work", status: "idle" }));
  try {
    const r = I.deleteTrace(sid, { isPanelOwned: notOwned });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "sesion_viva");
    assert.ok(allThere(mine));
  } finally {
    fs.rmSync(reg, { force: true });
  }
  assert.equal(I.deleteTrace(sid, { isPanelOwned: notOwned }).ok, true, "closed now: deleted");
});

test("deleteTrace refuses a session owned by a panel process", () => {
  const sid = id(6);
  const mine = plant(sid);
  const r = I.deleteTrace(sid, { isPanelOwned: (s) => s === sid });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "del_panel");
  assert.ok(allThere(mine));
  assert.equal(I.deleteTrace(sid, { isPanelOwned: notOwned }).ok, true, "released: deleted");
});

test("deleteTrace with an id that is not a UUID deletes nothing", () => {
  const keep = decoys();
  const odd = put(path.join(PROJECT_DIR, "..x.jsonl"));
  for (const bad of [
    "../../etc",
    "..",
    "",
    " ",
    "x",
    "-".repeat(36),
    `${id(1)}/..`,
    `${id(1)}*`,
    id(1).slice(1),
    null,
    7,
  ]) {
    const r = I.deleteTrace(/** @type {string} */ (bad), { isPanelOwned: notOwned });
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.reason, "session_invalida", JSON.stringify(bad));
  }
  assert.ok(allThere(keep));
  assert.ok(fs.existsSync(odd));
});

test("a transcript hint outside Claude's projects folder is never deleted", () => {
  const sid = id(7);
  const mine = plant(sid);
  const decoy = put(path.join(OUTSIDE, `${sid}.jsonl`), "decoy");
  const sibling = put(path.join(HOME, "projects-evil", "x", `${sid}.jsonl`), "decoy");
  const r = I.deleteTrace(sid, { transcript: decoy, isPanelOwned: notOwned });
  assert.equal(r.ok, true);
  assert.ok(fs.existsSync(decoy), "the file outside survives");
  assert.deepEqual(existing(mine), []);
  // The session is gone now: a second call has nothing to prove, so it deletes nothing, whatever the hint.
  assert.equal(I.deleteTrace(sid, { transcript: sibling, isPanelOwned: notOwned }).ok, true);
  assert.ok(fs.existsSync(sibling), "a folder whose name merely starts like projects survives");
});

test("a hint whose folder is not a direct child of projects/ is ignored while the session still exists", () => {
  const sid = id(7);
  plant(sid);
  const nested = put(path.join(PROJECT_DIR, "deeper", `${sid}.jsonl`), "decoy");
  const sibling = put(path.join(HOME, "projects-evil", "x", `${sid}.jsonl`), "decoy");
  for (const hint of [nested, sibling, path.join(OUTSIDE, "keep.txt")]) {
    plant(sid);
    assert.equal(I.deleteTrace(sid, { transcript: hint, isPanelOwned: notOwned }).ok, true);
    assert.ok(fs.existsSync(hint), `${hint} survives`);
  }
});

test("deleteTrace never follows a link out of its folder (junction or directory symlink)", (t) => {
  const sid = id(8);
  const mine = plant(sid);
  const target = path.join(OUTSIDE, "keep-dir");
  const inner = put(path.join(target, "important.txt"), "important");
  // Links inside the folders that are removed.
  const linked = [
    tryLink(target, path.join(PROJECT_DIR, sid, "subagents", "escape")),
    tryLink(target, path.join(HOME, "file-history", sid, "escape")),
    tryLink(target, path.join(HOME, "session-env", sid, "escape")),
    tryLink(target, path.join(ATT, sid, "escape")),
  ];
  if (linked.includes(false)) {
    t.skip("this machine does not allow directory links");
    return;
  }
  const r = I.deleteTrace(sid, { isPanelOwned: notOwned });
  assert.equal(r.ok, true);
  assert.deepEqual(existing(mine), []);
  assert.ok(fs.existsSync(inner), "the target of a link inside is untouched");
  assert.equal(fs.readFileSync(inner, "utf8"), "important");
});

test("a link that replaces the session's own folder is removed as a link, its target survives", (t) => {
  const sid = id(9);
  plant(sid);
  const target = path.join(OUTSIDE, "other-keep");
  const inner = put(path.join(target, "important.txt"), "important");
  fs.rmSync(path.join(HOME, "file-history", sid), { recursive: true, force: true });
  if (!tryLink(target, path.join(HOME, "file-history", sid))) {
    t.skip("this machine does not allow directory links");
    return;
  }
  const r = I.deleteTrace(sid, { isPanelOwned: notOwned });
  assert.equal(r.ok, true);
  assert.equal(fs.existsSync(path.join(HOME, "file-history", sid)), false, "the link is gone");
  assert.ok(fs.existsSync(inner), "what it pointed at is untouched");
});

test("history.jsonl is rewritten through a temporary file in the same folder, then renamed", () => {
  const sid = id("b");
  plant(sid);
  const other = id("e");
  const raw = `{"display":"a","sessionId":"${other}"}\r\nnot json at all\n${JSON.stringify({ display: "s", sessionId: sid })}\n{"display":"b","sessionId":"${other}"}\n`;
  fs.writeFileSync(HISTORY, raw);
  // The temporary name is a directory: the write cannot happen, so the original must stay intact and the failure be
  // reported (an in-place rewrite would have truncated or changed it).
  const tmp = `${HISTORY}.tmp-incognito`;
  fs.mkdirSync(tmp);
  const failed = I.deleteTrace(sid, { isPanelOwned: notOwned });
  assert.equal(failed.ok, false);
  assert.equal(fs.readFileSync(HISTORY, "utf8"), raw, "history.jsonl was not touched");
  assert.ok(fs.existsSync(path.join(PROJECT_DIR, `${sid}.jsonl`)), "the transcript is kept so the next sweep retries");
  fs.rmdirSync(tmp);
  const ok = I.deleteTrace(sid, { isPanelOwned: notOwned });
  assert.equal(ok.ok, true);
  assert.equal(
    fs.readFileSync(HISTORY, "utf8"),
    `{"display":"a","sessionId":"${other}"}\r\nnot json at all\n{"display":"b","sessionId":"${other}"}\n`,
    "the other lines are kept byte for byte",
  );
  assert.equal(fs.existsSync(tmp), false);
});

test("a history.jsonl without the session is not rewritten", () => {
  const sid = id("c");
  plant(sid);
  writeHistory(id("e"), id("f"));
  const before = fs.statSync(HISTORY);
  const raw = fs.readFileSync(HISTORY, "utf8");
  assert.equal(I.deleteTrace(sid, { isPanelOwned: notOwned }).ok, true);
  assert.equal(fs.readFileSync(HISTORY, "utf8"), raw);
  assert.equal(fs.statSync(HISTORY).mtimeMs, before.mtimeMs);
});

test("sweep: deletes the closed incognito session and keeps the rest (alive, panel-owned, normal, young, decoys)", () => {
  const gone = id("d");
  const alive = id("a");
  const owned = id("c");
  const normal = id("3");
  const young = id("4");
  const mineGone = plant(gone);
  const mineAlive = plant(alive);
  const mineOwned = plant(owned);
  const mineNormal = plant(normal, { first: "pregunta normal" });
  const mineYoung = plant(young);
  fs.utimesSync(mineYoung.transcript, new Date(), new Date()); // active a moment ago
  const keep = decoys();
  writeHistory(gone);
  const reg = path.join(HOME, "sessions", `${process.pid}.json`);
  fs.mkdirSync(path.dirname(reg), { recursive: true });
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: alive, cwd: "D:/work", status: "idle" }));
  try {
    const r = I.sweep({ isPanelOwned: (s) => s === owned });
    assert.deepEqual(r.borradas, [gone.slice(0, 8)]);
    assert.deepEqual(I.incognitoStatus().borradas, [gone.slice(0, 8)]);
  } finally {
    fs.rmSync(reg, { force: true });
  }
  assert.deepEqual(existing(mineGone), []);
  for (const m of [mineAlive, mineOwned, mineNormal, mineYoung]) assert.ok(allThere(m));
  assert.ok(allThere(keep));
});

test("when the Claude folders do not exist yet the sweep and deleteTrace do nothing and never throw", () => {
  for (const f of ["debug", "todos", "file-history", "session-env"])
    fs.rmSync(path.join(HOME, f), { recursive: true, force: true });
  fs.rmSync(HISTORY, { force: true });
  fs.rmSync(ATT, { recursive: true, force: true });
  assert.doesNotThrow(() => I.sweep({ isPanelOwned: notOwned }));
  const r = I.deleteTrace(id("5"), { isPanelOwned: notOwned });
  assert.equal(r.ok, true, "a session with no files and no row has nothing left to delete");
  assert.deepEqual(r.borrados, []);
});

// F3 of the port review: the same UUID in two projects folders, only one copy carrying the mark. The fence is the
// mark of the transcript that is removed, never the mark of another copy's row.
for (const [markedIn, plainIn] of [
  ["c--aaa-repo", "c--zzz-repo"],
  ["c--zzz-repo", "c--aaa-repo"],
]) {
  test(`deleteTrace keeps the unmarked copy of the same UUID (marked in ${markedIn}, plain in ${plainIn})`, () => {
    const sid = id(f3Counter++);
    const line = (/** @type {string} */ text) => `${JSON.stringify({ type: "user", message: { content: text } })}\n`;
    const old = new Date(Date.now() - 3600e3);
    const marked = put(path.join(HOME, "projects", markedIn, `${sid}.jsonl`), line("[incognito] privado"));
    const markedDir = put(path.join(HOME, "projects", markedIn, sid, "subagents", "a.jsonl"), "{}\n");
    const plain = put(path.join(HOME, "projects", plainIn, `${sid}.jsonl`), line("una pregunta normal"));
    const plainDir = put(path.join(HOME, "projects", plainIn, sid, "subagents", "a.jsonl"), "{}\n");
    for (const f of [marked, plain]) fs.utimesSync(f, old, old);
    const r = I.deleteTrace(sid, { isPanelOwned: notOwned });
    // Whichever copy the row came from, the plain one is never removed.
    assert.ok(fs.existsSync(plain), "the unmarked transcript is kept");
    assert.ok(fs.existsSync(plainDir), "the unmarked copy's folder is kept");
    if (r.reason === "no_incognito") {
      // The row came from the plain copy: the whole deletion is refused, the marked copy stays too.
      assert.ok(fs.existsSync(marked), "refused: nothing was deleted");
      return;
    }
    assert.equal(r.ok, true, "the incognito copy is gone, so the session is done");
    assert.ok(
      r.kept?.some((f) => f.includes(plainIn)),
      "the result names the kept copy",
    );
    assert.ok(!fs.existsSync(marked) && !fs.existsSync(markedDir), "the marked copy is gone");
  });
}
let f3Counter = 7;

test("deleteTrace keeps a copy whose transcript head cannot be read as incognito (not proven, so kept)", () => {
  const sid = id("d");
  const old = new Date(Date.now() - 3600e3);
  const marked = put(
    path.join(HOME, "projects", "c--aaa-repo", `${sid}.jsonl`),
    `${JSON.stringify({ type: "user", message: { content: "[incognito] x" } })}\n`,
  );
  const garbage = put(path.join(HOME, "projects", "c--zzz-repo", `${sid}.jsonl`), "not json at all\n");
  for (const f of [marked, garbage]) fs.utimesSync(f, old, old);
  const r = I.deleteTrace(sid, { isPanelOwned: notOwned });
  assert.ok(fs.existsSync(garbage), "an unreadable head is not proof: kept");
  assert.ok(r.kept?.some((f) => f.includes("c--zzz-repo")));
  assert.ok(!fs.existsSync(marked));
});

// F4 of the port review: Claude Code appends to history.jsonl while it runs. A line added between the read and the
// rename must survive: the rewrite checks the file did not change and retries.
test("cleanHistory: a line appended between the read and the rename is never dropped (retried)", () => {
  const sid = id("f");
  writeHistory(sid);
  /** @type {string[]} */
  const deleted = [];
  /** @type {string[]} */
  const failed = [];
  let appended = 0;
  I.cleanHistory(sid, deleted, failed, {
    beforeRename: () => {
      if (appended++ === 0)
        fs.appendFileSync(
          HISTORY,
          `${JSON.stringify({ display: "nuevo de Claude Code", sessionId: id("e") })}
`,
        );
    },
  });
  assert.deepEqual(failed, []);
  assert.equal(deleted.length, 1);
  const hist = fs.readFileSync(HISTORY, "utf8");
  assert.match(hist, /nuevo de Claude Code/, "the appended line survived");
  assert.match(hist, /otro/);
  assert.doesNotMatch(hist, /secreto/, "the session's own lines are gone");
  assert.ok(appended >= 2, "the first attempt was abandoned and tried again");
  assert.ok(!fs.existsSync(`${HISTORY}.tmp-incognito`), "no temporary file is left");
});

test("cleanHistory: a file that keeps growing is reported as failed and left exactly as it is", () => {
  const sid = id("f");
  writeHistory(sid);
  /** @type {string[]} */
  const deleted = [];
  /** @type {string[]} */
  const failed = [];
  I.cleanHistory(sid, deleted, failed, {
    beforeRename: () =>
      fs.appendFileSync(
        HISTORY,
        `${JSON.stringify({ display: "mas", sessionId: id("e") })}
`,
      ),
  });
  assert.deepEqual(deleted, []);
  assert.deepEqual(failed, [HISTORY]);
  assert.match(fs.readFileSync(HISTORY, "utf8"), /secreto/, "nothing was rewritten");
  assert.ok(!fs.existsSync(`${HISTORY}.tmp-incognito`));
});
