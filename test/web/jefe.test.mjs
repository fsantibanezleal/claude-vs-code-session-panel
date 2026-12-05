// The Jefe planning functions (src/web/js/jefe.js): pure, so they load in Node (the CLI uses them) and are tested here;
// and the rules of the page: the phone page carries no voice.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { describe, engineFor, jefeReason, launchOption, launchTasks, promptFor } from "../../src/web/js/jefe.js";

const read = (/** @type {string} */ f) => fs.readFileSync(new URL(`../../src/web/${f}`, import.meta.url), "utf8");
/** @typedef {import("../../src/web/js/jefe.js").JefeOption} JefeOption */

const INFO = /** @type {import("../../src/web/js/project-types.js").Project} */ (
  /** @type {unknown} */ ({
    slug: "demo",
    title: "Demo",
    ficha_path: "P/demo/ficha.md",
    perfil: null,
    instrucciones: { exists: false },
    historias: [{ id: 11 }],
  })
);

test("the planning module imports nothing browser-specific (it loads in Node and moves to a shared package)", () => {
  const src = read("js/jefe.js");
  const imports = [...src.matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ["./profiles.js", "./prompts-core.js"]);
  assert.doesNotMatch(src, /\b(document|window|localStorage|navigator|location)\b/, "no DOM use");
  assert.match(src, /suite moves it to a shared package/);
  for (const dep of ["js/profiles.js", "js/prompts-core.js"])
    assert.doesNotMatch(read(dep), /^import /m, `${dep} imports nothing`);
});

test("describe: title and detail of each action", () => {
  assert.deepEqual(describe({ accion: "suelto" }), { titulo: "Chat suelto", detalle: "Sin proyecto" });
  assert.deepEqual(describe({ accion: "seguir_hilo", proyecto: "demo", hilo: "a" }), {
    titulo: "demo · a",
    detalle: "Seguir este hilo",
  });
  assert.deepEqual(describe({ accion: "hilo_nuevo", proyecto: "demo", hilo_nuevo: "b" }), {
    titulo: "demo · b",
    detalle: "Hilo nuevo",
  });
  assert.deepEqual(describe({ accion: "retomar", proyecto: "demo" }), {
    titulo: "demo",
    detalle: "Retomar el proyecto",
  });
  assert.match(
    describe({ accion: "enviar_chat", chat: "abcdef0123", chat_titulo: "Alertas", chat_estado: "trabajando" }).detalle,
    /queda en cola/,
  );
});

test("promptFor: the panel's text for the action plus what was written; a loose chat is just the message", () => {
  assert.equal(promptFor(" hola ", { accion: "suelto" }), "hola");
  assert.equal(promptFor("hola", { accion: "enviar_chat", chat: "x" }), "hola");
  assert.match(
    promptFor("sigue", { accion: "seguir_hilo", proyecto: "demo", hilo: "a", info: INFO }),
    /^Proyecto demo, sigo el hilo a\. Lee la ficha y hilos\/a\.md\..*\n\nsigue$/s,
  );
  assert.match(
    promptFor("haz x", { accion: "hilo_nuevo", proyecto: "demo", hilo_nuevo: "b", info: INFO }),
    /hilo b \(nuevo\).*Objetivo: haz x$/s,
  );
  assert.match(
    promptFor("armalo", { accion: "proyecto_nuevo", proyecto_nuevo: "nuevo", info: { ...INFO, slug: "nuevo" } }),
    /^Proyecto nuevo \(nuevo\)\. Lee la ficha .* Objetivo: armalo$/s,
  );
  assert.match(
    promptFor("qué sigue", { accion: "retomar", proyecto: "demo", info: INFO }),
    /^Proyecto demo\. Lee la ficha .*\n\nqué sigue$/s,
  );
});

test("engineFor: the project's profile wins; otherwise the one the words suggest", () => {
  const withProfile = engineFor("cualquier cosa", { accion: "retomar", info: { ...INFO, perfil: "mecanica" } });
  assert.equal(typeof withProfile.model, "string");
  const bare = engineFor("cualquier cosa", { accion: "suelto" });
  assert.ok(bare.model && bare.effort);
});

test("launchOption posts to /api/jefe/lanzar without the info and the confidence; launchTasks goes one after another", async () => {
  /** @type {{ url: string, body: Record<string, unknown> }[]} */
  const calls = [];
  const post = async (/** @type {string} */ url, /** @type {Record<string, unknown>} */ body) => {
    calls.push({ url, body });
    return { ok: true, session_id: `s${calls.length}` };
  };
  /** @type {JefeOption} */
  const o = { accion: "retomar", proyecto: "demo", info: INFO, confianza: 0.9, cwd: "C:\\x" };
  const r = await launchOption(post, "hola", o);
  assert.equal(r.session_id, "s1");
  const first = calls[0];
  assert.equal(first?.url, "/api/jefe/lanzar");
  assert.deepEqual(Object.keys(first?.body.opcion ?? {}).sort(), ["accion", "cwd", "proyecto"]);
  assert.equal(first?.body.cwd, "C:\\x");
  assert.match(String(first?.body.prompt), /hola$/);
  const res = await launchTasks(post, [
    { texto: "a", decision: { accion: "suelto" } },
    { texto: "b", decision: { accion: "suelto" } },
  ]);
  assert.deepEqual(
    res.map((x) => x.r.session_id),
    ["s2", "s3"],
  );
});

test("jefeReason words the codes of the Jefe and Jarvis routes", () => {
  assert.match(jefeReason({ reason: "jefe_desactivado" }), /apagado/);
  assert.match(jefeReason({ reason: "jarvis_desactivado" }), /apagado/);
  assert.equal(jefeReason({ reason: "algo_raro" }), "algo_raro");
  assert.equal(jefeReason(null), "error");
});

test("the phone page carries no voice: no microphone, no speech, no voice modules", () => {
  for (const f of ["mobile.html", "js/mobile.js"]) {
    const src = read(f);
    assert.doesNotMatch(
      src,
      /voice-pc|voice\.js|SpeechRecognition|webkitSpeechRecognition|speechSynthesis|getUserMedia/,
      f,
    );
  }
});

test("the hands-free tooltip keeps upstream's wording (feat/jefe 61ce1ed): interface text stays as it was written", () => {
  assert.match(
    read("js/jefe-dialog.js"),
    /<label title="Escucha siempre y atiende lo que empieza con «Jarvis…»"><input type="checkbox" name="manos">/,
  );
});
