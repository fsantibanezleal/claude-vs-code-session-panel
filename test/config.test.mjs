// The elevation probe runs net.exe by absolute path under the system folder: a bare "net" resolves through PATH, so a
// net.exe placed earlier on PATH would run every time the panel starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "config-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = DIR;
const { NET_EXE } = await import("../src/config.mjs");
fs.rmSync(DIR, { recursive: true, force: true });

test("the elevation probe command is net.exe by absolute path under System32", () => {
  assert.ok(path.isAbsolute(NET_EXE), `${NET_EXE} is absolute`);
  const system = path.join(process.env.SystemRoot, "System32");
  assert.equal(path.dirname(NET_EXE).toLowerCase(), system.toLowerCase());
  assert.equal(path.basename(NET_EXE).toLowerCase(), "net.exe");
});

test("config.mjs does not run net by bare name", () => {
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "config.mjs"), "utf8");
  assert.ok(!/execFileSync\(\s*"net"/.test(src), "config.mjs never runs a bare net");
});
