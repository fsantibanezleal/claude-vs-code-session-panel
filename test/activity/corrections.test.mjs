// The scan records which of your prompts correct Claude (upstream db69f00 RE_CORRECCION and `correcciones`): a rough
// quality signal for comparing models. Narrow on purpose: normal requests must not count.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "corrections-test-"));
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const { RE_CORRECCION, scanEvents } = await import("../../src/activity/activity.mjs");

test("RE_CORRECCION matches a prompt that starts by saying something is wrong", () => {
  for (const t of [
    "no, está mal",
    "No funciona",
    "sigue fallando el test",
    "Error: no compila",
    "te equivocaste de archivo",
    "  eso no era lo que pedí",
    "de nuevo falla",
    "incorrecto",
  ])
    assert.ok(RE_CORRECCION.test(t), t);
});

test("RE_CORRECCION leaves normal requests alone", () => {
  for (const t of [
    "agrega un botón",
    "nota: revisa el archivo",
    "normalmente lo hago así",
    "muy bien, sigue",
    "Dime por qué no funciona el login", // not at the start
    "nopal es una planta",
  ])
    assert.equal(RE_CORRECCION.test(t), false, t);
});

test("scanEvents lists the times of the prompts that correct Claude, among all the prompts", () => {
  const file = path.join(DIR, "t.jsonl");
  /**
   * @param {string} ts
   * @param {string} text
   */
  const user = (ts, text) =>
    JSON.stringify({ type: "user", timestamp: ts, message: { role: "user", content: text }, pad: "x".repeat(40) });
  fs.writeFileSync(
    file,
    `${[
      user("2026-12-01T10:00:00Z", "agrega un botón"),
      user("2026-12-01T10:05:00Z", "no, está mal: sigue fallando"),
      user("2026-12-01T10:10:00Z", "gracias, ahora el footer"),
      user("2026-12-01T10:15:00Z", "otra vez el mismo error"),
    ].join("\n")}\n`,
  );
  const st = scanEvents(file);
  assert.deepEqual(st?.prompts, [
    "2026-12-01T10:00:00Z",
    "2026-12-01T10:05:00Z",
    "2026-12-01T10:10:00Z",
    "2026-12-01T10:15:00Z",
  ]);
  assert.deepEqual(st?.correcciones, ["2026-12-01T10:05:00Z", "2026-12-01T10:15:00Z"]);
  // Appending reads only the new lines and keeps the earlier ones.
  fs.appendFileSync(file, `${user("2026-12-01T10:20:00Z", "falló otra vez")}\n`);
  assert.equal(scanEvents(file)?.correcciones.length, 3);
});
