/** Git and pull request state (`GET /api/git`, src/integrations/git.mjs gitInfo). */
import { z } from "zod";

/** Git state of one repository (git.mjs RepoState, an entry of `repos`). */
export const GitRepoState = z.object({
  branch: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number(),
  behind: z.number(),
  changed: z.number(),
  untracked: z.number(),
  last: z.object({ hash: z.string(), when: z.string(), subject: z.string() }).nullable(),
  error: z.string().nullable(),
});
export type GitRepoState = z.infer<typeof GitRepoState>;

/**
 * Readable state of a pull request (git.mjs prState). `key` is one of cargando, error, completado, abandonado,
 * borrador, rechazado, esperando, aprobado, revision; the server's own type says only `string`.
 */
export const PrStateLabel = z.object({ key: z.string(), label: z.string(), detail: z.string().optional() });
export type PrStateLabel = z.infer<typeof PrStateLabel>;

/** A pull request of `/api/git` (what `fetchPr` read, plus `state`). */
export const GitPr = z.object({
  state: PrStateLabel,
  status: z.string().optional().describe("active | completed | abandoned"),
  isDraft: z.boolean().optional(),
  title: z.string().optional(),
  votes: z.array(z.number()).optional(),
  merge: z.string().optional(),
  target: z.string().optional(),
  source: z.string().optional(),
  error: z.string().optional(),
});
export type GitPr = z.infer<typeof GitPr>;

/** `GET /api/git`: the repos and pull requests of the sessions of the last 24 hours, from the cache. */
export const GitInfo = z.object({
  repos: z.record(z.string(), GitRepoState),
  prs: z.record(z.string(), GitPr),
});
export type GitInfo = z.infer<typeof GitInfo>;
