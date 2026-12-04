/** The day activity payload (`GET /api/actividad`, src/activity/activity.mjs dayActivity). */
import { z } from "zod";
import { Day, IsoTime, NumberRecord, OpenUrl, SessionId, SessionState } from "./common.ts";

/** Token counts: input, output, cache read, cache written (5 minutes), cache written (1 hour). */
export const TokenCount = z.object({
  in: z.number(),
  out: z.number(),
  cr: z.number(),
  cw5: z.number(),
  cw1: z.number(),
});
export type TokenCount = z.infer<typeof TokenCount>;

/** One session of the day (dayActivity `sessions`). */
export const DaySession = z.object({
  session_id: SessionId,
  title: z.string(),
  repos: z.array(z.string()),
  workspace: z.string().nullable(),
  state: SessionState,
  open_url: OpenUrl,
  segments: z.array(z.object({ k: z.enum(["trabajando", "esperando"]), a: IsoTime, b: IsoTime })),
  working_ms: z.number(),
  waiting_ms: z.number(),
  prompts: z.number(),
  tokens: TokenCount,
  cost_usd: z.number(),
  by_model: NumberRecord.describe("cost by model name"),
  unknown_model: z.boolean(),
});
export type DaySession = z.infer<typeof DaySession>;

/** `GET /api/actividad?dia=YYYY-MM-DD`. */
export const DayActivity = z.object({
  day: Day,
  day_start: IsoTime,
  now: IsoTime,
  sessions: z.array(DaySession),
  total: z.object({
    working_ms: z.number(),
    waiting_ms: z.number(),
    cost_usd: z.number(),
    prompts: z.number(),
    tokens: TokenCount,
  }),
});
export type DayActivity = z.infer<typeof DayActivity>;
