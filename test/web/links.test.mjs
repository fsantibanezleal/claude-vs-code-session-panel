// Pure link checks of the front end: no DOM, so they run under node:test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveDocLink } from "../../src/web/js/links.js";

/** @param {string} p */
const toUrl = (p) => `/ver/${p}`;

test("a document link resolves only when relative, under the document folder", () => {
  assert.equal(resolveDocLink("C:/docs", "img/a.png", toUrl), "/ver/C:/docs/img/a.png");
  assert.equal(resolveDocLink("C:/docs", "/api/x", toUrl), null);
  assert.equal(resolveDocLink("C:/docs", "//host/x", toUrl), null);
});

import { lru } from "../../src/web/js/lru.js";

test("lru evicts the oldest entry and a hit refreshes it", () => {
  const c = lru(2);
  c.set("a", 1);
  c.set("b", 2);
  c.get("a");
  c.set("c", 3);
  assert.equal(c.get("b"), undefined);
  assert.equal(c.get("a"), 1);
  assert.equal(c.get("c"), 3);
});
