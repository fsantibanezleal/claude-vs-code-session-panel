// Task profiles: which model and which effort suit each kind of work, decided WHEN THE SESSION STARTS (changing the
// model mid-session rewrites the whole cache; changing the effort does not, on Opus 5.5 and Sonnet 5.5).
// Basis: Claude Code's cost guide ("Sonnet handles most coding tasks well… reserve Opus for complex architectural
// decisions") and what the transcripts measured (src/activity/costs.mjs).
// The texts (names, reasons) are interface text and stay in Spanish.

/**
 * A task profile: the model and the effort to start a session with, and why.
 * @typedef {object} Profile
 * @property {string} id
 * @property {string} name
 * @property {string} model
 * @property {string} effort
 * @property {string} why
 */

/** @type {Profile[]} */
export const PROFILES = [
  {
    id: "mecanica",
    name: "Mecánica (PPT, documentos, datos, git, fichas)",
    model: "sonnet",
    effort: "medium",
    why: "Sigue una plantilla o un procedimiento conocido: Sonnet cuesta la mitad por token.",
  },
  {
    id: "consulta",
    name: "Consulta o exploración (buscar, entender, estado)",
    model: "sonnet",
    effort: "low",
    why: "Leer y resumir no necesita razonamiento profundo.",
  },
  {
    id: "implementacion",
    name: "Implementación (planificar y escribir código)",
    model: "opusplan",
    effort: "medium",
    why: "Opus planifica en modo plan y Sonnet ejecuta: cada paso de un modo al otro reescribe la caché, conviene un plan y una ejecución.",
  },
  {
    id: "dificil",
    name: "Arquitectura, depuración difícil o revisión de PR",
    model: "opus",
    effort: "high",
    why: "Decisiones caras de equivocar: el modelo más capaz.",
  },
  {
    id: "general",
    name: "General (Opus, esfuerzo medio)",
    model: "opus",
    effort: "medium",
    why: "Lo de siempre.",
  },
];
/** The profile with this id; the general one (the last) when there is none. @param {string} id @returns {Profile} */
export const profile = (id) => PROFILES.find((p) => p.id === id) ?? /** @type {Profile} */ (PROFILES.at(-1));

// Words that give the kind of task away. The words of each group are counted; the group with most points wins and,
// on a tie or with none, "general". It is a suggestion: the person chooses.
/** @type {Record<string, RegExp>} */
const SIGNALS = {
  dificil:
    /\b(arquitect\w*|diseñ\w*|propuesta|decid\w*|adr|ds-\d+|revisar[- ]pr|revisa(r)? el pr|pull request|migraci\w*|estrategi\w*|depur\w*|por qu[eé] falla|race|concurren\w*|seguridad)\b/gi,
  implementacion:
    /\b(implement\w*|agreg\w*|añad\w*|crea(r)? (un|una|el|la) (función|endpoint|módulo|script|test|feature)|refactor\w*|arregl\w*|corrig\w*|bug|fix|test(s)?|prueba(s)?|feature|integr\w*)\b/gi,
  mecanica:
    /\b(ppt\w*|presentaci\w*|lámina\w*|diapositiva\w*|deck|document\w*|redact\w*|ficha|hilo|resum\w*|tabla|consulta\w* sql|sql|query|poblar|cargar datos|copiar|renombr\w*|git|commit|readme|traduc\w*|formato|plantilla|excel|csv|explicaci\w*|guía|manual|informe|reporte|correo|mail)\b/gi,
  consulta:
    /\b(busca\w*|dónde|donde está|qué hace|que hace|lista\w*|estado de|en qué estamos|qué sigue|explora\w*|entend\w*|revisa(r)? (el|la|los|las) (código|archivo|repo|carpeta)|lee la ficha)\b/gi,
};

/**
 * The profile suggested for the first message.
 * @param {unknown} text
 * @returns {{ id: string, points: Record<string, number>, reason: string }}
 */
export function suggestProfile(text) {
  const t = String(text ?? "");
  /** @type {Record<string, number>} */
  const points = Object.fromEntries(Object.entries(SIGNALS).map(([k, re]) => [k, (t.match(re) ?? []).length]));
  const ranked = Object.entries(points).sort((a, b) => b[1] - a[1]);
  const [first, second] = ranked;
  if (!first?.[1] || first[1] === second?.[1]) return { id: "general", points, reason: "sin señales claras" };
  return {
    id: first[0],
    points,
    reason: `${first[1]} palabra(s) de «${profile(first[0]).name.split(" (")[0]}»`,
  };
}

/**
 * Short text for VS Code (where the panel cannot set the model): what to type when starting.
 * @param {Profile} p
 */
export function inVsCode(p) {
  const m = p.model === "opusplan" ? "/model opusplan" : `/model ${p.model}`;
  return `${m} y /effort ${p.effort}`;
}
