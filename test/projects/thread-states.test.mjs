// Thread states in the style of the Claude Code Projects Overview (src/projects/thread-states.mjs). Pure functions
// (upstream 03d684c test/estados).
import assert from "node:assert/strict";
import { test } from "node:test";
import { annotateStates, citedPrs, RESOLVE_DAYS, threadState } from "../../src/projects/thread-states.mjs";

const NOW = Date.parse("2026-12-01T12:00:00Z");
/** @param {number} h */
const ago = (h) => new Date(NOW - h * 36e5).toISOString();
/** @param {Record<string, unknown>} [o] */
const chat = (o = {}) => ({ alive: true, state: "esperando", last_activity: ago(1), prs: [], ...o });
/**
 * @param {number} id
 * @param {string} [repo]
 */
const pr = (id, repo = "repo") => ({ provider: "ado", org: "https://dev.azure.com/x", repo, id });
/**
 * The state name of a thread.
 * @param {Record<string, unknown>} h
 * @param {Record<string, unknown>} [opts]
 */
const est = (h, opts = {}) => threadState(/** @type {never} */ (h), { now: NOW, ...opts }).estado;

test("waiting on you: pending permission or a question at the end of a turn", () => {
  assert.equal(est({ chats: [chat({ state: "necesita_input" })] }), "te_espera");
  assert.equal(est({ chats: [chat({ state: "esperando", asks_question: true })] }), "te_espera");
  // A closed chat that ended with a question waits on nobody.
  assert.equal(est({ chats: [chat({ alive: false, asks_question: true })] }), "quieto");
});

test("working beats the PRs, waiting on you beats working", () => {
  const prs = { "repo#1": { state: { key: "revision" } } };
  assert.equal(est({ chats: [chat({ state: "trabajando", prs: [pr(1)] })] }, { prs }), "trabajando");
  assert.equal(est({ chats: [chat({ state: "trabajando" }), chat({ state: "necesita_input" })] }), "te_espera");
});

test("PR: in review, landing, and resolved once all of them are completed", () => {
  const c = [chat({ alive: false, prs: [pr(1), pr(2)] })];
  assert.equal(
    est(
      { chats: c },
      { prs: { "repo#1": { state: { key: "revision" } }, "repo#2": { state: { key: "completado" } } } },
    ),
    "revision",
  );
  assert.equal(
    est({ chats: c }, { prs: { "repo#1": { state: { key: "aprobado" } }, "repo#2": { state: { key: "revision" } } } }),
    "aterrizando",
  );
  assert.equal(
    est(
      { chats: c },
      { prs: { "repo#1": { state: { key: "completado" } }, "repo#2": { state: { key: "abandonado" } } } },
    ),
    "resuelto",
  );
  // No data for one PR yet: the thread is not declared resolved.
  assert.equal(est({ chats: c }, { prs: { "repo#1": { state: { key: "completado" } } } }), "quieto");
});

test("automatic resolution by inactivity and by the card table", () => {
  const old = ago(24 * (RESOLVE_DAYS + 1));
  assert.equal(est({ mtime: old, chats: [chat({ alive: false, last_activity: old })] }), "resuelto");
  assert.equal(est({ mtime: ago(2), chats: [] }), "quieto");
  assert.equal(est({ estado: "Cerrado en lo base", mtime: ago(2), chats: [] }), "resuelto");
});

test("manual mark: resolved, reopens by itself on later activity, and reopening cancels the automatic rule", () => {
  const manual = { resuelto: ago(5) };
  assert.equal(est({ chats: [chat({ alive: false, last_activity: ago(6) })] }, { manual }), "resuelto");
  assert.equal(est({ chats: [chat({ state: "trabajando", last_activity: ago(1) })] }, { manual }), "trabajando");
  const old = ago(24 * 30);
  assert.equal(
    est({ estado: "Cerrado", mtime: old, chats: [] }, { manual: { resuelto: ago(48), reabierto: ago(1) } }),
    "quieto",
  );
});

test("annotateStates counts per project and citedPrs joins the PRs without repeating", () => {
  const data = {
    projects: [
      {
        slug: "a",
        hilos_meta: { h2: { resuelto: ago(1) } },
        chats: [chat({ prs: [pr(7)] }), chat({ prs: [pr(7), pr(8, "otro")] })],
        hilos: [
          { name: "h1", chats: [chat({ state: "necesita_input" })] },
          { name: "h2", chats: [] },
          { name: "h3", mtime: ago(1), chats: [] },
        ],
      },
    ],
  };
  annotateStates(/** @type {never} */ (data), {}, { now: NOW });
  const p =
    /** @type {{ hilos: { overview: { estado: string } }[], overview: { te_espera: number, conteo: Record<string, number> } }} */ (
      /** @type {unknown} */ (data.projects[0])
    );
  assert.deepEqual(
    [p.hilos[0].overview.estado, p.hilos[1].overview.estado, p.hilos[2].overview.estado],
    ["te_espera", "resuelto", "quieto"],
  );
  assert.equal(p.overview.te_espera, 1);
  assert.equal(p.overview.conteo.resuelto, 1);
  assert.deepEqual(
    citedPrs(/** @type {never} */ (data))
      .map((x) => `${x.repo}#${x.id}`)
      .sort(),
    ["otro#8", "repo#7"],
  );
});
