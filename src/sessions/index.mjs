/**
 * Sessions layer entry point: re-exports the public API. The code lives in the sibling modules
 * (db, registry, vscode-state, transcript, state, collect, assets, detail, pending, text). incognito.mjs (the deletion
 * of incognito chats) is not re-exported: only the server entry and the finish step use it.
 */
export { CLAUDE_HOME, CONFLICT_HOURS, DB_PATH, STALE_HOURS } from "../config.mjs";
export { ASSET_TYPES, resolveServable, SECRET_RE } from "./assets.mjs";
export { ago, collectSessions, dailySummary, INCOGNITO_RE, isIncognito, openUrl, sessionRow } from "./collect.mjs";
export { AGENT_SESSIONS_SQL, NOTE_KINDS, openSessionsDb, setSessionMeta } from "./db.mjs";
export { sessionDetail } from "./detail.mjs";
export { classifyRequest, pendingRequest } from "./pending.mjs";
export { processesOfSession, readLiveRegistry } from "./registry.mjs";
export { clip } from "./text.mjs";
export { firstEventAt, recentTranscripts, summarizeTranscript } from "./transcript.mjs";
export { readVscodeUnread } from "./vscode-state.mjs";
