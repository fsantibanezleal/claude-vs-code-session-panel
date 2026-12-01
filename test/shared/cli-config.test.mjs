// Configuration of the panel-owned sessions (upstream db69f00): cliSessions.enabled / idleMinutes, cacheTtlMinutes, their
// PANEL_* variables and the fields the page and the diagnostics read.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cli-config-test-"));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const CONFIG = fileURLToPath(new URL("../../src/config.mjs", import.meta.url));

/**
 * The settings as the config module resolves them in a fresh process.
 * @param {Record<string, string>} env
 */
function settings(env) {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(pathToFileURL(CONFIG).href)});
       console.log(JSON.stringify({ cli: m.CLI_SESSIONS, ttl: m.CACHE_TTL_MIN, pub: m.publicConfig(), diag: m.describeConfig().cli_sessions }));`,
    ],
    {
      env: { ...process.env, PANEL_CONFIG: path.join(DIR, "no-config.json"), ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return JSON.parse(out.trim().split("\n").pop() ?? "{}");
}

test("defaults: panel sessions on, 15 idle minutes, a 60 minute cache, the tested CLI version", () => {
  const s = settings({});
  assert.deepEqual(s.cli, { on: true, idleMin: 15, tested: "2.1.287" });
  assert.equal(s.ttl, 60);
  assert.equal(s.pub.sesiones_cli, true);
  assert.ok(Array.isArray(s.pub.roots));
  assert.deepEqual(s.diag, { idle_minutes: 15, tested_cli: "2.1.287" });
});

test("PANEL_CLI_SESSIONS=0 switches them off and the diagnostics say so", () => {
  const s = settings({ PANEL_CLI_SESSIONS: "0" });
  assert.equal(s.cli.on, false);
  assert.equal(s.pub.sesiones_cli, false);
  assert.equal(s.diag, false);
});

test("the environment variables set the idle minutes and the cache lifetime", () => {
  const s = settings({ PANEL_CLI_IDLE_MIN: "5", PANEL_CACHE_TTL_MIN: "30" });
  assert.equal(s.cli.idleMin, 5);
  assert.equal(s.ttl, 30);
});

test("the config file keys cliSessions.enabled, cliSessions.idleMinutes and cacheTtlMinutes are read", () => {
  const file = path.join(DIR, "config.json");
  fs.writeFileSync(file, JSON.stringify({ cliSessions: { enabled: false, idleMinutes: 7 }, cacheTtlMinutes: 5 }));
  const s = settings({ PANEL_CONFIG: file });
  assert.equal(s.cli.on, false);
  assert.equal(s.cli.idleMin, 7);
  assert.equal(s.ttl, 5);
  // The environment still wins over the file.
  assert.equal(settings({ PANEL_CONFIG: file, PANEL_CLI_SESSIONS: "1" }).cli.on, true);
});
