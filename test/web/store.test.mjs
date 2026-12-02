// store.js reads localStorage and matchMedia when imported: stub them, then import.
import assert from "node:assert/strict";
import { test } from "node:test";

/** @type {Map<string, string>} */
const mem = new Map();
const g = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis));
g.localStorage = {
  getItem: (/** @type {string} */ k) => mem.get(k) ?? null,
  setItem: (/** @type {string} */ k, /** @type {string} */ v) => mem.set(k, v),
  removeItem: (/** @type {string} */ k) => mem.delete(k),
};
g.matchMedia = () => ({ matches: false, addEventListener() {} });
// A computed specifier keeps the browser-only module out of the Node type-check project (it needs the DOM types).
const storeUrl = new URL("../../src/web/js/store.js", import.meta.url).href;
const { cleanImported, projectColor, settings } = await import(storeUrl);

test("cleanImported drops project colors that are not #rrggbb", () => {
  const out = cleanImported({ projectColors: { a: "#12abEF", b: 'red;"><img src=x onerror=1>', c: "#fff" } });
  assert.deepEqual(out.projectColors, { a: "#12abEF" });
});

test("projectColor ignores a stored value that is not #rrggbb", () => {
  settings.projectColors.zz = '"><img src=x>';
  assert.match(projectColor("zz"), /^#[0-9a-f]{6}$/i);
  settings.projectColors.yy = "#00ff00";
  assert.equal(projectColor("yy"), "#00ff00");
});

test("chatsEnPanel is off by default and an import keeps it", () => {
  assert.equal(settings.chatsEnPanel, false);
  assert.equal(cleanImported({ chatsEnPanel: true }).chatsEnPanel, true);
  assert.equal(cleanImported({}).chatsEnPanel, false);
});
