// Helper process of test/panel-cli/shutdown.test.mjs: it plays the server. It starts two panel sessions on the fake CLI
// (one of them in the middle of a long turn), installs the same exit safety net as src/server/main.mjs, prints the
// pids of the two CLI processes and then exits on purpose, the way the server does when it stops. The test then checks
// that neither CLI process is left running.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "panel-exit-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(dir, "no-config.json"),
  PANEL_DATA_DIR: path.join(dir, "data"),
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(dir, "claude"),
});
fs.mkdirSync(path.join(dir, "data"), { recursive: true });
const { createManager, createRegistry, killPanelProcessesOnExit } = await import("../../src/panel-cli/manager.mjs");

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude.mjs");
const m = createManager({
  exe: process.execPath,
  prefix: [fake],
  env: { ...process.env },
  registry: createRegistry({ memory: true }),
  autoAccept: () => false,
  onAutoAccept: () => {},
  idleMs: 0,
});
killPanelProcessesOnExit();

const idle = m.create({ cwd: dir, prompt: "hola" });
const busy = m.create({ cwd: dir, prompt: "LARGO" });
const done = (
  /** @type {string} */ sid,
  /** @type {(e: import("../../src/panel-cli/manager.mjs").PanelEvent) => boolean} */ pred,
) =>
  new Promise((resolve) => {
    const hit = m.events(sid).find(pred);
    if (hit) return resolve(hit);
    const off = m.subscribe(sid, (e) => {
      if (pred(e)) {
        off();
        resolve(e);
      }
    });
  });
await done(idle.session_id, (e) => e.tipo === "fin_turno");
await done(busy.session_id, (e) => e.tipo === "texto" && e.texto === "largo");
const pids = [idle.session_id, busy.session_id].map((s) => m.state(s)?.pid);
process.stdout.write(`${JSON.stringify({ pids, dir })}\n`);
process.exit(0); // no closeAll here: only the exit safety net can stop the CLI processes
