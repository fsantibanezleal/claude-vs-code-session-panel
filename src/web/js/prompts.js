// Prompts of the chats of a project (Retomar, Seguir hilo, Nuevo hilo, Consolidar, Condensar). The desktop panel
// (projects-dialogs.js) and the phone version (mobile.js) use them: one text for both. The texts are sent to Claude and
// stay in Spanish.
import { CFG, LOCALE } from "./config.js";
import { corePrompts } from "./prompts-core.js";

/** @typedef {import("./project-types.js").Project} Project */
/** @typedef {import("./project-types.js").Hilo} Hilo */

export const prompts = {
  ...corePrompts,
  /** @param {Project} p */
  consolidar: (p) =>
    `Eres la sesión principal del proyecto ${p.slug}. Consolida la ficha (${p.ficha_path}) a partir de sus hilos según la regla 4: máximo ${CFG.limits.ficha.toLocaleString(LOCALE)} caracteres, contradicciones a Inconsistencias, borra reservas vencidas y actualiza la tabla Hilos.`,
  /** @param {Project} p @param {Hilo} h */
  condensar: (p, h) =>
    `Proyecto ${p.slug}: el hilo ${h.name} pasa del límite (${h.chars}/${CFG.limits.hilo.toLocaleString(LOCALE)} caracteres). Condénsalo sin perder datos literales; el detalle va en "Dónde buscar detalle exacto". (Edición pedida por el usuario: excepción a la regla del escribano.)`,
};
