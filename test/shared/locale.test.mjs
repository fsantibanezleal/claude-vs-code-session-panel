// Dates and number formats follow the machine (review finding D5, 2026-11-30): the scribe stamped America/Santiago
// time on every machine, the card dates and the daily summary used the UTC day, and es-CL was hard-coded.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { localDay, localMinute } from "../../src/sessions/text.mjs";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "locale-test-"));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const CONFIG = fileURLToPath(new URL("../../src/config.mjs", import.meta.url));

test("localDay and localMinute use the local calendar, not the UTC one", () => {
  // 23:30 local: west of UTC this is already the next day in UTC, east of UTC local midnight is the previous UTC day.
  const late = new Date(2026, 11, 1, 23, 30);
  assert.equal(localDay(late), "2026-12-01");
  assert.equal(localMinute(late), "2026-12-01 23:30");
  const early = new Date(2026, 0, 2, 0, 5);
  assert.equal(localDay(early), "2026-01-02");
  assert.equal(localMinute(early), "2026-01-02 00:05");
});

/**
 * LOCALE as the config module resolves it in a fresh process.
 * @param {Record<string, string>} env
 */
function localeWith(env) {
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(pathToFileURL(CONFIG).href)}); console.log(JSON.stringify([m.LOCALE, m.publicConfig().locale]));`,
    ],
    {
      env: { ...process.env, PANEL_CONFIG: path.join(DIR, "no-config.json"), PANEL_LOCALE: "", ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return JSON.parse(out.trim().split("\n").pop() ?? "[]");
}

test("the locale defaults to es-CL and reaches the page config", () => {
  assert.deepEqual(localeWith({}), ["es-CL", "es-CL"]);
});

test("PANEL_LOCALE picks another supported locale", () => {
  assert.deepEqual(localeWith({ PANEL_LOCALE: "en-US" }), ["en-US", "en-US"]);
});

test("an invalid locale falls back to es-CL", () => {
  assert.deepEqual(localeWith({ PANEL_LOCALE: "not a locale!" }), ["es-CL", "es-CL"]);
});

test("the config file's locale is used", () => {
  const file = path.join(DIR, "config.json");
  fs.writeFileSync(file, JSON.stringify({ locale: "es-ES" }));
  assert.deepEqual(localeWith({ PANEL_CONFIG: file }), ["es-ES", "es-ES"]);
});
