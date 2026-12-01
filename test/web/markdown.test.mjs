// Markdown renderer of the front end (src/web/js/markdown.js): pure, no DOM, so it runs under node:test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderMarkdown } from "../../src/web/js/markdown.js";

test("a link whose label is inline code keeps its label (it rendered as 'undefined' before)", () => {
  const html = renderMarkdown("see [`file.md`](https://example.test/x) now");
  assert.match(html, /<a href="https:\/\/example\.test\/x"[^>]*><code>file\.md<\/code><\/a>/);
  assert.doesNotMatch(html, /undefined/);
});

test("placeholder delimiters inside the text never print undefined", () => {
  assert.doesNotMatch(renderMarkdown("a \u00007\u0000 b and `c`"), /undefined/);
});

test("remote images become links, never an <img> that fetches on display", () => {
  const html = renderMarkdown("![chart](https://evil.example/p.png?d=SECRET)");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a href="https:\/\/evil\.example\/p\.png\?d=SECRET"[^>]*>chart<\/a>/);
});

test("local images resolved by the caller still render inline", () => {
  const html = renderMarkdown("![diagram](img/a.png)", { resolve: (u) => `/ver/C:/w/${u}` });
  assert.match(html, /<img alt="diagram" src="\/ver\/C:\/w\/img\/a\.png">/);
});

test("HTML and dangerous links are escaped, not rendered", () => {
  const html = renderMarkdown('<script>alert(1)</script> [x](javascript:alert(1)) [y"onmouseover="z](https://ok.test)');
  assert.doesNotMatch(html, /<script/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.doesNotMatch(html, /" onmouseover=/);
  assert.match(html, /&lt;script&gt;/);
});
