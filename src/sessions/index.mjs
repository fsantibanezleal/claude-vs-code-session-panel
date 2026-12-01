/**
 * Sessions layer entry point: re-exports the public API. The code lives in the sibling modules
 * (db, registry, vscode-state, transcript, state, collect, assets, detail, pending, text).
 */
export { CLAUDE_HOME, DB_PATH, STALE_HOURS, CONFLICT_HOURS } from "../config.mjs";
export { AGENT_SESSIONS_SQL, NOTE_KINDS, setSessionMeta, openSessionsDb } from "./db.mjs";
export { clip } from "./text.mjs";
export { summarizeTranscript } from "./transcript.mjs";
export { readLiveRegistry } from "./registry.mjs";
export { readVscodeUnread } from "./vscode-state.mjs";
export { openUrl, collectSessions, sessionRow, dailySummary, ago } from "./collect.mjs";
export { ASSET_TYPES, SECRET_RE, resolveServable } from "./assets.mjs";
export { sessionDetail } from "./detail.mjs";
export { pendingRequest } from "./pending.mjs";
