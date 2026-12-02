// The settings of the Jefe, Jarvis and voice (src/config.mjs): off by default, each with its own switch (config.json key or
// PANEL_* variable), and the dependencies between them: voice talks to Jarvis (needs jarvis.enabled), voice approvals need
// voice, and Jarvis needs the panel sessions (cliSessions). Each case runs in a fresh process: the config is read once.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "jefe-settings-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test("defaults: every setting is off with nothing configured", () => {
  assert.deepEqual(settingsWith({}), [false, false, false, false]);
});

/**
 * The settings of a fresh process (the config is read once at import).
 * @param {Record<string, string>} env
 * @param {object} [file] contents of config.json
 */
function settingsWith(env, file) {
  const dir = fs.mkdtempSync(path.join(TMP, "cfg-"));
  const cfg = path.join(dir, "config.json");
  if (file) fs.writeFileSync(cfg, JSON.stringify(file));
  const src = fileURLToPath(new URL("../../src/config.mjs", import.meta.url));
  const r = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { pathToFileURL } from "node:url"; const c = await import(pathToFileURL(${JSON.stringify(src)}).href); console.log(JSON.stringify([c.JEFE.on, c.JARVIS.on, c.VOICE.on, c.VOICE.approvals]));`,
    ],
    {
      env: {
        ...process.env,
        PANEL_CONFIG: cfg,
        PANEL_JEFE: "",
        PANEL_JARVIS: "",
        PANEL_VOICE: "",
        PANEL_VOICE_APPROVALS: "",
        PANEL_CLI_SESSIONS: "",
        ...env,
      },
      encoding: "utf8",
    },
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim());
}

test("settings: config.json keys and environment switches; each feature has its own switch", () => {
  assert.deepEqual(settingsWith({}, { jefe: { enabled: true } }), [true, false, false, false]);
  assert.deepEqual(settingsWith({}, { jarvis: { enabled: true } }), [false, true, false, false]);
  assert.deepEqual(settingsWith({ PANEL_JEFE: "1" }), [true, false, false, false]);
  assert.deepEqual(
    settingsWith({ PANEL_JEFE: "0" }, { jefe: { enabled: true } }),
    [false, false, false, false],
    "the environment wins",
  );
});

test("settings: voice talks to Jarvis (needs jarvis.enabled), approvals need voice, Jarvis needs the panel sessions", () => {
  assert.deepEqual(
    settingsWith({}, { voice: { enabled: true } }),
    [false, false, false, false],
    "voice alone is off: no Jarvis to talk to",
  );
  assert.deepEqual(
    settingsWith({}, { jarvis: { enabled: true }, voice: { enabled: true } }),
    [false, true, true, false],
    "dictation on, approvals still off",
  );
  assert.deepEqual(
    settingsWith({}, { jarvis: { enabled: true }, voice: { approvals: true } }),
    [false, true, false, false],
    "approvals without voice stay off",
  );
  assert.deepEqual(settingsWith({}, { jarvis: { enabled: true }, voice: { enabled: true, approvals: true } }), [
    false,
    true,
    true,
    true,
  ]);
  assert.deepEqual(
    settingsWith({ PANEL_CLI_SESSIONS: "0" }, { jarvis: { enabled: true }, voice: { enabled: true, approvals: true } }),
    [false, false, false, false],
    "without the panel sessions there is no Jarvis, so no voice either",
  );
});
