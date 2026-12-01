// Pure link checks of the front end (no DOM, so they run under node:test).

/**
 * Where a link of a generated document points: only a relative link resolves, under the document's own folder.
 * A link that starts with / or // (the panel's own API, another host) gets null and renders as plain text.
 * @param {string} baseDir folder of the document
 * @param {string} u the link as written
 * @param {(path: string) => string} toUrl turns a file path into the panel URL that serves it
 * @returns {string | null}
 */
export function resolveDocLink(baseDir, u, toUrl) {
  if (u.startsWith("/") || u.startsWith("\\")) return null;
  return toUrl(`${baseDir}/${u}`);
}
