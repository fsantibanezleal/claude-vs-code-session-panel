// Botones de aprobar, rechazar y elegir de la versión del celular (m.js), sin DOM para poder probarlos en Node.
// Cada botón lleva el id del pedido que se ve (data-expect) y el toque lo manda como `expect`; si la sesión ya pasó a
// otro pedido el servidor contesta «changed» y no aprueba nada.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

/** El atributo que liga un control al pedido que se ve; nada si no se conoce su id. */
const atributoExpect = (expect) => (expect ? ` data-expect="${esc(expect)}"` : "");

/** Aprobar y Rechazar de una sesión. ICO = { check, x } (los íconos de m.js). */
export const botonesAprobar = (sid, expect, ICO) =>
  `<div class="acts"><button class="btn ok grow" data-keys="1" data-sid="${esc(sid)}"${atributoExpect(expect)}>${ICO.check}Aprobar</button>
    <button class="btn no grow" data-keys="2" data-sid="${esc(sid)}"${atributoExpect(expect)}>${ICO.x}Rechazar</button></div>`;

/** Un botón por opción de una pregunta. */
export const botonesOpcion = (q, sid, expect) => (q?.options ?? [])
  .map((o) => `<button class="btn opt" data-opt="${esc(o.label)}" data-sid="${esc(sid)}"${atributoExpect(expect)}>${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</button>`)
  .join("");

/** Cuerpo que el toque en uno de esos botones manda a POST /api/sesiones/<id>/responder (data = su dataset). */
export function cuerpoRespuesta({ keys, opt, expect }) {
  const cuerpo = opt !== undefined ? { options: [opt] } : { keys: [keys ?? ""] };
  if (expect) cuerpo.expect = expect;
  return cuerpo;
}
