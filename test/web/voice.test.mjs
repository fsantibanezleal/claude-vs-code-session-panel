// Jarvis's voice (src/web/js/voice.js, upstream test/voz.test.mjs of feat/jefe 61ce1ed): wake word, text to read aloud and
// dictated answers; plus the rules of this port: voice needs Jarvis and a secure context, an answer by voice needs the
// approvals switch and carries the request id, hands-free shows a listening indicator. Pure functions: no microphone and
// no speech here.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asksByVoice,
  chatOfReply,
  forSpeech,
  interpret,
  listeningIndicator,
  spokenQuestion,
  voiceAnswer,
  voiceFeatures,
  wakeWord,
} from "../../src/web/js/voice.js";

test("wakeWord: only attends what starts with Jarvis (and its typical transcriptions)", () => {
  assert.equal(wakeWord("Jarvis, ¿qué me espera?"), "¿qué me espera?");
  assert.equal(wakeWord("oye yarvis archiva los de ayer"), "archiva los de ayer");
  assert.equal(wakeWord("Jarvis"), "");
  assert.equal(wakeWord("le dije a Jarvis que no"), null);
  assert.equal(wakeWord("qué hora es"), null);
});

test("forSpeech: no markdown, code, tables or ids; links with their name; cuts what is long", () => {
  const md =
    "## Estado\n- **2** sesiones `trabajando`\n| a | b |\n|---|---|\n```bash\nnode x\n```\n[Abrir chat](/?chat=00000000-0000-4000-8000-000000000000) en alertas_trazabilidad";
  const t = forSpeech(md);
  assert.doesNotMatch(t, /[#*`|]|00000000|\/\?chat/);
  assert.match(t, /2 sesiones trabajando\./);
  assert.match(t, /código en el chat/);
  assert.match(t, /en alertas trazabilidad/);
  assert.doesNotMatch(t, /Abrir chat/);
  const long = forSpeech("Una frase bastante larga para probar. ".repeat(30));
  assert.ok(long.length < 520);
  assert.match(long, /El resto está en el chat\.$/);
});

test("interpret: yes/no for permissions; nothing clear is null", () => {
  const p = { kind: "command" };
  assert.deepEqual(interpret("Sí, dale", p)?.decision, "aprobar");
  assert.deepEqual(/** @type {{ keys: string[] }} */ (interpret("Sí, dale", p)).keys, ["1"]);
  assert.deepEqual(/** @type {{ keys: string[] }} */ (interpret("apruébalo", p)).keys, ["1"]);
  assert.deepEqual(/** @type {{ keys: string[] }} */ (interpret("no, espera", p)).keys, ["2"]);
  assert.equal(interpret("mmm qué hace eso", p), null);
});

/**
 * @param {string[]} ops
 * @param {{ multiSelect?: boolean }} [extra]
 */
const q = (ops, extra = {}) => ({
  kind: "choice",
  questions: [{ question: "¿Lo lanzo?", options: ops.map((label) => ({ label })), ...extra }],
});
/** @param {ReturnType<typeof interpret>} r */
const picked = (r) => (r && "options" in r ? r.options : undefined);

test("interpret: questions by label, number or yes/no; several questions are answered on the screen", () => {
  const yn = q(["Sí, lánzala", "No, espera"]);
  assert.deepEqual(picked(interpret("sí", yn)), ["Sí, lánzala"]);
  assert.deepEqual(picked(interpret("no", yn)), ["No, espera"]);
  const three = q(["Alertas", "Follow up", "Herramientas"]);
  assert.deepEqual(picked(interpret("la segunda", three)), ["Follow up"]);
  assert.deepEqual(picked(interpret("herramientas", three)), ["Herramientas"]);
  assert.equal(interpret("cualquiera", three), null);
  assert.equal(interpret("sí", q(["A", "B"], { multiSelect: true })), null);
});

test("spokenQuestion and chatOfReply", () => {
  assert.match(spokenQuestion(q(["A", "B"])), /¿Lo lanzo\? 1: A\. 2: B\./);
  assert.match(
    spokenQuestion({ kind: "command", summary: "x", detail: { description: "Archivar el chat de ayer" } }),
    /permiso para: Archivar el chat de ayer\. ¿Apruebo\?/,
  );
  assert.equal(
    chatOfReply("listo [Abrir chat](/?chat=00000000-0000-4000-8000-000000000000)"),
    "00000000-0000-4000-8000-000000000000",
  );
  assert.equal(chatOfReply("sin enlace"), null);
});

test("voiceFeatures: voice needs voice.enabled and Jarvis, speech support and a secure context; approvals their own switch", () => {
  const ALL = { voz: true, jarvis: true, voz_permisos: true };
  const PC = { speech: true, secure: true };
  assert.deepEqual(voiceFeatures({}, PC), { dictation: false, approvals: false }, "everything off by default");
  assert.deepEqual(voiceFeatures({ voz: true }, PC), { dictation: false, approvals: false }, "no Jarvis to talk to");
  assert.deepEqual(
    voiceFeatures({ voz: true, jarvis: true }, PC),
    { dictation: true, approvals: false },
    "approvals are a second switch",
  );
  assert.deepEqual(
    voiceFeatures({ jarvis: true, voz_permisos: true }, PC),
    { dictation: false, approvals: false },
    "approvals need voice",
  );
  assert.deepEqual(voiceFeatures(ALL, PC), { dictation: true, approvals: true });
  assert.deepEqual(
    voiceFeatures(ALL, { speech: true, secure: false }),
    { dictation: false, approvals: false },
    "the phone on the home Wi-Fi is plain http: no voice",
  );
  assert.deepEqual(
    voiceFeatures(ALL, { speech: false, secure: true }),
    { dictation: false, approvals: false },
    "no speech support: the controls stay hidden",
  );
});

test("voiceAnswer: only with the approvals switch, only for the prompt on screen (its request id travels), never a guess", () => {
  const pending = { kind: "command", request_id: "req-7", summary: "Borrar" };
  const yes = voiceAnswer("sí, dale", pending, true);
  assert.deepEqual(yes?.body, { keys: ["1"], expect: "req-7", por_voz: true });
  assert.equal(yes?.decision, "aprobar");
  assert.deepEqual(voiceAnswer("no", pending, true)?.body, { keys: ["2"], expect: "req-7", por_voz: true });
  assert.equal(voiceAnswer("sí", pending, false), null, "approvals off: the voice answers nothing");
  assert.equal(voiceAnswer("sí", { kind: "command" }, true), null, "no request id: nothing to bind the answer to");
  assert.equal(voiceAnswer("mmm", pending, true), null, "not clear: asks again");
  assert.equal(voiceAnswer("sí", null, true), null);
  const choice = voiceAnswer("la segunda", { ...q(["Alertas", "Follow up"]), request_id: "req-8" }, true);
  assert.deepEqual(choice?.body, { options: ["Follow up"], expect: "req-8", por_voz: true });
  assert.equal(asksByVoice(pending, true), true);
  assert.equal(asksByVoice(pending, false), false, "with approvals off it never asks aloud");
  assert.equal(asksByVoice({ kind: "command" }, true), false);
});

test("listeningIndicator: hands-free is always visible while it is on; push to talk only while it listens", () => {
  assert.deepEqual(listeningIndicator(true, "idle"), { visible: true, listening: true });
  assert.deepEqual(listeningIndicator(false, "idle"), { visible: false, listening: false });
  assert.deepEqual(listeningIndicator(false, "listening"), { visible: true, listening: true });
  assert.deepEqual(listeningIndicator(true, "speaking"), { visible: true, listening: false });
});
