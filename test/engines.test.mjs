// node:sqlite works without a flag from Node 22.13 (22.5 to 22.12 need --experimental-sqlite, which the panel never
// passes), so the declared minimum, the launcher check and the docs must say 22.13.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

test("package.json engines.node is >=22.13.0", () => {
  assert.equal(JSON.parse(read("package.json")).engines.node, ">=22.13.0");
});

test("scripts/panel.ps1 refuses Node older than 22.13", () => {
  const ps1 = read("scripts/panel.ps1");
  assert.match(ps1, /-lt 13/, "the minor version check is 13");
  assert.ok(ps1.includes("22.13"), "the messages name 22.13");
  assert.ok(!ps1.includes("22.5"), "no stale 22.5 left");
});

test("the docs name the same minimum", () => {
  for (const f of ["README.md", "docs/guia-de-uso.md"]) {
    assert.ok(read(f).includes("22.13"), `${f} names 22.13`);
    assert.ok(!/22\.5/.test(read(f)), `${f} has no stale 22.5`);
  }
});
