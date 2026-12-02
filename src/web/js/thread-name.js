// A thread name from free text, for the play button of a next step. Pure: no DOM, so it is tested from Node
// (test/web/thread-name.test.mjs). The filler words are Spanish: the cards and their steps are written in Spanish.

/**
 * A thread name from a text ("Probar auto-aceptar con un permiso real" becomes probar-auto-aceptar-permiso-real):
 * lowercase words without accents, filler words dropped, at most 5 words and 50 characters.
 * @param {unknown} text
 * @returns {string}
 */
export function threadName(text) {
  const filler = new Set([
    "de",
    "del",
    "la",
    "el",
    "los",
    "las",
    "un",
    "una",
    "con",
    "y",
    "o",
    "a",
    "en",
    "para",
    "por",
    "que",
    "si",
    "al",
    "lo",
    "se",
  ]);
  return String(text ?? "")
    .replace(/\*\*|`|\[[^\]]*\]\([^)]*\)/g, " ")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !filler.has(w))
    .slice(0, 5)
    .join("-")
    .slice(0, 50)
    .replace(/-+$/, "");
}
