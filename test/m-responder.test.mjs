// Versión del celular (src/static/m-responder.js): cada control de aprobar, rechazar o elegir lleva el id del pedido que
// se ve y el toque lo manda como `expect`. Funciones puras: sin DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { botonesAprobar, botonesOpcion, cuerpoRespuesta } from "../src/static/m-responder.js";

const ICO = { check: "<i>ok</i>", x: "<i>x</i>" };
const SID = "aaaaaaaa-0000-4000-8000-000000000001";
const PREGUNTA = { question: "¿Color?", options: [{ label: "Rojo", description: "el cálido" }, { label: "Azul" }] };
const botones = (html) => [...html.matchAll(/<button [^>]*>/g)].map((m) => m[0]);

test("precondición: aprobar y rechazar traen sus teclas y su sesión; cada opción su etiqueta", () => {
  const b = botones(botonesAprobar(SID, "toolu_1", ICO));
  assert.equal(b.length, 2);
  assert.match(b[0], /data-keys="1"/); assert.match(b[1], /data-keys="2"/);
  assert.ok(b.every((x) => x.includes(`data-sid="${SID}"`)));
  const o = botones(botonesOpcion(PREGUNTA, SID, "toolu_1"));
  assert.deepEqual(o.map((x) => x.match(/data-opt="([^"]+)"/)[1]), ["Rojo", "Azul"]);
});

test("aprobar, rechazar y cada opción llevan el id del pedido que se ve", () => {
  const todos = [...botones(botonesAprobar(SID, "toolu_1", ICO)), ...botones(botonesOpcion(PREGUNTA, SID, "toolu_1"))];
  assert.equal(todos.length, 4);
  for (const b of todos) assert.match(b, /data-expect="toolu_1"/, b);
});

test("sin id de pedido conocido no hay data-expect (el servidor responde como antes)", () => {
  for (const b of [...botones(botonesAprobar(SID, undefined, ICO)), ...botones(botonesOpcion(PREGUNTA, SID, null))]) assert.doesNotMatch(b, /data-expect/);
});

test("el id se escapa: no puede salirse del atributo", () => {
  const [b] = botones(botonesAprobar(SID, 'x" onclick="boom', ICO));
  assert.doesNotMatch(b, /onclick="boom/);
  assert.match(b, /data-expect="x&quot; onclick=&quot;boom"/);
});

test("el cuerpo del toque manda el id como expect, con las teclas o con la opción", () => {
  assert.deepEqual(cuerpoRespuesta({ keys: "1", expect: "toolu_1" }), { keys: ["1"], expect: "toolu_1" });
  assert.deepEqual(cuerpoRespuesta({ opt: "Azul", expect: "toolu_1" }), { options: ["Azul"], expect: "toolu_1" });
  assert.deepEqual(cuerpoRespuesta({ keys: "2" }), { keys: ["2"] });
});
