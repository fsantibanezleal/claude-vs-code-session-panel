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

test("only the two vscode:// forms the panel uses become links", () => {
  const bad = renderMarkdown("[x](vscode://other.ext/run)");
  assert.doesNotMatch(bad, /<a /);
  assert.match(bad, /class="ref"/);
  assert.match(
    renderMarkdown("[x](vscode://anthropic.claude-code/open?session=abc)"),
    /<a href="vscode:\/\/anthropic\.claude-code\/open\?session=abc"/,
  );
  assert.match(renderMarkdown("[x](VSCODE://file/C:/a.md)"), /<a href="VSCODE:\/\/file\/C:\/a\.md"/);
});

test("a link to a conversation of the panel (the ones Jarvis leaves) stays in the page; a malformed one does not", () => {
  const id = "00000000-0000-4000-8000-000000000000";
  assert.match(
    renderMarkdown(`[Abrir chat](/?chat=${id})`),
    /<a href="\/\?chat=00000000-0000-4000-8000-000000000000" class="chatlink">Abrir chat<\/a>/,
  );
  const bad = renderMarkdown("[x](/?chat=javascript:alert(1))");
  assert.doesNotMatch(bad, /<a /);
});

test("20000 leading > render without throwing and nest at most 6 blockquotes", () => {
  const html = renderMarkdown(`${">".repeat(20000)} deep`);
  assert.equal((html.match(/<blockquote>/g) ?? []).length, 6);
  assert.match(html, /deep/);
});

test("bold is linear: 20000 repetitions of '**a ' render fast", () => {
  const src = "**a ".repeat(20000);
  const t0 = performance.now();
  renderMarkdown(src);
  assert.ok(performance.now() - t0 < 200, `took ${performance.now() - t0} ms`);
});

test("normal bold still renders", () => {
  assert.match(renderMarkdown("**bold** text"), /<strong>bold<\/strong> text/);
});
