// Prompts of the chats of a project (Retomar, Seguir hilo, Nuevo hilo, Consolidar, Condensar). The desktop panel
// (projects-dialogs.js) and the phone version (mobile.js) use them: one text for both. The texts are sent to Claude and
// stay in Spanish.
import { CFG, LOCALE } from "./config.js";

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
export const prompts = {
  /** @param {Project} p */
  retomar: (p) =>
    `Proyecto ${p.slug}. Lee la ficha (${p.ficha_path}) y dime en qué estamos y qué sigue.${insTxt(p)}${usTxt(p)}`,
  /** @param {Project} p @param {Hilo} h */
  hilo: (p, h) => `Proyecto ${p.slug}, sigo el hilo ${h.name}. Lee la ficha y hilos/${h.file}.${insTxt(p)}`,
  /** @param {Project} p @param {string} n @param {string} obj */
  nuevo: (p, n, obj) =>
    `Proyecto ${p.slug}, hilo ${n} (nuevo). Lee la ficha (${p.ficha_path}).${insTxt(p)}${obj ? ` Objetivo: ${obj}` : ""}`,
  /** @param {Project} p */
  consolidar: (p) =>
    `Eres la sesión principal del proyecto ${p.slug}. Consolida la ficha (${p.ficha_path}) a partir de sus hilos según la regla 4: máximo ${CFG.limits.ficha.toLocaleString(LOCALE)} caracteres, contradicciones a Inconsistencias, borra reservas vencidas y actualiza la tabla Hilos.`,
  /** @param {Project} p @param {Hilo} h */
  condensar: (p, h) =>
    `Proyecto ${p.slug}: el hilo ${h.name} pasa del límite (${h.chars}/${CFG.limits.hilo.toLocaleString(LOCALE)} caracteres). Condénsalo sin perder datos literales; el detalle va en "Dónde buscar detalle exacto". (Edición pedida por el usuario: excepción a la regla del escribano.)`,
};
