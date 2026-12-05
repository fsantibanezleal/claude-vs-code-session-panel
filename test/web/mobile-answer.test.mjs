// The phone's approve, reject and choose controls (src/web/js/mobile-answer.js, port review F1): every control carries the
// id of the request the person reviewed and sends it as `expect`, as the desktop page does (permissions.js), so a stale
// tap is answered "changed" by the server instead of approving a prompt nobody saw. Pure functions: no DOM.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerBody, approveButtons, optionButtons } from "../../src/web/js/mobile-answer.js";

const ICONS = { check: "<i>ok</i>", x: "<i>no</i>" };
const REQ = "toolu_01ABC";

/** A button element's data-* attributes, parsed from the markup the way the browser's dataset would read them. @param {string} html */
function buttons(html) {
  return [...html.matchAll(/<button\b([^>]*)>/g)].map((m) => {
    /** @type {Record<string, string>} */
    const d = {};
    for (const a of (m[1] ?? "").matchAll(/data-([\w-]+)="([^"]*)"/g)) d[a[1] ?? ""] = a[2] ?? "";
    return d;
  });
}

test("approve and reject: both buttons carry the reviewed request id", () => {
  const bs = buttons(approveButtons("sid-1", REQ, ICONS));
  assert.equal(bs.length, 2);
  assert.deepEqual(
    bs.map((b) => b.keys),
    ["1", "2"],
  );
  for (const b of bs) assert.equal(b.expect, REQ);
});

test("choose: every option button carries the reviewed request id", () => {
  const q = { question: "?", header: null, multiSelect: false, options: [{ label: "Rojo", description: null }] };
  const bs = buttons(optionButtons(q, "sid-1", REQ));
  assert.equal(bs.length, 1);
  assert.equal(bs[0]?.opt, "Rojo");
  assert.equal(bs[0]?.expect, REQ);
});

test("the id is escaped in the markup and no id means no data-expect (the session shows no request to review)", () => {
  assert.match(approveButtons("sid-1", 'a"b', ICONS), /data-expect="a&quot;b"/);
  for (const b of buttons(approveButtons("sid-1", null, ICONS))) assert.equal("expect" in b, false);
});

test("answerBody: the payload of a tap sends expect with the keys or the option", () => {
  assert.deepEqual(answerBody({ keys: "1", expect: REQ }), { keys: ["1"], expect: REQ });
  assert.deepEqual(answerBody({ keys: "2", expect: REQ }), { keys: ["2"], expect: REQ });
  assert.deepEqual(answerBody({ opt: "Rojo", expect: REQ }), { options: ["Rojo"], expect: REQ });
  assert.deepEqual(answerBody({ keys: "1" }), { keys: ["1"] }, "no id: nothing to bind to");
});
