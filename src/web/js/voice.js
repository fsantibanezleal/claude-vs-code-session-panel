// Jarvis's voice: pure functions (no DOM) to turn text into speech and to understand what was dictated, and the rules
// of what the voice may do (upstream feat/jefe 61ce1ed; the three rules at the end are this port's). The control of the
// microphone and the speakers is in voice-pc.js. The spoken texts (wake word, yes/no words) are Spanish.

/** Tells Jarvis the message was dictated and that its answer will be read aloud. */
export const VOICE_PREFIX =
  "[por voz: contesta en una o dos frases cortas, sin tablas ni código; se leerá en voz alta]";

/** @param {unknown} s */
const noAccents = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
/** @param {unknown} s */
const clean = (s) =>
  noAccents(s)
    .replace(/[¿?¡!.,;:«»"'()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// How the browser usually transcribes "Jarvis" in Spanish.
const WAKE = /^(?:oye\s+|hey\s+|ok\s+)?(?:jarvis|yarvis|jarbis|yarbis|charvis|jarvi|harvis)\b[\s,.:]*/i;

/**
 * "Jarvis, ¿qué me espera?" becomes "¿qué me espera?". Without the keyword null. Only "Jarvis" is "".
 * @param {unknown} text
 * @returns {string | null}
 */
export function wakeWord(text) {
  const t = String(text ?? "").trim();
  const m = noAccents(t).match(WAKE);
  return m ? t.slice(m[0].length).trim() : null;
}

/**
 * Jarvis's Markdown to text to read aloud: no code, tables or marks; links keep their name. When it is long it reads the
 * first sentences and says the rest is in the chat.
 * @param {unknown} md
 * @param {number} [max]
 */
export function forSpeech(md, max = 450) {
  const t = String(md ?? "")
    .replace(/```[\s\S]*?```/g, " (hay código en el chat) ")
    .replace(/^\s*\|.*\|\s*$/gm, "") // tables
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[[^\]]*\]\(\/\?chat=[^)]*\)/g, "") // the link to the chat is a button, it is not read
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/\*\*|__|~~|\*/g, "")
    .replace(/_/g, " ")
    .replace(/https?:\/\/\S+/g, "el enlace")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/[ \t]+/g, " ")
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/[.!?:;…]$/.test(l) ? l : `${l}.`))
    .join(" ");
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return `${end > 80 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, "")}…`} El resto está en el chat.`;
}

const YES =
  /^(si|sip|dale|ok|okay|okey|ya|claro|hazlo|adelante|aprueba|apruebalo|aprobado|confirmo|confirmado|de acuerdo|perfecto|va|vale|bueno|correcto)\b/;
const NO = /^(no|nop|nones|rechaza|rechazalo|cancela|cancelalo|para|detente|espera|mejor no|todavia no|aun no)\b/;
const ORDINAL = [
  /\b(primer[ao]?|uno|1)\b/,
  /\b(segund[ao]|dos|2)\b/,
  /\b(tercer[ao]?|tres|3)\b/,
  /\b(cuart[ao]|cuatro|4)\b/,
];

/**
 * What is asked of the person: a pending request as GET /api/sesiones/<id>/pendiente answers it for a panel session.
 * @typedef {object} Pending
 * @property {string} kind "choice" | "command" | "edit" | "plan" | "tool"
 * @property {string} [request_id] the id of the request the question is about (a panel session)
 * @property {string} [summary]
 * @property {{ description?: string | null } | null} [detail]
 * @property {{ question?: string, multiSelect?: boolean, options?: { label: string }[] }[]} [questions]
 */
/**
 * The answer to a pending request in the shape POST /api/sesiones/<id>/responder accepts, plus what it decided.
 * @typedef {{ keys: string[], decision: string } | { options: string[], decision: string }} Answer
 */

/**
 * What was said as an answer to the pending request (the shape POST /api/sesiones/<id>/responder accepts), or null when
 * it was not clear (then it asks again; it never guesses).
 * @param {unknown} said
 * @param {Pending | null | undefined} pending
 * @returns {Answer | null}
 */
export function interpret(said, pending) {
  const t = clean(said);
  if (!t || !pending) return null;
  if (pending.kind !== "choice") {
    if (NO.test(t)) return { keys: ["2"], decision: "rechazar" };
    if (YES.test(t)) return { keys: ["1"], decision: "aprobar" };
    return null;
  }
  const q = pending.questions?.[0];
  const ops = (q?.options ?? []).map((o) => o.label);
  if (!ops.length || (pending.questions?.length ?? 0) > 1 || q?.multiSelect) return null; // that is answered on the screen
  const norm = ops.map(clean);
  const exact = norm.findIndex((o) => o === t || t.includes(o));
  if (exact >= 0) return { options: [ops[exact] ?? ""], decision: ops[exact] ?? "" };
  const ord = ORDINAL.findIndex((re) => re.test(t));
  if (ord >= 0 && ord < ops.length && /\b(la|el|opcion|numero)\b|^\S+$/.test(t))
    return { options: [ops[ord] ?? ""], decision: ops[ord] ?? "" };
  // "sí" / "no" against options that start that way ("Sí, lánzala" / "No, espera").
  const kind = NO.test(t) ? NO : YES.test(t) ? YES : null;
  if (kind) {
    const i = norm.findIndex((o) => kind.test(o));
    if (i >= 0 && norm.filter((o) => kind.test(o)).length === 1)
      return { options: [ops[i] ?? ""], decision: ops[i] ?? "" };
  }
  // The first word with content of a single option.
  const cand = norm
    .map((o, i) => /** @type {const} */ ([i, o.split(" ").filter((w) => w.length > 3)]))
    .filter(([, ws]) => ws.some((w) => t.split(" ").includes(w)));
  const only = cand.length === 1 ? cand[0] : undefined;
  return only ? { options: [ops[only[0]] ?? ""], decision: ops[only[0]] ?? "" } : null;
}

/**
 * What Jarvis says when it asks for a decision.
 * @param {Pending | null | undefined} p
 */
export function spokenQuestion(p) {
  if (!p) return "";
  if (p.kind === "choice") {
    const q = p.questions?.[0];
    if (!q || (p.questions?.length ?? 0) > 1 || q.multiSelect)
      return "Jarvis te hizo una pregunta con varias partes; respóndela en la pantalla.";
    return `${q.question} ${(q.options ?? []).map((o, i) => `${i + 1}: ${o.label}.`).join(" ")}`;
  }
  const what = p.kind === "command" ? p.detail?.description || p.summary : p.summary;
  return `Necesito tu permiso para: ${forSpeech(what ?? "una acción", 200)} ¿Apruebo?`;
}

/**
 * The link to a chat that Jarvis left in its answer: [Abrir chat](/?chat=<id>) becomes the id.
 * @param {unknown} md
 */
export const chatOfReply = (md) => String(md ?? "").match(/\(\/\?chat=([0-9a-f-]{36})\)/i)?.[1] ?? null;

// ---------- what the voice may do (this port's rules) ----------

/**
 * What the page switches on, from the public config and the browser. Voice talks to Jarvis, so it needs both settings;
 * answering permissions by voice needs its own setting (voz_permisos); and nothing runs without speech support and a
 * secure context (the PC at http://127.0.0.1; the phone on the home Wi-Fi is plain http, so voice never runs there).
 * @param {{ voz?: boolean, jarvis?: boolean, voz_permisos?: boolean }} cfg
 * @param {{ speech: boolean, secure: boolean }} env
 */
export function voiceFeatures(cfg, env) {
  const on = !!cfg.voz && !!cfg.jarvis && env.speech && env.secure;
  return { dictation: on, approvals: on && !!cfg.voz_permisos };
}

/**
 * The body of the answer to a spoken permission or question, or null: only with the approvals switch on, only for the
 * prompt that is on screen (its request id travels as `expect`; the server refuses another with "changed"), and only
 * when what was said was clear. `por_voz` marks the answer for the server's own fence.
 * @param {unknown} said
 * @param {Pending | null | undefined} pending
 * @param {boolean} approvals
 * @returns {{ body: Record<string, unknown>, decision: string } | null}
 */
export function voiceAnswer(said, pending, approvals) {
  if (!approvals || !pending?.request_id) return null;
  const r = interpret(said, pending);
  if (!r) return null;
  const { decision, ...answer } = r;
  return { body: { ...answer, expect: pending.request_id, por_voz: true }, decision };
}

/**
 * Whether Jarvis asks the question aloud: only with the approvals switch on and a prompt with an id to bind the answer to.
 * @param {Pending | null | undefined} pending
 * @param {boolean} approvals
 */
export const asksByVoice = (pending, approvals) => !!approvals && !!pending?.request_id;

/**
 * The listening indicator: hands-free listens all the time, so it is always visible while it is on (a visible state, not
 * a hidden one); push to talk shows it only while it listens.
 * @param {boolean} handsFree the explicit second switch
 * @param {string} phase idle | listening | thinking | speaking | deciding
 */
export function listeningIndicator(handsFree, phase) {
  if (phase === "listening" || phase === "deciding") return { visible: true, listening: true };
  return { visible: handsFree, listening: handsFree && phase === "idle" };
}
