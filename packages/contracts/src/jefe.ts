/**
 * The Jefe (one message routed to a project and thread, then launched as a panel session) and Jarvis (a panel session
 * that stays alive between messages). Source: src/server/routes/jefe.mjs and jarvis.mjs, src/projects/router.mjs
 * (RouteOption, RouteResult), src/projects/jarvis.mjs. Every route is off by default (config jefe.enabled and
 * jarvis.enabled): off answers `404 { ok: false, reason: "jefe_desactivado" | "jarvis_desactivado" | "cli_desactivado" }`.
 */
import { z } from "zod";
import { Failure, OkOnly, SessionId } from "./common.ts";

/** What the page needs to build the first message with prompts.js (added to every option by the route). */
export const JefeOptionInfo = z.object({
  slug: z.string().optional(),
  title: z.string().optional(),
  ficha_path: z.string().optional(),
  perfil: z.string().nullable().optional(),
  instrucciones: z.object({ exists: z.boolean(), path: z.string().optional() }),
  historias: z.array(z.object({ id: z.union([z.number(), z.string()]) })),
  nuevo: z.boolean().optional(),
});
export type JefeOptionInfo = z.infer<typeof JefeOptionInfo>;

export const RouteAction = z.enum(["enviar_chat", "seguir_hilo", "hilo_nuevo", "retomar", "proyecto_nuevo", "suelto"]);
export type RouteAction = z.infer<typeof RouteAction>;

/** One destination (projects/router.mjs RouteOption): an option the person can pick. */
export const RouteOption = z.object({
  accion: RouteAction,
  motivo: z.string(),
  chat: z.string().optional().describe("full session id (enviar_chat)"),
  chat_titulo: z.string().optional(),
  chat_estado: z.string().optional(),
  motor: z.string().nullable().optional(),
  proyecto: z.string().nullable().optional(),
  hilo: z.string().nullable().optional(),
  hilo_file: z.string().optional(),
  hilo_nuevo: z.string().optional(),
  proyecto_nuevo: z.string().optional(),
  titulo: z.string().optional(),
  cwd: z.string().optional(),
  confianza: z.number().optional(),
  info: JefeOptionInfo.nullable()
    .optional()
    .describe("added by POST /api/jefe: null for a loose or send-to-chat option"),
});
export type RouteOption = z.infer<typeof RouteOption>;

/** One of several tasks of a message, with its own destination. */
export const RouteTask = z.object({ texto: z.string(), decision: RouteOption });
export type RouteTask = z.infer<typeof RouteTask>;

/** The decision of the router (projects/router.mjs RouteResult) plus `cli`: panel sessions are on. */
export const JefeDecision = z.object({
  ok: z.literal(true),
  decision: RouteOption,
  alternativas: z.array(RouteOption),
  tareas: z.array(RouteTask).describe("the tasks of a message with two or more; always present, empty otherwise"),
  fuente: z.enum(["modelo", "pistas"]),
  error: z.string().nullable(),
  auto: z.boolean(),
  cost: z.number(),
  cli: z.boolean(),
});
export type JefeDecision = z.infer<typeof JefeDecision>;

/** `POST /api/jefe` body (64 KiB). */
export const JefeBody = z.object({ texto: z.string() });
export type JefeBody = z.infer<typeof JefeBody>;

/** `POST /api/jefe` answer: the decision, or `no_text` (the route adds `cli` to both); `jefe_desactivado` is a 404 without `cli`. */
export const JefeReply = z.union([JefeDecision, Failure.extend({ cli: z.boolean() })]);
export type JefeReply = z.infer<typeof JefeReply>;

/** `POST /api/jefe/lanzar` body (128 KiB). */
export const JefeLaunchBody = z.object({
  texto: z.string().optional(),
  opcion: RouteOption,
  prompt: z.string(),
  model: z.string().optional(),
  effort: z.string().optional(),
  modo: z.string().optional(),
  cwd: z.string().optional(),
});
export type JefeLaunchBody = z.infer<typeof JefeLaunchBody>;

/**
 * `POST /api/jefe/lanzar` answer: a launched session (`session_id`, `opcion`, `cwd`), a message written to an open chat
 * (`enviado: true`, with the action result of that chat), or a failure that may carry `paso` (`crear_proyecto`,
 * `crear_hilo`: the step that failed). The send-to-chat form spreads the VS Code action result, an open object.
 */
export const JefeLaunchReply = z.union([
  z.looseObject({
    ok: z.literal(true),
    session_id: SessionId,
    opcion: RouteOption,
    cwd: z.string().optional(),
    enviado: z.boolean().optional(),
  }),
  z.looseObject({
    ok: z.boolean().optional(),
    reason: z.string().optional(),
    error: z.string().optional(),
    paso: z.string().optional(),
    session_id: SessionId.optional(),
    opcion: RouteOption.optional(),
    enviado: z.boolean().optional(),
  }),
]);
export type JefeLaunchReply = z.infer<typeof JefeLaunchReply>;

/** `GET /api/jarvis`. */
export const JarvisStatus = z.object({
  ok: z.literal(true),
  session_id: SessionId.nullable(),
  vivo: z.boolean(),
  estado: z.string().nullable(),
  model: z.string(),
  effort: z.string(),
});
export type JarvisStatus = z.infer<typeof JarvisStatus>;

/** `POST /api/jarvis` body (128 KiB). */
export const JarvisTalkBody = z.object({ texto: z.string() });
export type JarvisTalkBody = z.infer<typeof JarvisTalkBody>;

/** `POST /api/jarvis`: the session it wrote to or created (`nueva`), `no_text` for a message under 2 characters. */
export const JarvisTalkReply = z.union([
  z.object({ ok: z.literal(true), session_id: SessionId, nueva: z.boolean(), en_cola: z.boolean().optional() }),
  Failure,
]);
export type JarvisTalkReply = z.infer<typeof JarvisTalkReply>;

/** `POST /api/jarvis/nuevo`: the previous conversation is archived and forgotten. */
export const JarvisResetReply = z.union([OkOnly.extend({ anterior: SessionId.nullable() }), Failure]);
export type JarvisResetReply = z.infer<typeof JarvisResetReply>;
