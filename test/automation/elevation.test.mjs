// VS Code reopened as Administrator when the panel ran elevated (upstream 302baab, 5bc38ec). Nothing here starts the
// panel, registers a task or opens VS Code: the elevation probe is injected, and the PowerShell helpers that decide
// what to do are cut out of their scripts and called with plain values in a child process.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "elevation-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { detectElevation, describeConfig } = await import("../../src/config.mjs");
const win = process.platform === "win32";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("detectElevation: only Windows can be elevated, and a probe that throws means not elevated", () => {
  assert.equal(detectElevation({ platform: "linux", probe: () => {} }), false, "no elevation outside Windows");
  assert.equal(detectElevation({ platform: "win32", probe: () => {} }), true, "net session worked: elevated");
  assert.equal(
    detectElevation({
      platform: "win32",
      probe: () => {
        throw new Error("Access is denied");
      },
    }),
    false,
    "net session refused: not elevated",
  );
});

test("describeConfig (served by /api/diagnostico) says whether the panel is elevated", () => {
  assert.equal(typeof describeConfig().elevated, "boolean");
});

/**
 * The text of one top-level PowerShell function of a script, from `function <name>` to the `}` at column 0.
 * @param {string} script path relative to the repository
 * @param {string} name
 */
function functionText(script, name) {
  const text = fs.readFileSync(path.join(root, script), "utf8").replace(/\r/g, "");
  const m = text.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^}$`, "m"));
  assert.ok(m, `${name} is defined in ${script}`);
  return m[0];
}

/**
 * Runs `body` after the given function definitions in a fresh Windows PowerShell and returns what it printed.
 * @param {string[]} functions
 * @param {string} body
 */
function runPs(functions, body) {
  const file = path.join(DIR, `probe-${Math.random().toString(36).slice(2)}.ps1`);
  fs.writeFileSync(file, `${functions.join("\n\n")}\n\n${body}\n`, "utf8");
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 60_000,
    },
  ).trim();
}

test("panel.ps1 Get-StartPlan: an elevated console uses the task, or warns when it cannot", { skip: !win }, () => {
  const fn = functionText("scripts/panel.ps1", "Get-StartPlan");
  const plan = (/** @type {boolean} */ e, /** @type {boolean} */ t, /** @type {boolean} */ o) =>
    runPs([fn], `Get-StartPlan $${e} $${t} $${o}`);
  assert.equal(plan(false, true, false), "direct", "a normal console starts the panel directly");
  assert.equal(plan(false, false, true), "direct");
  assert.equal(plan(true, true, false), "task", "elevated with the task installed: through the task");
  assert.equal(plan(true, false, false), "warn", "elevated without the task: warns and starts anyway");
  assert.equal(plan(true, true, true), "warn", "elevated with -Port or -Config: the task cannot carry them");
});

test("vscode-rescue.ps1 Get-StartMode: explorer.exe only when elevated and explorer is running", { skip: !win }, () => {
  const fn = functionText("src/automation/powershell/vscode-rescue.ps1", "Get-StartMode");
  const mode = (/** @type {boolean} */ e, /** @type {boolean} */ x) => runPs([fn], `Get-StartMode $${e} $${x}`);
  assert.equal(mode(true, true), "explorer");
  assert.equal(mode(true, false), "direct", "without explorer.exe there is nothing to hand the token over");
  assert.equal(mode(false, true), "direct");
  assert.equal(mode(false, false), "direct");
});

test("Test-Elevated answers a boolean in both scripts and has no side effect", { skip: !win }, () => {
  for (const script of ["scripts/panel.ps1", "src/automation/powershell/vscode-rescue.ps1"])
    assert.match(runPs([functionText(script, "Test-Elevated")], "Test-Elevated"), /^(True|False)$/, script);
});
