/** Cost and cache payloads (src/activity/costs.mjs): `GET /api/costos` and the `cache` field of a session row. */
import { z } from "zod";
import { IsoTime, NumberRecord, SessionId } from "./common.ts";

/** The cache of one session (row.cache of GET /api/sesiones; costs.mjs CacheState). */
export const CacheState = z.object({
  vigente: z.boolean().describe("the cache is still valid (or the session is working)"),
  min_restantes: z.number().nullable().describe("minutes left, when valid"),
  vencida_hace_min: z.number().nullable().describe("minutes since it expired, when expired"),
  ctx: z.number().describe("context tokens at the last call"),
  volver_usd: z
    .number()
    .describe("what the next message costs to come back (a read when valid, a rewrite when expired)"),
  reescribir_usd: z.number().describe("what rewriting the whole context costs"),
  mensaje_usd: z.number().describe("what each message costs at this context size"),
  nivel_ctx: z.enum(["ok", "amarillo", "rojo"]),
  seguir_ficha: z.boolean().describe("following from the project card is worth it"),
  inicio_usd: z.number().describe("what a new session from the card costs to start"),
});
export type CacheState = z.infer<typeof CacheState>;

/** One of the most expensive sessions of the month (costs.mjs TopSession). */
export const TopSession = z.object({
  session_id: SessionId,
  titulo: z.string().nullable(),
  usd: z.number(),
  mensajes: z.number(),
  usd_por_mensaje: z.number().nullable(),
  lectura: z.number(),
  escritura: z.number(),
  salida: z.number(),
  subagentes: z.number(),
  recache: z.number(),
  recache_usd: z.number(),
  ctx_max: z.number(),
  desde: IsoTime,
  hasta: IsoTime,
});
export type TopSession = z.infer<typeof TopSession>;

/** Cost and corrections by the main model of the session (costs.mjs MainModelCost). */
export const MainModelCost = z.object({
  modelo: z.string(),
  sesiones: z.number(),
  mensajes: z.number(),
  usd: z.number(),
  usd_por_mensaje: z.number().nullable(),
  correcciones: z.number(),
  correcciones_pct: z.number().nullable(),
});
export type MainModelCost = z.infer<typeof MainModelCost>;

/** `GET /api/costos?mes=YYYY-MM` (costs.mjs MonthAnalysis). */
export const MonthAnalysis = z.object({
  mes: z.string(),
  generado: IsoTime,
  ttl_min: z.number(),
  total_usd: z.number(),
  mensajes: z.number(),
  usd_por_mensaje: z.number().nullable(),
  llamadas: z.number(),
  sesiones: z.number(),
  categorias: z.object({
    lectura_cache: z.number(),
    escritura_cache: z.number(),
    salida: z.number(),
    entrada: z.number(),
  }),
  recache: z.object({ eventos: z.number(), usd: z.number(), perdido_usd: z.number() }),
  escritura_por_pausa: NumberRecord.describe(
    'cache writes by the pause before the call: inicio, "≤5 min", "5-60 min", ">60 min"',
  ),
  por_contexto: z.record(z.string(), z.object({ llamadas: z.number(), usd: z.number() })).describe("by context size"),
  por_dia: NumberRecord,
  por_modelo: NumberRecord,
  top_sesiones: z.array(TopSession),
  por_sesion: z
    .record(z.string(), z.object({ usd: z.number(), mensajes: z.number(), recache_usd: z.number() }))
    .describe("every session of the month (the front-end typedef api-types.js MonthAnalysis omits it)"),
  por_modelo_principal: z.array(MainModelCost),
  concentracion_top10_pct: z.number(),
});
export type MonthAnalysis = z.infer<typeof MonthAnalysis>;
