/**
 * Remote approval of tool permissions (`/api/permisos*`, src/automation/permissions.mjs): the mode, the requests the
 * PermissionRequest hook recorded and the person's decisions.
 */
import { z } from "zod";
import { IsoTime } from "./common.ts";

/** Whether remote approval is on, and until when. */
export const PermissionMode = z.object({ on: z.boolean(), until: IsoTime.nullable() });
export type PermissionMode = z.infer<typeof PermissionMode>;

/** What the server recorded about the hook's calls (permissions.mjs HookSeen); null before the first call. */
export const HookSeen = z.object({
  count: z.number(),
  first_at: IsoTime,
  last_at: IsoTime,
  last_tool: z.string().nullable(),
  last_session: z.string().nullable(),
  last_mode_on: z.boolean(),
});
export type HookSeen = z.infer<typeof HookSeen>;

/** A request as listRequests serves it: a row of permission_requests without its stored input, plus a preview. */
export const PermissionRequestView = z.object({
  id: z.string(),
  session_id: z.string().nullable(),
  cwd: z.string().nullable(),
  agent: z.string().nullable(),
  tool_name: z.string().nullable(),
  summary: z.string().nullable(),
  risky: z.boolean(),
  risk_reason: z.string().nullable(),
  created_at: IsoTime.nullable(),
  expires_at: IsoTime.nullable(),
  status: z.enum(["pending", "allow", "deny", "expired"]),
  decided_at: IsoTime.nullable(),
  file: z.string().nullable(),
  preview: z.object({
    old: z.string().optional(),
    new: z.string().optional(),
    content: z.string().optional(),
    command: z.string().optional(),
  }),
});
export type PermissionRequestView = z.infer<typeof PermissionRequestView>;

/** `GET /api/permisos`. */
export const PermissionsState = z.object({
  mode: PermissionMode,
  wait_secs: z.number(),
  requests: z.array(PermissionRequestView),
  hook: HookSeen.nullable(),
});
export type PermissionsState = z.infer<typeof PermissionsState>;

/** `POST /api/permisos/modo` body: `hours` is clamped to 0.25..24 by the server (default 4). */
export const PermissionModeBody = z.object({ on: z.boolean(), hours: z.number().optional() });
export type PermissionModeBody = z.infer<typeof PermissionModeBody>;

/** `POST /api/permisos/decidir` body; `ids` keeps the first 100 strings. */
export const PermissionDecideBody = z.object({
  ids: z.array(z.string()),
  decision: z.enum(["allow", "deny"]),
  skip_risky: z.boolean().optional(),
});
export type PermissionDecideBody = z.infer<typeof PermissionDecideBody>;

/** The answer of `POST /api/permisos/decidir`: how many pending requests changed. */
export const PermissionDecideReply = z.object({ changed: z.number() });
export type PermissionDecideReply = z.infer<typeof PermissionDecideReply>;
