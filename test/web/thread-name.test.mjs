// The thread name the play button of a next step proposes (src/web/js/thread-name.js; upstream 03d684c nombreHilo).
import assert from "node:assert/strict";
import { test } from "node:test";
import { threadName } from "../../src/web/js/thread-name.js";

test("a step becomes a short lowercase name without accents or filler words", () => {
  assert.equal(
    threadName("Probar auto-aceptar con un permiso real"),
    "probar-auto-aceptar-permiso-real",
    "the example of the upstream comment",
  );
  assert.equal(threadName("Definir el primer hilo de trabajo."), "definir-primer-hilo-trabajo");
  assert.equal(threadName("Añadir validación de **entradas** y `tests`"), "anadir-validacion-entradas-tests");
});

test("a markdown link is dropped whole (text and address) and the name is bounded", () => {
  assert.equal(threadName("Revisar [la guía](https://example.test/x) hoy"), "revisar-hoy");
  const long = threadName("uno dos tres cuatro cinco seis siete");
  assert.equal(long, "uno-dos-tres-cuatro-cinco", "at most five words");
  assert.ok(threadName("a".repeat(120)).length <= 50, "at most 50 characters");
});

test("nothing usable gives an empty name (the dialog leaves it for the person)", () => {
  assert.equal(threadName(""), "");
  assert.equal(threadName(null), "");
  assert.equal(threadName(undefined), "");
  assert.equal(threadName("de la y el"), "");
  assert.equal(threadName("¿¿??"), "");
});
