// QR encoder (src/server/qr.mjs). The first case is upstream's (test/lan.test.mjs, 7a36f80). The golden hashes are the
// matrices of upstream's encoder (qr.mjs of its commit aae2b00, which its author checked against OpenCV's decoder) for four
// inputs that cover versions 1, 5, 6 and 9, so a change to the port that alters a single module fails here.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { qrMatrix, qrSvg } from "../../src/server/qr.mjs";

const IP = "192.168.1.50";

test("qr: size by version, finders in the three corners and an SVG with a quiet zone", () => {
  const q = qrMatrix(`http://${IP}:7820/emparejar?c=${"a".repeat(32)}`);
  assert.equal(q.size, q.version * 4 + 17);
  const finder = (/** @type {number} */ x0, /** @type {number} */ y0) =>
    [0, 1, 2, 3, 4, 5, 6].every(
      (d) => q.modules[y0][x0 + d] && q.modules[y0 + 6][x0 + d] && q.modules[y0 + d][x0] && q.modules[y0 + d][x0 + 6],
    );
  assert.ok(finder(0, 0) && finder(q.size - 7, 0) && finder(0, q.size - 7));
  assert.equal(q.modules[q.size - 8][8], true, "fixed dark module");
  assert.match(qrSvg("hola"), /viewBox="0 0 29 29"/);
  assert.throws(() => qrMatrix("x".repeat(200)), /demasiado largo/);
});

test("qr: the matrix is the one upstream's encoder draws, bit for bit", () => {
  /** @type {[string, number, number, string][]} */
  const golden = [
    ["hola", 1, 2, "c7f01e87d09879058754b0a67a09415b3e5e2021b09dc0145add66cfc8c503ba"],
    [
      `http://${IP}:7820/emparejar?c=${"a".repeat(32)}`,
      5,
      4,
      "44168d3770114fc36dceb531443a6b3b0944f313cb7ff72f47bda3d6dc487dca",
    ],
    ["x".repeat(100), 6, 0, "898a791db8daf87950e6fd89cebf33096e6b40e0b49b39bdd015fdd3c07d3ec9"],
    ["y".repeat(180), 9, 1, "5c4477b494bd6ca2f450720852614d517c6091cbf9c29e4cc2f203f92f70e0ac"],
  ];
  for (const [text, version, mask, hash] of golden) {
    const q = qrMatrix(text);
    assert.equal(q.version, version, `version of ${text.length} bytes`);
    assert.equal(q.mask, mask, `mask of ${text.length} bytes`);
    const rows = q.modules.map((r) => r.map((c) => (c ? "1" : "0")).join("")).join("\n");
    assert.equal(crypto.createHash("sha256").update(rows).digest("hex"), hash, `matrix of ${text.length} bytes`);
  }
});

test("qr: the SVG draws every dark module once and nothing else", () => {
  const q = qrMatrix("hola");
  const svg = qrSvg("hola");
  const dark = q.modules.flat().filter(Boolean).length;
  assert.equal((svg.match(/h1v1h-1z/g) ?? []).length, dark);
  assert.ok(!/<script|on\w+=/i.test(svg));
});
