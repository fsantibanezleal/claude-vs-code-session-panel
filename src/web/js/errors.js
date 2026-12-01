// Reading caught values in the browser: a catch can receive anything that was thrown (an Error, a string, null...).
// The server has its own copy in src/errors.mjs (the front end only loads files under src/web/).

/** The message of an Error, or the value itself as text. @param {unknown} e @returns {string} */
export const errorMessage = (e) => (e instanceof Error ? e.message : String(e));

/** A value read from a server JSON payload: its fields are not typed yet. @typedef {Awaited<ReturnType<Response["json"]>>} Json */
