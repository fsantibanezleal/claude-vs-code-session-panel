// The escalation verification command runs without a shell by default (dependency-security S2, rule R15): the command
// is split into an executable and arguments, the executable is resolved to an absolute path, and shell syntax is
// refused with a reason that points to the `escalation.shellCommands` setting, which turns the shell back on.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { removeTree } from "../fixtures/remove-tree.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-cli-escalation-shell-"));
Object.assign(process.env, {
  PANEL_CONFIG: path.join(TMP, "no-config.json"),
  PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_SCRIBE: "0",
  CLAUDE_CONFIG_DIR: path.join(TMP, "claude"),
});
after(() => removeTree(TMP));

const { splitCommand, commandProblem, resolveExecutable, runVerification, createEscalation } = await import(
  "../../src/panel-cli/escalation.mjs"
);
const { ESCALATION } = await import("../../src/config.mjs");
const NODE = process.execPath;

test("escalation.shellCommands is off by default and documented in config.example.json", () => {
  assert.equal(ESCALATION.shellCommands, false);
  const example = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "..", "..", "config.example.json"), "utf8"),
  );
  assert.equal(example.escalation?.shellCommands, false);
});

test("splitCommand: quotes group, single quotes inside double quotes stay, metacharacters are reported", () => {
  assert.deepEqual(splitCommand("npm test").args, ["npm", "test"]);
  assert.deepEqual(splitCommand(`"C:\\Program Files\\nodejs\\node.exe" -e "console.log('a b')"`).args, [
    "C:\\Program Files\\nodejs\\node.exe",
    "-e",
    "console.log('a b')",
  ]);
  assert.equal(splitCommand("npm test").shellSyntax, null);
  assert.equal(splitCommand(`node -e "a && b"`).shellSyntax, null, "an operator inside quotes is an argument");
  for (const [cmd, tok] of [
    ["npm test && npm run lint", "&&"],
    ["pytest | tee out.txt", "|"],
    ["dir > out.txt", ">"],
    ["a ; b", ";"],
    ["echo %PATH%", "%PATH%"],
    ["echo $(whoami)", "$("],
    ["a 2>&1", ">"],
  ])
    assert.equal(splitCommand(cmd).shellSyntax, tok, cmd);
  assert.deepEqual(splitCommand("   ").args, []);
});

test("commandProblem: null for a plain command, a reason naming escalation.shellCommands for shell syntax", () => {
  assert.equal(commandProblem("npm test", false), null);
  const why = commandProblem("npm test && npm run lint", false);
  assert.match(why ?? "", /&&/);
  assert.match(why ?? "", /escalation\.shellCommands/);
  assert.equal(commandProblem("npm test && npm run lint", true), null, "with the setting on, any command is accepted");
});

test("watch refuses a command with shell syntax unless the setting is on, before anything runs", () => {
  const manager = /** @type {never} */ ({ subscribe: () => () => {} });
  const strict = createEscalation({
    manager,
    verify: async () => ({ ok: true, codigo: 0, salida: "", ms: 1 }),
    shell: false,
  });
  assert.throws(() => strict.watch("s1", { cmd: "npm test && echo hi", cwd: TMP }), {
    reason: "verificacion",
    message: /escalation\.shellCommands/,
  });
  assert.equal(strict.check("npm test"), null);
  assert.match(strict.check("a | b") ?? "", /escalation\.shellCommands/);
  const open = createEscalation({
    manager,
    verify: async () => ({ ok: true, codigo: 0, salida: "", ms: 1 }),
    shell: true,
  });
  assert.equal(open.watch("s2", { cmd: "npm test && echo hi", cwd: TMP }).estado, "trabajando");
});

test("resolveExecutable: an absolute path stays; npm maps to node plus npm-cli.js; a missing tool names the cause", () => {
  assert.deepEqual(resolveExecutable(NODE, [], TMP, process.env), { ok: true, exe: NODE, args: [] });
  const npm = resolveExecutable("npm", ["--version"], TMP, process.env);
  assert.equal(npm.ok, true);
  if (npm.ok) {
    assert.equal(npm.exe, NODE);
    assert.match(npm.args[0] ?? "", /npm-cli\.js$/);
    assert.ok(path.isAbsolute(npm.args[0] ?? ""));
    assert.equal(npm.args[1], "--version");
  }
  const none = resolveExecutable("definitely-not-a-tool-xyz", [], TMP, { PATH: TMP });
  assert.equal(none.ok, false);
  assert.match(none.ok ? "" : none.reason, /definitely-not-a-tool-xyz/);
});

test("resolveExecutable: a .cmd script cannot run without a shell and says how to allow one", {
  skip: process.platform !== "win32",
}, () => {
  const dir = path.join(TMP, "cmdtool");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "fake.cmd"), "@echo off\r\necho hi\r\n");
  const r = resolveExecutable("fake", [], TMP, { PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, /\.cmd/);
  assert.match(r.ok ? "" : r.reason, /escalation\.shellCommands/);
  fs.writeFileSync(path.join(dir, "real.exe"), "x");
  const exe = resolveExecutable("real", ["a"], TMP, { PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" });
  assert.deepEqual(exe, { ok: true, exe: path.join(dir, "real.exe"), args: ["a"] });
});

test("runVerification without a shell: an executable with arguments runs; npm --version works", async () => {
  fs.writeFileSync(path.join(TMP, "ok.txt"), "x");
  const ok = await runVerification(`"${NODE}" -e "process.exit(require('fs').existsSync('ok.txt')?0:1)"`, TMP, 60_000, {
    shell: false,
  });
  assert.equal(ok.ok, true);
  const npm = await runVerification("npm --version", TMP, 60_000, { shell: false });
  assert.equal(npm.ok, true, npm.salida);
  assert.match(npm.salida, /^\d+\.\d+\.\d+/);
});

test("runVerification without a shell: shell syntax is refused and nothing of the command runs", async () => {
  const marker = path.join(TMP, "marker.txt");
  const cmd = `"${NODE}" -e "require('fs').writeFileSync('marker.txt','x')" && echo done`;
  const r = await runVerification(cmd, TMP, 60_000, { shell: false });
  assert.equal(r.ok, false);
  assert.equal(r.codigo, "shell");
  assert.match(r.salida, /&&/);
  assert.match(r.salida, /escalation\.shellCommands/);
  assert.equal(fs.existsSync(marker), false, "the first command did not run");
});

test("runVerification with the setting on: the same command runs through the shell", async () => {
  const marker = path.join(TMP, "marker2.txt");
  const r = await runVerification(
    `"${NODE}" -e "require('fs').writeFileSync('marker2.txt','x')" && echo done`,
    TMP,
    60_000,
    { shell: true },
  );
  assert.equal(r.ok, true, r.salida);
  assert.match(r.salida, /done/);
  assert.equal(fs.existsSync(marker), true);
});

test("runVerification without a shell: an unknown tool fails with the cause, not a crash", async () => {
  const r = await runVerification("definitely-not-a-tool-xyz --x", TMP, 60_000, { shell: false });
  assert.equal(r.ok, false);
  assert.match(r.salida, /definitely-not-a-tool-xyz/);
});
