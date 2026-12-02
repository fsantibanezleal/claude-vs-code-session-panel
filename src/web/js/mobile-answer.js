// The phone's approve, reject and choose controls, with no DOM (so Node loads them in tests). Every control carries the
// id of the request the person reviewed (data-expect) and the tap sends it as `expect`, as the desktop page does
// (permissions.js): when the session moved on to another prompt the server answers "changed" and nothing is approved.

/** @typedef {import("./api-types.js").PendingQuestion} PendingQuestion */

/** @type {Record<string, string>} */
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** @param {unknown} s */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

/**
 * The attribute that binds a control to the reviewed request; nothing when no request id is known.
 * @param {string | null | undefined} expect
 */
const expectAttr = (expect) => (expect ? ` data-expect="${esc(expect)}"` : "");

/**
 * The approve and reject buttons of a session.
 * @param {string} sid
 * @param {string | null | undefined} expect the id of the request on screen
 * @param {{ check: string, x: string }} icons
 */
export const approveButtons = (sid, expect, icons) =>
  `<div class="acts"><button class="btn ok grow" data-keys="1" data-sid="${esc(sid)}"${expectAttr(expect)}>${icons.check}Aprobar</button>
    <button class="btn no grow" data-keys="2" data-sid="${esc(sid)}"${expectAttr(expect)}>${icons.x}Rechazar</button></div>`;

/**
 * One button per option of a question.
 * @param {PendingQuestion | undefined} q
 * @param {string} sid
 * @param {string | null | undefined} expect the id of the request on screen
 */
export const optionButtons = (q, sid, expect) =>
  (q?.options ?? [])
    .map(
      (o) =>
        `<button class="btn opt" data-opt="${esc(o.label)}" data-sid="${esc(sid)}"${expectAttr(expect)}>${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</button>`,
    )
    .join("");

/**
 * The body a tap on one of those buttons posts to /responder.
 * @param {{ keys?: string, opt?: string, expect?: string }} data the button's dataset
 * @returns {{ keys?: string[], options?: string[], expect?: string }}
 */
export function answerBody({ keys, opt, expect }) {
  /** @type {{ keys?: string[], options?: string[], expect?: string }} */
  const body = opt !== undefined ? { options: [opt] } : { keys: [keys ?? ""] };
  if (expect) body.expect = expect;
  return body;
}
