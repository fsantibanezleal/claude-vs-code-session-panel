/**
 * Building blocks shared by every schema module: identifiers, time strings, the failure envelopes and the session state.
 *
 * Wire compatibility (spec section 2): names, Spanish values, optionality and nullability are exactly what the server
 * serves today. A field the server sometimes leaves out is `.optional()`, one it sends as null is `.nullable()`. Objects
 * are the default (non-strict) Zod objects: an unknown field is ignored when parsing, so a newer server never breaks an
 * older client. The contract test additionally checks that parsing drops nothing (every served field is declared).
 */
import { z } from "zod";

/** A Claude Code session id: a lower-case UUID (the routes match `[0-9a-f-]{36}`). */
export const SessionId = z.string().describe("session id, a UUID");
/** An ISO 8601 time as `Date.prototype.toISOString` writes it. */
export const IsoTime = z.string().describe("ISO 8601 time");
/** `YYYY-MM-DD`. */
export const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** `YYYY-MM`. */
export const Month = z.string().regex(/^\d{4}-\d{2}$/);

/**
 * Why an action did not happen. Routes answer `200 { ok: false, reason }` for a refused request (the page words
 * `reason`); a few answer the same envelope with a 4xx or 5xx status, listed per route in the table. `error` is the
 * human text of an exception when the server chooses to send it.
 */
export const Failure = z.object({
  ok: z.literal(false),
  reason: z.string(),
  error: z.string().optional(),
});
export type Failure = z.infer<typeof Failure>;

/** `{ ok: true }`, the whole success answer of many write routes. */
export const OkOnly = z.object({ ok: z.literal(true) });
export type OkOnly = z.infer<typeof OkOnly>;

/**
 * The answer of the router itself (src/server/http.mjs) before a handler runs: 403 for a wrong or missing write token
 * (`{ error }`) and for a request from another site (`{ error, detalle }`), 421 and 404 and 405 and 500 as plain text.
 */
export const RouterForbidden = z.object({ error: z.string(), detalle: z.string().optional() });
export type RouterForbidden = z.infer<typeof RouterForbidden>;

/** A body that could not be read: 400 `json_invalido` or 413 `demasiado_grande` (src/server/http.mjs rejectBody). */
export const BodyRejected = z.object({
  ok: z.literal(false),
  reason: z.enum(["json_invalido", "demasiado_grande"]),
});
export type BodyRejected = z.infer<typeof BodyRejected>;

/** State of a session (src/sessions/state.mjs deriveState). */
export const SessionState = z.enum(["necesita_input", "esperando", "trabajando", "en_pausa", "vacia", "cerrada"]);
export type SessionState = z.infer<typeof SessionState>;

/** The Claude Code open link of a session, `vscode://anthropic.claude-code/open?session=<id>`. */
export const OpenUrl = z.string();

/** A free-form JSON object whose fields vary by tool or by version (tool input, worker reply fields). */
export const JsonRecord = z.record(z.string(), z.unknown());
export type JsonRecord = z.infer<typeof JsonRecord>;

/** `{ [name]: number }`, a tally keyed by a model, a day or a bucket label. */
export const NumberRecord = z.record(z.string(), z.number());
