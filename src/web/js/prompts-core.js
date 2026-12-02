// The three prompts that start a chat of a project (Retomar, Seguir hilo, Nuevo hilo): the pure part of prompts.js, with
// no import at all, so the Jefe planning of jefe.js loads in Node (the CLI uses it) as well as in the browser. The texts
// are sent to Claude and stay in Spanish.

/** @typedef {import("./project-types.js").Project} Project */
/** @typedef {import("./project-types.js").Hilo} Hilo */

/** @param {Project} p */
const usTxt = (p) =>
  (p.historias ?? []).length
    ? ` Historias de usuario vinculadas: ${p.historias.map((h) => `AB#${h.id}`).join(", ")}.`
    : "";
// The project's instructions (instrucciones.md): fixed rules every new chat of the project must follow; and a pointer to
// the lessons the scribe keeps ("No repetir" in the card, "Errores y lo que se probó" in each thread).
/** @param {Project} p */
const insTxt = (p) =>
  `${p.instrucciones?.exists ? ` Sigue las instrucciones del proyecto (${p.instrucciones.path}).` : ""} Antes de proponer, revisa «No repetir» y «Errores y lo que se probó».`;

export const corePrompts = {
  /** @param {Project} p */
  retomar: (p) =>
    `Proyecto ${p.slug}. Lee la ficha (${p.ficha_path}) y dime en qué estamos y qué sigue.${insTxt(p)}${usTxt(p)}`,
  /** @param {Project} p @param {Hilo} h */
  hilo: (p, h) => `Proyecto ${p.slug}, sigo el hilo ${h.name}. Lee la ficha y hilos/${h.file}.${insTxt(p)}`,
  /** @param {Project} p @param {string} n @param {string} obj */
  nuevo: (p, n, obj) =>
    `Proyecto ${p.slug}, hilo ${n} (nuevo). Lee la ficha (${p.ficha_path}).${insTxt(p)}${obj ? ` Objetivo: ${obj}` : ""}`,
};
