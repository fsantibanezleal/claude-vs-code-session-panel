/**
 * Panel on the home Wi-Fi (server/lan.mjs). Only from the PC: lan.mjs does not let /api/lan through from the network,
 * and the routes check again (lan.mjs marks the requests that came through the network server).
 *   GET  /api/lan             state: on, IP, paired devices
 *   POST /api/lan/activar     { on, address? }   switches it on or off (no panel restart)
 *   POST /api/lan/emparejar   {}                 one-use code (5 min) + QR as SVG
 *   POST /api/lan/revocar     { id }             removes a device
 */
import { createPairing, isNetworkRequest, lanState, revoke, setLan } from "../lan.mjs";

/** @typedef {import("../http.mjs").Router} Router */
/** @typedef {import("../http.mjs").Ctx} Ctx */

/** @param {Router} router */
export function register(router) {
  const pcOnly = (/** @type {(c: Ctx) => unknown} */ fn) => async (/** @type {Ctx} */ c) => {
    if (isNetworkRequest(c.req)) return c.json(403, { ok: false, reason: "solo_desde_el_pc" });
    await fn(c);
  };
  router.get(
    "/api/lan",
    pcOnly((c) => c.json(200, lanState())),
  );
  router.post(
    "/api/lan/activar",
    pcOnly(async (c) => {
      const address = "address" in c.body ? (typeof c.body.address === "string" ? c.body.address : null) : undefined;
      c.json(200, await setLan(c.body.on === true, address === undefined ? {} : { address }));
    }),
  );
  router.post(
    "/api/lan/emparejar",
    pcOnly((c) => c.json(200, createPairing())),
  );
  router.post(
    "/api/lan/revocar",
    pcOnly((c) => c.json(200, revoke(String(c.body.id ?? "")))),
  );
}
