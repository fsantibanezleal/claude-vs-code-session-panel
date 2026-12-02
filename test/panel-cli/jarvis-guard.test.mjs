// F2 of the port review through the real manager: a former Jarvis session (its id kept in jarvis.json after
// "Conversación nueva") is never auto-accepted by the manager, whatever the auto-accept callback says.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { removeTree } from "../fixtures/remove-tree.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-guard-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"),
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
const { createManager, createRegistry } = await import("../../src/panel-cli/manager.mjs");
const { writeJarvisFile } = await import("../../src/projects/jarvis-state.mjs");

/** @typedef {ReturnType<typeof createManager>} Manager */
/** @typedef {import("../../src/panel-cli/manager.mjs").PanelEvent} PanelEvent */

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "fake-claude.mjs");
/** @type {Manager[]} */
const started = [];
after(async () => {
  for (const m of started) m.closeAll();
  await removeTree(TMP);
});

/**
 * @param {Manager} g
 * @param {string} sid
 * @param {(e: PanelEvent) => boolean} pred
 * @returns {Promise<PanelEvent>}
 */
const waitFor = (g, sid, pred) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), 5000);
    const hit = g.events(sid).find(pred);
    if (hit) {
      clearTimeout(t);
      resolve(hit);
      return;
    }
    const off = g.subscribe(sid, (e) => {
      if (pred(e)) {
        clearTimeout(t);
        off();
        resolve(e);
      }
    });
  });

test("the manager never auto-accepts a former Jarvis session, and still auto-accepts an ordinary one", async () => {
  const g = createManager({
    exe: process.execPath,
    prefix: [FAKE],
    env: { ...process.env },
    registry: createRegistry({ memory: true }),
    autoAccept: () => true, // the global switch is on for every session
    onAutoAccept: () => {},
    idleMs: 0,
  });
  started.push(g);
  const { session_id: former } = g.create({ cwd: TMP, prompt: "hola" });
  const { session_id: ordinary } = g.create({ cwd: TMP, prompt: "hola" });
  for (const sid of [former, ordinary]) await waitFor(g, sid, (e) => e.tipo === "fin_turno");
  // What resetJarvis leaves behind: no current id, the old one in the list of former ids.
  writeJarvisFile({ session_id: null, anterior: former, anteriores: [former] });
  g.message(former, "PERMISO");
  g.message(ordinary, "PERMISO");
  await waitFor(g, ordinary, (e) => e.tipo === "permiso_resuelto" && e.auto === true);
  await waitFor(g, former, (e) => e.tipo === "permiso");
  assert.equal(g.state(former)?.estado, "permiso", "the former Jarvis waits for the person");
  assert.equal(
    g.events(former).some((e) => e.tipo === "permiso_resuelto"),
    false,
  );
  g.interrupt(former);
});
