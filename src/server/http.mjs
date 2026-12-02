/**
 * Base HTTP del panel: respuestas, cuerpo con limite, token de escritura y un enrutador minimo.
 *
 * Cada modulo de rutas (rutas/*.mjs) exporta register(router) y declara sus rutas:
 *   router.get("/api/x", (c) => c.json(200, {...}))
 *   router.post(/^\/api\/y\/([a-z]+)$/, (c) => c.json(200, hacer(c.params[0], c.body)), { limit: 64 * 1024 })
 * Los POST exigen X-Monitor-Token por defecto (auth: false para excepciones) y reciben el JSON en c.body.
 * Con { raw: true } el cuerpo llega como Buffer sin interpretar (p. ej. adjuntos binarios).
 * Una ruta que coincide en la ruta pero no en el metodo responde 405.
 * Un POST que viene de otro sitio (Origin que no es el del panel, o Sec-Fetch-Site cross-site / same-site) responde 403
 * antes de leer el cuerpo y aunque traiga un token valido (dependency-security S2); el CLI y las pruebas no envian
 * ninguno de los dos y siguen funcionando.
 */
import crypto from "node:crypto";
import { errorField } from "../errors.mjs";

/** @typedef {import("node:http").IncomingMessage} Req */
/** @typedef {import("node:http").ServerResponse} Res */
/** @typedef {Record<string, unknown>} JsonBody A parsed JSON request body: an object whose fields are unchecked until the handler narrows them. */
/**
 * What a route handler receives. `body` is the parsed JSON object, or a Buffer on a route registered with raw: true.
 * @template [B=JsonBody]
 * @typedef {{ req: Req, res: Res, url: URL, params: string[], body: B, query: URLSearchParams,
 *   json: (code: number, obj: unknown) => void,
 *   send: (code: number, type: string, body: string | Buffer, headers?: Record<string, string>) => void }} Ctx
 */
/** @typedef {{ auth?: boolean, limit?: number }} RouteOpts */
/** @typedef {RouteOpts & { raw?: false }} JsonRouteOpts */
/** @typedef {RouteOpts & { raw: true }} RawRouteOpts */
/** @typedef {string | RegExp} RoutePattern */
/**
 * @typedef {{ method: string, pattern: RoutePattern, auth: boolean, limit: number } & (
 *   { raw: false, handler: (c: Ctx) => unknown } | { raw: true, handler: (c: Ctx<Buffer>) => unknown })} Route
 */
/** @typedef {ReturnType<typeof createRouter>} Router */

/**
 * @param {Res} res
 * @param {number} code
 * @param {string} type
 * @param {string | Buffer} body
 * @param {Record<string, string>} [headers]
 */
export const send = (res, code, type, body, headers = {}) => {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store", ...headers });
  res.end(body);
};
/**
 * @param {Res} res
 * @param {number} code
 * @param {unknown} obj
 */
export const json = (res, code, obj) => send(res, code, "application/json; charset=utf-8", JSON.stringify(obj));

/**
 * The request body, read up to `limit` bytes (rejects with status 413 past it): text, or a Buffer with raw = true.
 * @overload
 * @param {Req} req
 * @param {number} limit
 * @param {true} raw
 * @returns {Promise<Buffer>}
 */
/**
 * @overload
 * @param {Req} req
 * @param {number} [limit]
 * @param {false} [raw]
 * @returns {Promise<string>}
 */
/**
 * @param {Req} req
 * @param {number} [limit]
 * @param {boolean} [raw]
 * @returns {Promise<Buffer | string>}
 */
export function readBody(req, limit = 8192, raw = false) {
  return new Promise((resolve, reject) => {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on("data", (/** @type {Buffer} */ c) => {
      size += c.length;
      if (size > limit) {
        // Stop reading and let the router answer 413; it closes the connection once that answer is written. Destroying
        // the request here (as before) reset the socket, so the client never saw the 413.
        req.removeAllListeners("data");
        req.pause();
        reject(Object.assign(new Error("cuerpo demasiado grande"), { status: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const b = Buffer.concat(chunks);
      resolve(raw ? b : b.toString("utf8"));
    });
    req.on("error", reject);
  });
}

/**
 * Why a state-changing request is not from the panel's own page, or null when it is (or when it comes from a client
 * that is not a browser and sends neither Origin nor Sec-Fetch-Site). The panel's origin is the Host the server already
 * validated, over http: `Origin: null` (sandboxed frames) and every other origin are refused.
 * @param {Req} req
 * @returns {string | null}
 */
export function foreignRequest(req) {
  const site = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
  if (site === "cross-site" || site === "same-site") return `Sec-Fetch-Site: ${site}`;
  const origin = req.headers.origin;
  if (origin === undefined) return null;
  return String(origin).toLowerCase() === `http://${String(req.headers.host ?? "").toLowerCase()}`
    ? null
    : `Origin: ${origin}`;
}

/** Token por arranque: solo la pagina del panel lo conoce (va dentro de su HTML). */
export function createToken() {
  const value = crypto.randomBytes(24).toString("hex");
  const check = (/** @type {Req} */ req) => {
    const t = String(req.headers["x-monitor-token"] ?? "");
    return t.length === value.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(value));
  };
  return { value, check };
}

/**
 * A number clamped to [min, max]; `def` when the value is not a finite number.
 * @template [D=number]
 * @param {unknown} v
 * @param {D} def
 * @param {number} min
 * @param {number} max
 * @returns {number | D}
 */
export const num = (v, def, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== null ? Math.min(max, Math.max(min, n)) : def;
};

/** @param {{ token: { check: (req: Req) => boolean } }} deps */
export function createRouter({ token }) {
  /** @type {Route[]} */
  const routes = [];
  /**
   * @param {RoutePattern} pattern
   * @param {string} pathname
   * @returns {string[] | null}
   */
  const test = (pattern, pathname) => {
    if (typeof pattern === "string") return pattern === pathname ? [] : null;
    const m = pathname.match(pattern);
    return m ? m.slice(1) : null;
  };

  /**
   * Answers a body that could not be read or parsed (413 closes the connection once the answer is written).
   * @param {Req} req
   * @param {Res} res
   * @param {unknown} e
   */
  function rejectBody(req, res, e) {
    const status = Number(errorField(e, "status") ?? 400);
    if (status === 413) {
      res.setHeader("connection", "close");
      res.once("finish", () => req.destroy()); // the rest of the body is never read
    }
    json(res, status, { ok: false, reason: status === 413 ? "demasiado_grande" : "json_invalido" });
  }

  /**
   * Devuelve true si alguna ruta atendio el pedido.
   * @param {Req} req
   * @param {Res} res
   * @param {URL} url
   * @returns {Promise<boolean>}
   */
  async function handle(req, res, url) {
    let pathMatched = false;
    for (const r of routes) {
      const params = test(r.pattern, url.pathname);
      if (!params) continue;
      pathMatched = true;
      if (r.method !== req.method) continue;
      if (req.method === "POST") {
        const foreign = foreignRequest(req);
        if (foreign) {
          // Before the body is read: nothing of a request from another site is processed, and the connection ends
          // once the answer is written (the body is never read).
          res.setHeader("connection", "close");
          res.once("finish", () => req.destroy());
          json(res, 403, { error: "origen no permitido", detalle: foreign });
          return true;
        }
      }
      if (r.auth && !token.check(req)) {
        json(res, 403, { error: "token inválido" });
        return true;
      }
      const common = {
        req,
        res,
        url,
        params,
        query: url.searchParams,
        json: (/** @type {number} */ code, /** @type {unknown} */ obj) => json(res, code, obj),
        send: (
          /** @type {number} */ code,
          /** @type {string} */ type,
          /** @type {string | Buffer} */ b,
          /** @type {Record<string, string> | undefined} */ h,
        ) => send(res, code, type, b, h),
      };
      if (r.raw) {
        /** @type {Buffer} */
        let body = Buffer.alloc(0);
        if (req.method === "POST") {
          try {
            body = await readBody(req, r.limit, true);
          } catch (e) {
            rejectBody(req, res, e);
            return true;
          }
        }
        await r.handler({ ...common, body });
        return true;
      }
      /** @type {JsonBody} */
      let body = {};
      if (req.method === "POST") {
        try {
          const parsed = JSON.parse((await readBody(req, r.limit)) || "{}");
          // A JSON null, number or string is no body: handlers read fields off it, and null would throw (a 500).
          if (typeof parsed === "object" && parsed !== null) body = parsed;
        } catch (e) {
          rejectBody(req, res, e);
          return true;
        }
      }
      await r.handler({ ...common, body });
      return true;
    }
    if (pathMatched) {
      send(res, 405, "text/plain", "método no permitido");
      return true;
    }
    return false;
  }

  /**
   * @param {string} method
   * @param {RoutePattern} pattern
   * @param {((c: Ctx) => unknown) | ((c: Ctx<Buffer>) => unknown)} handler
   * @param {RouteOpts & { raw?: boolean }} opts
   */
  function add(method, pattern, handler, opts) {
    const common = { method, pattern, auth: opts.auth ?? method === "POST", limit: opts.limit ?? 8192 };
    return opts.raw
      ? routes.push({ ...common, raw: true, handler: /** @type {(c: Ctx<Buffer>) => unknown} */ (handler) })
      : routes.push({ ...common, raw: false, handler: /** @type {(c: Ctx) => unknown} */ (handler) });
  }

  /**
   * @overload
   * @param {RoutePattern} pattern
   * @param {(c: Ctx<Buffer>) => unknown} handler
   * @param {RawRouteOpts} opts
   * @returns {number}
   */
  /**
   * @overload
   * @param {RoutePattern} pattern
   * @param {(c: Ctx) => unknown} handler
   * @param {JsonRouteOpts} [opts]
   * @returns {number}
   */
  /**
   * @param {RoutePattern} pattern
   * @param {((c: Ctx) => unknown) | ((c: Ctx<Buffer>) => unknown)} handler
   * @param {RouteOpts & { raw?: boolean }} [opts]
   */
  function post(pattern, handler, opts = {}) {
    return add("POST", pattern, handler, opts);
  }
  /**
   * @param {RoutePattern} pattern
   * @param {(c: Ctx) => unknown} handler
   * @param {JsonRouteOpts} [opts]
   */
  function get(pattern, handler, opts = {}) {
    return add("GET", pattern, handler, opts);
  }

  return { get, post, handle, routes };
}
