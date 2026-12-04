/** The transcript search payload (`GET /api/buscar`, src/activity/search.mjs searchTranscripts). */
import { z } from "zod";
import { IsoTime, OpenUrl, SessionId } from "./common.ts";

/** One conversation with matches. `hits[].role` is "tú" (the person) or "claude". */
export const SearchResult = z.object({
  session_id: SessionId,
  title: z.string(),
  repos: z.array(z.string()),
  last_activity: IsoTime.nullable(),
  open_url: OpenUrl,
  total: z.number(),
  hits: z.array(z.object({ role: z.string(), at: IsoTime.nullable(), snippet: z.string() })),
});
export type SearchResult = z.infer<typeof SearchResult>;

export const SearchPayload = z.object({
  q: z.string(),
  terms: z.array(z.string()),
  days: z.number(),
  scanned: z.number(),
  read: z.number(),
  truncated: z.boolean(),
  ms: z.number(),
  results: z.array(SearchResult),
});
export type SearchPayload = z.infer<typeof SearchPayload>;
