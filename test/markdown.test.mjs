// Markdown del panel (src/static/markdown.js): funcion pura, sin DOM, corre bajo node:test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "../src/static/markdown.js";

test("una imagen remota se muestra como enlace, nunca como <img> que se descarga al mostrar el mensaje", () => {
  const html = renderMarkdown("![grafico](https://evil.example/p.png?d=SECRETO)");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a href="https:\/\/evil\.example\/p\.png\?d=SECRETO"[^>]*>grafico<\/a>/);
});

test("una imagen remota sin texto alternativo muestra su URL como enlace", () => {
  const html = renderMarkdown("![](http://evil.example/p.png)");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a href="http:\/\/evil\.example\/p\.png"[^>]*>http:\/\/evil\.example\/p\.png<\/a>/);
});

test("una imagen local que resuelve el llamador sigue mostrandose en linea", () => {
  const html = renderMarkdown("![diagrama](img/a.png)", { resolve: (u) => `/ver/w/${u}` });
  assert.match(html, /<img alt="diagrama" src="\/ver\/w\/img\/a\.png">/);
});

test("una imagen sin resolver queda como texto sin enlace", () => {
  const html = renderMarkdown("![diagrama](img/a.png)");
  assert.doesNotMatch(html, /<img|<a /);
  assert.match(html, /<span class="ref"[^>]*>diagrama<\/span>/);
});

test("los enlaces normales no cambian", () => {
  const html = renderMarkdown("[doc](https://example.test/x)");
  assert.match(html, /<a href="https:\/\/example\.test\/x" target="_blank" rel="noopener">doc<\/a>/);
});

test("una imagen con URL sin esquema (//host) tambien es remota, aunque el llamador la deje pasar", () => {
  const html = renderMarkdown("![x](//evil.example/p.png)", { resolve: (u) => (u.startsWith("/") ? u : null) });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a href="\/\/evil\.example\/p\.png"[^>]*>x<\/a>/);
});

test("/\\host y \\\\host tambien son remotas: el navegador las lee como //host", () => {
  // El visor deja pasar tal cual lo que empieza con "/" (viewer.js), asi que "/\host" llegaria a <img src>.
  for (const u of ["/\\evil.example/p.png", "\\\\evil.example/p.png", "\\/evil.example/p.png"]) {
    const html = renderMarkdown(`![x](${u})`, { resolve: (v) => (v.startsWith("/") ? v : `/ver/w/${v}`) });
    assert.doesNotMatch(html, /<img/, u);
  }
});
