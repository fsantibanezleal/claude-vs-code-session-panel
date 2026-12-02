// No `claude -p` outlives the server: when the process that owns the manager exits (a signal handler ends in
// process.exit, a crash ends in the same exit event), the exit safety net of src/panel-cli/manager.mjs kills every
// CLI process it started, including one in the middle of a turn.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "exit-with-session.mjs");

/** @param {number} pid */
const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("the CLI processes of the manager are killed when the server process exits", async () => {
  const out = execFileSync(process.execPath, [HELPER], { encoding: "utf8", timeout: 30_000 });
  /** @type {{ pids: number[], dir: string }} */
  const info = JSON.parse(out.trim().split("\n").pop() ?? "{}");
  assert.equal(info.pids.length, 2);
  assert.ok(
    info.pids.every((p) => Number.isInteger(p) && p > 0),
    "two CLI pids were running when the server exited",
  );
  // The helper exited before this line; give the OS a moment to finish tearing the processes down.
  const until = Date.now() + 5000;
  while (info.pids.some(running) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  for (const pid of info.pids) assert.equal(running(pid), false, `CLI process ${pid} is gone`);
  fs.rmSync(info.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});
