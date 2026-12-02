// Inheritance of attributes on "Seguir desde la ficha" (src/projects/inheritance.mjs). Database and data dir are
// temporary (upstream 302baab test/herencia).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "inheritance-test-"));
process.env.PANEL_DATA_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_SCRIBE = "0";
process.env.PANEL_PROJECTS_DIR = path.join(DIR, "flujos");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");

const H = await import("../../src/projects/inheritance.mjs");
const { setSessionMeta, openSessionsDb } = await import("../../src/sessions/index.mjs");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const PARENT = "aaaaaaaa-1111-4000-8000-000000000001";
const CHILD = "bbbbbbbb-2222-4000-8000-000000000002";
const OTHER = "cccccccc-3333-4000-8000-000000000003";

/**
 * Session stubs with only the fields the inheritance code reads.
 * @param {object[]} stubs
 * @returns {import("../../src/projects/model.mjs").SessionRow[]}
 */
const asRows = (stubs) => /** @type {never} */ (stubs);

test("pairUp: the child is the new session whose first message carries the parent's mark", () => {
  const at = "2026-12-01T10:00:00Z";
  const pending = [{ parent: PARENT, at, project: null, hilo: null, atributos: H.attributesOf(null), titulo: null }];
  const ses = [
    { session_id: PARENT, first_prompt: `x ${H.mark(PARENT)}`, started_at: "2026-12-01T09:00:00Z" },
    { session_id: OTHER, first_prompt: "otra cosa", started_at: "2026-12-01T10:01:00Z" },
    {
      session_id: CHILD,
      first_prompt: `Proyecto p. Lee la ficha. (${H.mark(PARENT)}.)`,
      started_at: "2026-12-01T10:02:00Z",
    },
  ];
  assert.deepEqual(
    H.pairUp(pending, asRows(ses)).map((x) => x.child.session_id),
    [CHILD],
  );
  // A session with the mark that started more than a minute before the registration does not count.
  assert.equal(H.pairUp(pending, asRows([{ ...ses[2], started_at: "2026-12-01T09:50:00Z" }])).length, 0);
});

test("tickInheritance copies note, kind, pinned, auto-accept and title, assigns the project and does not repeat", () => {
  setSessionMeta(PARENT, {
    note: "esperando prod",
    note_kind: "bloqueo",
    pinned: true,
    auto_accept: true,
    custom_title: "Mi tema",
  });
  const r = H.registerInheritance({ parent: PARENT, project: "proy", hilo: "hilo-uno" });
  assert.equal(r.ok, true);
  /** @type {unknown[][]} */
  const calls = [];
  const assign = (
    /** @type {string} */ project,
    /** @type {{ session_id: string }} */ child,
    /** @type {string | null} */ hilo,
  ) => {
    calls.push([project, child.session_id, hilo]);
    return { ok: true };
  };
  const ses = asRows([{ session_id: CHILD, first_prompt: `… (${r.marca}.)`, started_at: new Date().toISOString() }]);
  assert.deepEqual(H.tickInheritance({ sessions: ses, assign }), [{ parent: PARENT, child: CHILD }]);
  const db = openSessionsDb();
  const m = /** @type {Record<string, unknown>} */ (
    db.prepare("SELECT * FROM agent_session_meta WHERE session_id = ?").get(CHILD)
  );
  db.close();
  assert.deepEqual(
    [m.note, m.note_kind, m.pinned, m.auto_accept, m.custom_title],
    ["esperando prod", "bloqueo", 1, 1, "Mi tema"],
  );
  assert.deepEqual(calls, [["proy", CHILD, "hilo-uno"]]);
  assert.equal(H.inheritances()[CHILD], PARENT);
  // The pending entry was used up: another round does nothing.
  assert.deepEqual(H.tickInheritance({ sessions: ses, assign }), []);
});

test("registerInheritance validates and pending entries expire", () => {
  assert.equal(H.registerInheritance({ parent: "x" }).ok, false);
  assert.equal(H.registerInheritance({ parent: PARENT, project: "../mal" }).ok, false);
  assert.equal(H.registerInheritance({ parent: PARENT, project: ".." }).ok, false, "a dot-only slug is no project");
  assert.equal(H.registerInheritance({ parent: PARENT, hilo: "../mal" }).ok, false);
  assert.equal(H.registerInheritance({ parent: PARENT, project: /** @type {never} */ (["proy"]) }).ok, false);
  assert.equal(H.registerInheritance({ parent: OTHER }).ok, true);
  const late = Date.now() + (H.PENDING_HOURS + 1) * 36e5;
  const ses = asRows([{ session_id: CHILD, first_prompt: H.mark(OTHER), started_at: new Date(late).toISOString() }]);
  assert.deepEqual(H.tickInheritance({ sessions: ses, now: late }), []);
});

test("a pending inheritance survives a restart: it is read back from herencias.json", () => {
  assert.equal(H.registerInheritance({ parent: PARENT, project: "proy" }).ok, true);
  const file = path.join(DIR, "herencias.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(
    saved.pendientes.map((/** @type {{ parent: string }} */ x) => x.parent),
    [PARENT],
  );
  // A fresh tick (a new "process": it only has the file) still finds the child.
  const ses = asRows([{ session_id: CHILD, first_prompt: H.mark(PARENT), started_at: new Date().toISOString() }]);
  assert.deepEqual(H.tickInheritance({ sessions: ses }), [{ parent: PARENT, child: CHILD }]);
});
