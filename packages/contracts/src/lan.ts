/**
 * Phone access on the home Wi-Fi (`/api/lan*`, src/server/lan.mjs and src/server/routes/lan.mjs). Only from the PC:
 * the routes answer `403 { ok: false, reason: "solo_desde_el_pc" }` to a request that came through the network server.
 */
import { z } from "zod";
import { Failure, IsoTime } from "./common.ts";

/** A private address of the PC (lan.mjs addresses): the Wi-Fi one first, virtual adapters last. */
export const LanAddress = z.object({ nombre: z.string(), address: z.string(), virtual: z.boolean() });
export type LanAddress = z.infer<typeof LanAddress>;

/** A paired phone as `GET /api/lan` lists it (no hash of its secret). */
export const LanDevice = z.object({
  id: z.string(),
  nombre: z.string(),
  creado: IsoTime,
  visto: IsoTime.nullable(),
  vence: IsoTime,
  ip: z.string().nullable(),
  vencido: z.boolean(),
});
export type LanDevice = z.infer<typeof LanDevice>;

/** `GET /api/lan` and a successful `POST /api/lan/activar` (lan.mjs lanState). */
export const LanStatus = z.object({
  ok: z.literal(true),
  enabled: z.boolean(),
  puerto: z.number(),
  escuchando: z
    .array(z.string())
    .describe("addresses the second server listens on (empty when off or when it could not)"),
  direccion: z.string().nullable().describe("the address that would be used"),
  direcciones: z.array(LanAddress),
  error: z.string().nullable().describe("why it is not listening, in words"),
  dispositivos: z.array(LanDevice),
});
export type LanStatus = z.infer<typeof LanStatus>;

/** `POST /api/lan/activar` body: `address` picks the IP (null: automatic); absent leaves the choice as it was. */
export const LanActivateBody = z.object({ on: z.boolean(), address: z.string().nullable().optional() });
export type LanActivateBody = z.infer<typeof LanActivateBody>;

/** `POST /api/lan/activar`: the new state, or `direccion` when the address is not one of the PC's private ones. */
export const LanActivateReply = z.union([LanStatus, Failure]);
export type LanActivateReply = z.infer<typeof LanActivateReply>;

/** `POST /api/lan/emparejar`: the one-use pairing URL with its QR as an SVG string, or why there is none. */
export const LanPairing = z.union([
  z.object({ ok: z.literal(true), url: z.string(), qr: z.string(), vence: IsoTime }),
  Failure,
]);
export type LanPairing = z.infer<typeof LanPairing>;

/** `POST /api/lan/revocar` body and answer. */
export const LanRevokeBody = z.object({ id: z.string() });
export const LanRevokeReply = z.union([z.object({ ok: z.literal(true) }), Failure]);
export type LanRevokeReply = z.infer<typeof LanRevokeReply>;

/** The PC-only refusal of the four routes when the request came through the network server (403). */
export const LanPcOnly = z.object({ ok: z.literal(false), reason: z.literal("solo_desde_el_pc") });
