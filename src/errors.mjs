/**
 * Reading caught values safely. A `catch (e)` can receive anything that was thrown (an Error, a string, null...), so
 * these helpers never assume an Error. Used wherever a caught value is reported or inspected.
 */

/**
 * The message of an Error, or the value itself as text.
 * @param {unknown} e
 * @returns {string}
 */
export function errorMessage(e) {
  if (e instanceof Error) return e.message;
  return String(e);
}

/**
 * A string property of a caught value (code, stderr...), or undefined.
 * @param {unknown} e
 * @param {string} name
 * @returns {string | undefined}
 */
export function errorField(e, name) {
  if (e === null || typeof e !== "object" || !(name in e)) return undefined;
  const v = /** @type {Record<string, unknown>} */ (e)[name];
  return v === undefined || v === null ? undefined : String(v);
}
