// The UI worker protocol (src/automation/ui-worker.mjs + powershell/worker.ps1), Windows only. Only ping, echo and an
// unknown op are sent: nothing reads or touches a VS Code window.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ui-worker-test-"));
process.env.PANEL_CONFIG = path.join(tmp, "missing.json");
process.env.PANEL_DATA_DIR = path.join(tmp, "data");
const { asciiJson, request, stopWorker, workerAlive } = await import("../../src/automation/ui-worker.mjs");
const win = process.platform === "win32";

after(() => {
  stopWorker();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("asciiJson escapes every non-ASCII character and stays valid JSON", () => {
  const s = asciiJson({ t: "Sí, ñandú … 漢" });
  assert.ok(/^[\u0020-\u007e]*$/.test(s));
  assert.deepEqual(JSON.parse(s), { t: "Sí, ñandú … 漢" });
});

test("ping starts one STA worker; echo round-trips non-ASCII text; unknown ops fail cleanly", {
  skip: !win,
}, async () => {
  const ping = await request("ping", {}, { timeoutMs: 60_000 });
  assert.equal(ping.ok, true, JSON.stringify(ping));
  assert.equal(ping.apartment, "STA");
  assert.ok(workerAlive());
  const text = "Sí, aprueba «Sample Project» … ñ";
  const echo = await request("echo", { text, list: ["a", "b"] }, { timeoutMs: 20_000 });
  assert.equal(echo.ok, true, JSON.stringify(echo));
  const echoed = /** @type {{ text: string, list: string[] }} */ (echo.args);
  assert.equal(echoed.text, text);
  assert.deepEqual(echoed.list, ["a", "b"]);
  const bad = await request("no_such_op", {}, { timeoutMs: 20_000 });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "unknown_op");
  const again = await request("ping", {}, { timeoutMs: 20_000 });
  assert.equal(again.pid, ping.pid, "the same long-lived worker answers every request");
});

test("requests run one at a time in order", { skip: !win }, async () => {
  const out = await Promise.all([1, 2, 3, 4].map((n) => request("echo", { n }, { timeoutMs: 20_000 })));
  assert.deepEqual(
    out.map((r) => /** @type {{ n: number }} */ (r.args).n),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    out.map((r) => r.id),
    [...out.map((r) => r.id)].sort((a = 0, b = 0) => a - b),
  );
});

test("a timeout kills the worker and the next request starts a new one", { skip: !win }, async () => {
  const first = await request("ping", {}, { timeoutMs: 60_000 });
  const slow = await request("sleep", { ms: 5000 }, { timeoutMs: 400 });
  assert.equal(slow.ok, false);
  assert.equal(slow.reason, "timeout");
  const next = await request("ping", {}, { timeoutMs: 60_000 });
  assert.equal(next.ok, true);
  assert.notEqual(next.pid, first.pid);
});
