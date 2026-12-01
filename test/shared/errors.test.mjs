// Caught-value helpers (src/errors.mjs): a catch can receive anything that was thrown.
import assert from "node:assert/strict";
import { test } from "node:test";
import { errorField, errorMessage } from "../../src/errors.mjs";

test("errorMessage: an Error gives its message, anything else its text", () => {
  assert.equal(errorMessage(new Error("boom")), "boom");
  assert.equal(errorMessage("plain"), "plain");
  assert.equal(errorMessage(null), "null");
  assert.equal(errorMessage(undefined), "undefined");
  assert.equal(errorMessage({ code: "E" }), "[object Object]");
});

test("errorField: a property of an object value as text, undefined otherwise", () => {
  assert.equal(errorField(Object.assign(new Error("x"), { code: "ENOENT" }), "code"), "ENOENT");
  assert.equal(errorField({ status: 413 }, "status"), "413");
  assert.equal(errorField({ stderr: null }, "stderr"), undefined);
  assert.equal(errorField(null, "code"), undefined);
  assert.equal(errorField("ENOENT", "code"), undefined);
  assert.equal(errorField({}, "code"), undefined);
});
