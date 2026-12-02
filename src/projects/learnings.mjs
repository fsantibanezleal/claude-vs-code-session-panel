/**
 * The scribe's learnings: what a conversation leaves for any future chat of the project.
 *
 *  - "No repetir" (ficha.md): errors and failed attempts of the MAIN session (no thread). Chats with a thread already
 *    keep them in the "Errores y lo que se probó" section of their thread; this covers the gap of the main session,
 *    whose errors used to reach the card only when "Terminar" was pressed.
 *  - "Reglas aprendidas" (instrucciones.md): rules the USER said explicitly ("siempre…", "no toques…", "usa X",
 *    "no, eso no") that hold beyond the task of the moment. Lines are only ADDED to that section; the rest of
 *    instrucciones.md (the hand-written part) is never touched.
 *
 * This module is pure (no model, no disk): it builds the prompts, reads the model's answer and applies the changes to
 * the text. The call to Haiku, the turn and the write with actor "escriba" live in scribe.mjs. The model's answer is
 * untrusted: a malformed one parses to `{ ok: false }` and nothing is edited.
 * The prompts, the section names and the JSON fields of the answer are exactly upstream's (Spanish).
 */

/**
 * What the model answered, read: `no_repetir` is the complete updated list or null (no change); `sin_cambios` says
 * there is nothing to write.
 * @typedef {{ ok: true, sin_cambios: boolean, no_repetir: string[] | null, reglas: string[] } | { ok: false, reason: string }} ParsedLearnings
 */
/** @typedef {{ i: number, j: number, lines: string[] }} SectionBounds A "## " section: its heading line `i`, the line `j` after its last one, and all the lines. */
/** @typedef {{ text: string, added: number }} RulesEdit The new instructions text and how many rules went in. */

export const MAX_DONT_REPEAT = 6;
export const MAX_RULES_PER_PASS = 5;
export const RULES_SECTION = "Reglas aprendidas";

export const LEARNINGS_SYSTEM = `Eres el escribano de un pseudoproyecto de trabajo. Lees lo nuevo de una conversacion entre el usuario y Claude Code y extraes solo dos cosas: errores que no hay que repetir y reglas de trabajo que el usuario dijo explicitamente. Escribes en espanol, conciso, con datos literales. Nunca inventas ni deduces. Respondes solo JSON.`;

/**
 * A comparison key: no accents, no capitals, no trailing date mark, no punctuation.
 * @param {unknown} s
 */
const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\(\s*\[?\d{4}-\d{2}-\d{2}[^)]*\)\s*$/, "")
    .replace(/[^a-z0-9ñ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The bounds of a section "## <name…>" (compared without accents or capitals), or null.
 * @param {unknown} md
 * @param {string} name
 * @returns {SectionBounds | null}
 */
export function sectionBounds(md, name) {
  const lines = String(md ?? "")
    .replace(/\r/g, "")
    .split("\n");
  const key = norm(name);
  const i = lines.findIndex((l) => /^##\s+/.test(l) && norm(l.replace(/^##\s+/, "")).startsWith(key));
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !/^##\s+/.test(lines[j])) j++;
  return { i, j, lines };
}

/**
 * The bullets ("- …") of a section.
 * @param {unknown} md
 * @param {string} name
 * @returns {string[]}
 */
export function bullets(md, name) {
  const s = sectionBounds(md, name);
  if (!s) return [];
  return s.lines
    .slice(s.i + 1, s.j)
    .filter((l) => /^\s*[-*]\s+\S/.test(l))
    .map((l) => l.replace(/^\s*[-*]\s+/, "").trim());
}

/**
 * The prompt of one learnings pass over the new part of a chat.
 * @param {{ project: string, sid?: string, principal: boolean, noRepetir?: string[], reglas?: string[], texto?: string, fecha: string }} args
 * principal: the chat is the main session (no thread).
 */
export function buildLearningsPrompt({ project, sid, principal, noRepetir = [], reglas = [], texto, fecha }) {
  return `Proyecto: ${project} · Chat: ${String(sid ?? "").slice(0, 8)} · ${principal ? "Sesion principal (sin hilo)" : "Chat de un hilo"} · Fecha: ${fecha}

Responde SOLO con un objeto JSON, sin texto ni bloque de codigo:
{"no_repetir": ${principal ? "[...] o null" : "null"}, "reglas_nuevas": [...]}
Si no hay nada que cambiar, responde exactamente: SIN_CAMBIOS

no_repetir${principal ? "" : " (en este chat va SIEMPRE null: sus errores ya los guarda su hilo)"}:
- La lista COMPLETA y actualizada (maximo ${MAX_DONT_REPEAT} lineas): las actuales mas los errores nuevos de la conversacion.
- Un error vale si otra sesion del proyecto podria repetirlo: comandos que fallaron, enfoques descartados, correcciones del usuario ("no, eso no"), limites encontrados.
- Formato de cada linea: "<que evitar o hacer> (por que; [AAAA-MM-DD])". Usa la fecha del error.
- No borres una linea porque se resolvio; fusiona las del mismo problema. Si sobran, quita las menos utiles.
- null si la conversacion no trae errores nuevos.

reglas_nuevas:
- SOLO reglas que el USUARIO dijo explicitamente y que valen para trabajos futuros del proyecto: "siempre...", "nunca...", "de ahora en adelante...", "no toques...", "usa X en vez de Y", o una correccion de como trabajar.
- No cuentan: pedidos de la tarea del momento, decisiones de diseno puntuales, cosas que propuso Claude y el usuario solo acepto, ni lo que ya esta en las reglas actuales.
- Una linea cada una, en imperativo, cercana a las palabras del usuario, maximo 200 caracteres. Maximo ${MAX_RULES_PER_PASS}.
- [] si no hay.

<no_repetir_actual>
${principal ? (noRepetir.length ? noRepetir.map((l) => `- ${l}`).join("\n") : "(vacio)") : "(no aplica)"}
</no_repetir_actual>

<reglas_actuales>
${reglas.length ? reglas.map((l) => `- ${l}`).join("\n") : "(vacio)"}
</reglas_actuales>

<conversacion_nueva>
${String(texto ?? "").trim()}
</conversacion_nueva>`;
}

/**
 * Reads the model's answer. A malformed one is `{ ok: false, reason }`; lines outside the length bounds are dropped.
 * @param {unknown} raw
 * @returns {ParsedLearnings}
 */
export function parseLearnings(raw) {
  const t = String(raw ?? "").trim();
  if (t === "SIN_CAMBIOS") return { ok: true, sin_cambios: true, no_repetir: null, reglas: [] };
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return { ok: false, reason: "sin_json" };
  /** @type {{ no_repetir?: unknown, reglas_nuevas?: unknown }} */
  let j;
  try {
    j = JSON.parse(t.slice(a, b + 1));
  } catch {
    return { ok: false, reason: "json_invalido" };
  }
  /** @param {unknown} x */
  const clean = (x) =>
    String(x ?? "")
      .replace(/\s+/g, " ")
      .replace(/^[-*]\s+/, "")
      .trim();
  /**
   * @param {unknown} v
   * @param {number} max
   * @param {number} longest
   * @returns {string[]}
   */
  const list = (v, max, longest) =>
    (Array.isArray(v) ? v.map(clean).filter((s) => s.length >= 8 && s.length <= longest) : []).slice(0, max);
  const noRepetir = Array.isArray(j.no_repetir) ? list(j.no_repetir, MAX_DONT_REPEAT, 400) : null;
  const reglas = list(j.reglas_nuevas, MAX_RULES_PER_PASS, 240);
  return { ok: true, sin_cambios: !reglas.length && noRepetir === null, no_repetir: noRepetir, reglas };
}

/**
 * Replaces (or creates before "## Hilos", or at the end) the "## No repetir" section of the card. null when nothing
 * changes.
 * @param {unknown} ficha
 * @param {string[] | null | undefined} lineas the complete updated list
 * @returns {string | null}
 */
export function applyDontRepeat(ficha, lineas) {
  if (!Array.isArray(lineas)) return null;
  const md = String(ficha ?? "").replace(/\r/g, "");
  const current = bullets(md, "No repetir");
  if (current.length === lineas.length && current.every((l, k) => norm(l) === norm(lineas[k]))) return null;
  const body = lineas.length ? lineas.map((l) => `- ${l}`) : ["- (vacío)"];
  const s = sectionBounds(md, "No repetir");
  if (s) {
    const lines = s.lines.slice();
    lines.splice(s.i + 1, s.j - s.i - 1, ...body, "");
    return lines.join("\n");
  }
  if (!lineas.length) return null;
  const h = sectionBounds(md, "Hilos");
  const block = ["## No repetir", ...body, ""];
  if (h) {
    const lines = h.lines.slice();
    lines.splice(h.i, 0, ...block);
    return lines.join("\n");
  }
  return `${md.replace(/\s*$/, "")}\n\n${block.join("\n")}`;
}

/**
 * Adds rules to "## Reglas aprendidas" of instrucciones.md (creates the section, and the file, when missing). It does
 * not repeat what the file already says anywhere. Returns the new text and how many rules went in, or null when
 * nothing is new or the text would pass `max`.
 * @param {unknown} instr the current instrucciones.md (null or "" when there is none)
 * @param {string[] | null | undefined} reglas
 * @param {{ project: string, fecha: string, sid?: string, max?: number }} opts
 * @returns {RulesEdit | null}
 */
export function applyRules(instr, reglas, { project, fecha, sid = "", max = 16000 }) {
  const md = String(instr ?? "").replace(/\r/g, "");
  const existing = new Set(
    md
      .split("\n")
      .map((l) => norm(l.replace(/^\s*[-*]\s+/, "")))
      .filter(Boolean),
  );
  /** @type {string[]} */
  const fresh = [];
  for (const r of reglas ?? []) {
    const k = norm(r);
    if (k && !existing.has(k)) {
      existing.add(k);
      fresh.push(r);
    }
  }
  if (!fresh.length) return null;
  const mark = `([${fecha}]${sid ? `, chat ${String(sid).slice(0, 8)}` : ""})`;
  const lines = fresh.map((r) => `- ${r.replace(/\s*\(\s*\[?\d{4}-\d{2}-\d{2}[^)]*\)\s*$/, "")} ${mark}`);
  const note =
    "> Las agrega el escribano con lo que dijiste explícitamente en los chats. Edítalas o bórralas desde la tarjeta.";
  let text;
  const s = sectionBounds(md, RULES_SECTION);
  if (s) {
    const all = s.lines.slice();
    let k = s.j;
    while (k > s.i + 1 && !all[k - 1].trim()) k--;
    all.splice(k, 0, ...lines);
    text = all.join("\n");
  } else if (md.trim()) {
    text = `${md.replace(/\s*$/, "")}\n\n## ${RULES_SECTION}\n${note}\n\n${lines.join("\n")}\n`;
  } else {
    text = `# Instrucciones · ${project}\n\n## ${RULES_SECTION}\n${note}\n\n${lines.join("\n")}\n`;
  }
  if (!text.endsWith("\n")) text += "\n";
  if (text.length > max) return null;
  return { text, added: fresh.length };
}

// ---------- "Proponer": a draft of instrucciones.md for projects that already exist ----------
export const PROPOSAL_SYSTEM = `Eres el escribano de un pseudoproyecto de trabajo. Redactas las INSTRUCCIONES del proyecto: reglas fijas que todo chat nuevo debe seguir. Escribes en espanol, conciso, con datos literales. Nunca inventas: solo reglas que se desprenden claramente de los textos.`;

/**
 * The prompt that drafts instrucciones.md from the card, the recent threads and the current instructions.
 * @param {{ project: string, ficha?: string, hilos?: { nombre: string, texto?: string }[], actual?: string, max?: number }} args
 */
export function buildProposalPrompt({ project, ficha, hilos = [], actual = "", max = 16000 }) {
  const lim = Math.min(3000, max - 500);
  return `Proyecto: ${project}

Redacta instrucciones.md: las reglas fijas del proyecto (convenciones, rutas y repos, que no tocar, como probar, como entregar). NO es el estado del proyecto (eso es la ficha): nada de pendientes, avances ni fechas de trabajo.

REGLAS
1. Responde SOLO con el markdown, sin bloque de codigo. Empieza con "# Instrucciones · ${project}".
2. Secciones sugeridas (omite las vacias): "## Contexto" (2-3 lineas: que es y donde vive), "## Convenciones", "## No tocar", "## Como probar", "## Entregas".
3. Una viñeta por regla, en imperativo. Copia literal rutas, comandos, ramas y nombres.
4. Usa solo lo que dicen los textos: decisiones vigentes, "No repetir", errores de los hilos, reglas que el usuario dio. Si algo no esta claro, no lo pongas.
4b. Cada viñeta le dice a un chat nuevo QUE HACER o QUE EVITAR al trabajar en el proyecto. NO describas funciones del sistema ("el panel hace X"), ni bloqueos, bugs abiertos o pendientes (eso es estado: va en la ficha). "No tocar" es solo lo que no se debe modificar (archivos, ramas, tablas, config). Mejor 10 reglas utiles que 30 descripciones.
5. Si ya hay instrucciones, conservalas (incluida "## ${RULES_SECTION}" tal cual) y agrega lo que falte sin duplicar.
6. Maximo ${lim} caracteres.

<instrucciones_actuales>
${String(actual ?? "").trim() || "(vacio)"}
</instrucciones_actuales>

<ficha>
${String(ficha ?? "").trim()}
</ficha>
${hilos
  .map(
    (h) =>
      `\n<hilo nombre="${h.nombre}">\n${String(h.texto ?? "")
        .trim()
        .slice(0, 6000)}\n</hilo>`,
  )
  .join("\n")}`;
}

/**
 * The model's draft as the text of the editor: no code fence, starting at its title.
 * @param {unknown} raw
 * @param {string} project
 */
export function cleanProposal(raw, project) {
  let s = String(raw ?? "")
    .trim()
    .replace(/^```(?:markdown|md)?\s*\n/, "")
    .replace(/\n```\s*$/, "")
    .trim();
  const k = s.indexOf("# Instrucciones");
  if (k > 0) s = s.slice(k);
  if (!s.startsWith("# ")) s = `# Instrucciones · ${project}\n\n${s}`;
  return `${s}\n`;
}
