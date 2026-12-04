/**
 * Provider data schemas (spec section 4) and the provider adapter interface types (spec section 5).
 *
 * A provider adapter (Claude, Codex, Gemini, Copilot, an ACP agent) observes the sessions of one terminal agent and,
 * for the owned family, drives them. Every value an adapter yields parses with the schemas below (rule 1 of the
 * conformance suite). The interfaces are types only: no runtime, implementations live in `packages/providers/<id>`.
 *
 * The current API row (`SessionRow`, Spanish states) is derived from `SessionSummary` by the core; `ROW_STATE_OF` is
 * the mapping table of the state.
 */
import { z } from "zod";
import { IsoTime } from "./common.ts";
import type { SessionRow } from "./sessions.ts";

/** The providers of the suite. An ACP agent also carries `agent`: its configured name, for example `"opencode"`. */
export const ProviderId = z.enum(["claude", "codex", "gemini", "copilot", "acp"]);
export type ProviderId = z.infer<typeof ProviderId>;

/** What an adapter can do. Each is valued with a `CapabilityMode`. */
export const CAPABILITIES = [
  "observe",
  "liveState",
  "waitingState",
  "send",
  "approve",
  "interrupt",
  "resume",
  "modelSelect",
  "effortSelect",
  "cost",
  "attachExisting",
] as const;
export const Capability = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof Capability>;

/** `files`: through the tool's session files (an observer); `owned`: through a process the suite started; `both`; `none`. */
export const CapabilityMode = z.enum(["files", "owned", "both", "none"]);
export type CapabilityMode = z.infer<typeof CapabilityMode>;

/** The capability map of an adapter: every capability, each with its mode. */
export const CapabilityMap = z.object(
  Object.fromEntries(CAPABILITIES.map((c) => [c, CapabilityMode])) as Record<Capability, typeof CapabilityMode>,
);
export type CapabilityMap = z.infer<typeof CapabilityMap>;

/** Neutral session state; `unknown` when the tool gives no live signal (Gemini, file-only Codex and Copilot). */
export const ProviderState = z.enum(["working", "waiting", "idle", "closed", "unknown"]);
export type ProviderState = z.infer<typeof ProviderState>;

/** What a waiting session waits for. */
export const WaitingFor = z.enum(["permission", "question", "plan", "dialog", "other"]);
export type WaitingFor = z.infer<typeof WaitingFor>;

/** Who started the session: another tool (the suite only observes it) or the suite itself. */
export const SessionOwner = z.enum(["external", "suite"]);
export type SessionOwner = z.infer<typeof SessionOwner>;

/** Token counts and cost. `costBasis`: the tool reported the cost, the suite estimated it from a price table, or none. */
export const Usage = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  contextTokens: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("what the conversation occupies in the context window"),
  costUsd: z.number().nonnegative().optional(),
  costBasis: z.enum(["reported", "estimated", "none"]),
});
export type Usage = z.infer<typeof Usage>;

/** One session of a provider, in the neutral vocabulary. */
export const SessionSummary = z.object({
  provider: ProviderId,
  agent: z.string().optional().describe("an ACP agent's configured name"),
  id: z.string().min(1),
  title: z.string().optional(),
  cwd: z.string().optional(),
  startedAt: IsoTime.optional(),
  updatedAt: IsoTime.optional(),
  model: z.string().optional(),
  state: ProviderState,
  waitingFor: WaitingFor.optional(),
  pid: z.number().int().positive().optional(),
  owner: SessionOwner,
  usage: Usage.optional(),
  storagePath: z.string().optional().describe("the tool's file for this session, inside its documented folder"),
  formatVersion: z.string().optional().describe("the tool version whose file format the parser read"),
});
export type SessionSummary = z.infer<typeof SessionSummary>;

/**
 * Maps the neutral state of a session to the state the current API serves (`SessionRow.state`, Spanish values). The
 * states `en_pausa` (an open session untouched for a while) and `vacia` (no conversation yet) are derived by the core
 * from timestamps and content, never by an adapter; `unknown` maps to `esperando` until the core ages it.
 */
export const ROW_STATE_OF = {
  working: "trabajando",
  waiting: "necesita_input",
  idle: "esperando",
  closed: "cerrada",
  unknown: "esperando",
} as const satisfies Record<ProviderState, SessionRow["state"]>;

/** The row state of a neutral state. */
export function rowStateOf(state: ProviderState): SessionRow["state"] {
  return ROW_STATE_OF[state];
}

/** An option of an approval request (a permission choice the tool offers). */
export const ApprovalOption = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["allow_once", "allow_session", "allow_persist", "deny"]).optional(),
});
export type ApprovalOption = z.infer<typeof ApprovalOption>;

const Stamp = { at: IsoTime.optional() };

/**
 * The events of a session, a union discriminated by `type`. `message` carries the person's and the assistant's text;
 * `approvalRequest` is answered through `OwnedSession.answer(requestId, decision)`.
 */
export const SessionEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message"), role: z.enum(["user", "assistant"]), text: z.string(), ...Stamp }),
  z.object({ type: z.literal("reasoning"), text: z.string(), ...Stamp }),
  z.object({
    type: z.literal("toolStart"),
    toolId: z.string(),
    tool: z.string(),
    input: z.unknown().optional(),
    ...Stamp,
  }),
  z.object({
    type: z.literal("toolEnd"),
    toolId: z.string(),
    ok: z.boolean(),
    output: z.string().optional(),
    ...Stamp,
  }),
  z.object({
    type: z.literal("approvalRequest"),
    requestId: z.string().min(1),
    tool: z.string(),
    input: z.unknown().optional(),
    options: z.array(ApprovalOption),
    ...Stamp,
  }),
  z.object({
    type: z.literal("approvalResolved"),
    requestId: z.string().min(1),
    decision: z.enum(["allow", "deny"]),
    ...Stamp,
  }),
  z.object({ type: z.literal("turnStart"), ...Stamp }),
  z.object({ type: z.literal("turnEnd"), usage: Usage.optional(), ...Stamp }),
  z.object({ type: z.literal("state"), state: ProviderState, waitingFor: WaitingFor.optional(), ...Stamp }),
  z.object({ type: z.literal("usage"), usage: Usage, ...Stamp }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    code: z.string().optional(),
    fatal: z.boolean().optional().describe("the session cannot go on (a file that does not parse is not fatal)"),
    ...Stamp,
  }),
]);
export type SessionEvent = z.infer<typeof SessionEvent>;

/** An event of `watch()`: a session event with the id of its session. */
export const WatchedEvent = z.intersection(SessionEvent, z.object({ sessionId: z.string().min(1) }));
export type WatchedEvent = z.infer<typeof WatchedEvent>;

/** The answer to an approval request: allow (with its scope and an optionally edited input) or deny (with a message). */
export const Decision = z.discriminatedUnion("behavior", [
  z.object({
    behavior: z.literal("allow"),
    scope: z.enum(["once", "session", "persist"]),
    updatedInput: z.unknown().optional(),
  }),
  z.object({ behavior: z.literal("deny"), message: z.string().optional() }),
]);
export type Decision = z.infer<typeof Decision>;

/**
 * How an owned session handles approvals when it starts: `ask` (every permission asks), `acceptEdits` (file edits go
 * through), `plan` (read only until the plan is approved), `bypass` (nothing asks). An adapter maps it to its tool's own
 * modes (Claude: default, acceptEdits, plan, bypassPermissions) and refuses one the tool cannot honor.
 */
export const ApprovalPolicy = z.enum(["ask", "acceptEdits", "plan", "bypass"]);
export type ApprovalPolicy = z.infer<typeof ApprovalPolicy>;

/** What `detect()` reports about a tool on this machine; `tested` lists the versions the parsers have fixtures for. */
export const Detection = z.object({
  installed: z.boolean(),
  version: z.string().optional(),
  tested: z.array(z.string()),
  executable: z.string().optional().describe("an absolute path; adapters run it without a shell"),
});
export type Detection = z.infer<typeof Detection>;

/** One page of a session read by `readSession`: events oldest first, and the cursor of the next page. */
export const SessionPage = z.object({
  session: SessionSummary,
  events: z.array(SessionEvent),
  cursor: z.string().optional().describe("pass it back to read the next page; absent on the last page"),
  hasMore: z.boolean(),
});
export type SessionPage = z.infer<typeof SessionPage>;

/** What the person sends to an owned session. */
export const UserInput = z.object({
  text: z.string().min(1),
  attachments: z.array(z.object({ path: z.string(), name: z.string().optional() })).optional(),
});
export type UserInput = z.infer<typeof UserInput>;

/** What `open()` needs to start (or resume) an owned session. */
export const OpenSpec = z.object({
  cwd: z.string().min(1),
  prompt: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  approval: ApprovalPolicy.optional(),
  resume: z.string().optional().describe("the id of an existing session of this provider to continue"),
});
export type OpenSpec = z.infer<typeof OpenSpec>;

/** The reason an `answer` is refused when its request id is not the pending one. */
export const ANSWER_REFUSED_REASON = "changed" as const;

/** The filter of `listSessions`. */
export interface SessionFilter {
  cwd?: string;
  since?: Date;
  includeClosed?: boolean;
}

/** The options of `readSession`. */
export interface ReadOptions {
  cursor?: string;
  limit?: number;
}

/** The options of `watch`. */
export interface WatchOptions {
  ids?: string[];
  signal?: AbortSignal;
}

/**
 * A session the suite started and drives. `answer` is bound to the pending request id and is refused with reason
 * `changed` when the id is not the pending one; `setEffort` may relaunch the process (Claude) and must not lose queued
 * input; `close` never leaves a process behind.
 */
export interface OwnedSession {
  id: string;
  send(input: UserInput): Promise<void>;
  events(): AsyncIterable<SessionEvent>;
  answer(requestId: string, decision: Decision): Promise<void>;
  interrupt(): Promise<void>;
  setModel?(model: string): Promise<void>;
  setEffort?(effort: string): Promise<void>;
  close(): Promise<void>;
}

/** The adapter of one provider. `open` exists on the owned family only. */
export interface ProviderAdapter {
  id: ProviderId;
  detect(): Promise<Detection>;
  capabilities(): Record<Capability, CapabilityMode>;
  listSessions(filter?: SessionFilter): AsyncIterable<SessionSummary>;
  readSession(id: string, opts?: ReadOptions): Promise<SessionPage>;
  watch(opts?: WatchOptions): AsyncIterable<WatchedEvent>;
  open?(spec: OpenSpec): Promise<OwnedSession>;
}
