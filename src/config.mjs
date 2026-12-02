/**
 * Single source of configuration for the panel.
 *
 * Precedence (highest first):
 *   1. CLI flag --port N
 *   2. Environment variables PANEL_* (and the standard CLAUDE_CONFIG_DIR, ADO_ORG_URL, AZ_CLI_PATH)
 *   3. JSON config file: $PANEL_CONFIG, or %APPDATA%\claude-session-panel\config.json
 *      (~/.config/claude-session-panel/config.json outside Windows). See config.example.json.
 *   4. Defaults below.
 *
 * Every path or switch lives here (not in each module): a new install or a second profile (for example a
 * sandbox with its own CLAUDE_CONFIG_DIR and port) is just another config file.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { errorField, errorMessage } from "./errors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(here, "..");
export const APP_NAME = "claude-session-panel";
export const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8")).version;
  } catch {
    return "0.0.0";
  }
})();
const IS_WIN = process.platform === "win32";

const roaming =
  process.env.APPDATA ?? (IS_WIN ? path.join(os.homedir(), "AppData", "Roaming") : path.join(os.homedir(), ".config"));
const local =
  process.env.LOCALAPPDATA ??
  (IS_WIN ? path.join(os.homedir(), "AppData", "Local") : path.join(os.homedir(), ".local", "share"));

/**
 * Env var lookup: PANEL_<name>, then the given alternative names (first defined wins).
 * @param {string} name
 * @param {...string} alt
 * @returns {string | undefined}
 */
function env(name, ...alt) {
  for (const k of [`PANEL_${name}`, ...alt]) {
    const v = process.env[k];
    if (v !== undefined && v !== "") return v;
  }
  return undefined;
}
const envBool = (/** @type {string | undefined} */ v) => (v === undefined ? undefined : !/^(0|false|no|off)$/i.test(v));
const envNum = (/** @type {string | undefined} */ v) =>
  v === undefined || !Number.isFinite(Number(v)) ? undefined : Number(v);
const envList = (/** @type {string | undefined} */ v) =>
  v === undefined
    ? undefined
    : v
        .split(path.delimiter)
        .map((/** @type {string} */ s) => s.trim())
        .filter(Boolean);
/**
 * @template {unknown[]} T
 * @typedef {Exclude<T[number], null | undefined> | (T extends [...unknown[], infer L] ? ([L] extends [NonNullable<L>] ? never : undefined) : undefined)} PickResult
 */

/**
 * First value that is neither undefined nor null; undefined when none is, unless the last candidate is a default.
 * @template {unknown[] | []} T
 * @param {T} vals
 * @returns {PickResult<T>}
 */
const pick = (...vals) => /** @type {PickResult<T>} */ (vals.find((v) => v !== undefined && v !== null));

export const CONFIG_FILE = path.resolve(env("CONFIG") ?? path.join(roaming, APP_NAME, "config.json"));

/**
 * The JSON config file (see config.example.json); every key is optional and read as written, without validation.
 * @typedef {object} ConfigFile
 * @property {string} [profile]
 * @property {number} [port]
 * @property {string} [claudeHome]
 * @property {string[]} [workspaceRoots]
 * @property {string[]} [deprioritizedRepos]
 * @property {string[]} [stopwords]
 * @property {{types?: string[], groups?: string[], groupsLabel?: string}} [tags]
 * @property {string} [dataDir]
 * @property {string} [database]
 * @property {string} [projectsDir]
 * @property {string} [attachmentsDir]
 * @property {boolean} [projectsHistory]
 * @property {Record<string, number>} [limits]
 * @property {number} [reservationHours]
 * @property {{enabled?: boolean, model?: string, claudeExe?: string, cwd?: string}} [scribe]
 * @property {{label?: string, exe?: string, userDataDir?: string, workspace?: string, titlePattern?: string}} [vscode]
 * @property {boolean} [keyboard]
 * @property {{enabled?: boolean, idleMinutes?: number}} [cliSessions]
 * @property {{shellCommands?: boolean}} [escalation]
 * @property {{enabled?: boolean}} [jefe]
 * @property {{enabled?: boolean}} [jarvis]
 * @property {{enabled?: boolean, approvals?: boolean}} [voice]
 * @property {number} [cacheTtlMinutes]
 * @property {{org?: string}} [azureDevOps]
 * @property {{enabled?: boolean}} [github]
 * @property {string} [locale]
 * @property {number} [staleHours]
 * @property {number} [conflictHours]
 * @property {number} [permissionWaitSeconds]
 */

/** @returns {ConfigFile} */
function readConfigFile() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch (e) {
    if (errorField(e, "code") !== "ENOENT") console.error(`[config] could not read ${CONFIG_FILE}: ${errorMessage(e)}`);
    return {};
  }
}
const file = readConfigFile();
/**
 * A sub-object of the config file, or an empty one.
 * @template {"tags" | "scribe" | "vscode" | "azureDevOps" | "github" | "cliSessions" | "escalation" | "jefe" | "jarvis" | "voice"} K
 * @param {K} k
 * @returns {NonNullable<ConfigFile[K]>}
 */
const sub = (k) => {
  const v = file[k];
  return v && typeof v === "object"
    ? /** @type {NonNullable<ConfigFile[K]>} */ (v)
    : /** @type {NonNullable<ConfigFile[K]>} */ ({});
};
/** Expands %VAR% and a leading ~ in paths coming from the config file. */
const expand = (/** @type {string} */ p) =>
  p.replace(/%([^%]+)%/g, (m, k) => process.env[k] ?? m).replace(/^~(?=$|[\\/])/, os.homedir());
const resolvePath = (/** @type {string | null | undefined} */ p) => (p ? path.resolve(expand(p)) : null);

// ---------- identity ----------
export const PROFILE = String(pick(env("PROFILE"), file.profile, "default"));

const args = process.argv.slice(2);
const portIdx = args.indexOf("--port");
export const PORT = Number(pick(portIdx >= 0 ? args[portIdx + 1] : undefined, envNum(env("PORT")), file.port, 7820));

// ---------- where Claude Code and your work live ----------
export const CLAUDE_HOME = path.resolve(
  pick(process.env.CLAUDE_CONFIG_DIR, resolvePath(file.claudeHome), path.join(os.homedir(), ".claude")),
);

/**
 * Folders that contain your repositories as direct children (e.g. C:\src, with C:\src\my-repo inside).
 * Used to name the repo a session touches, to detect clashes and to decide which generated files the panel
 * may preview. Empty = learned automatically from the working directories of your sessions (parent of each git root).
 */
export const WORKSPACE_ROOTS = (envList(env("WORKSPACE_ROOTS")) ?? file.workspaceRoots ?? [])
  .map(resolvePath)
  .filter((p) => p !== null);
/** Repos that almost every session touches (a control-plane repo): listed last and ignored for suggestions. */
export const DEPRIORITIZED_REPOS = new Set(
  (file.deprioritizedRepos ?? []).map((/** @type {string} */ s) => String(s).toLowerCase()),
);
/** Extra words ignored when suggesting a project for a session (besides the built-in generic ones). */
export const STOPWORDS = (file.stopwords ?? []).map((/** @type {string} */ s) => String(s).toLowerCase());
/** Tag families shown in Projects: one "type" per project and "groups" (area, team, client...). */
const tags = sub("tags");
export const TAGS = {
  types: Array.isArray(tags.types) ? tags.types.map(String) : ["proyectos-de-mejora", "entregas", "soporte", "gestion"],
  groups: Array.isArray(tags.groups) ? tags.groups.map(String) : [],
  groupsLabel: typeof tags.groupsLabel === "string" ? tags.groupsLabel : "Grupo",
};

// ---------- panel data ----------
export const DATA_DIR = path.resolve(
  pick(resolvePath(env("DATA_DIR")), resolvePath(file.dataDir), path.join(local, APP_NAME)),
);
export const DB_PATH = path.resolve(
  pick(resolvePath(env("DB")), resolvePath(file.database), path.join(DATA_DIR, "panel.db")),
);

// ---------- projects (project card + threads, with git history) ----------
export const PROJECTS_DIR = path.resolve(
  pick(resolvePath(env("PROJECTS_DIR")), resolvePath(file.projectsDir), path.join(DATA_DIR, "projects")),
);
export const TOOLS_DIR = path.resolve(pick(resolvePath(env("TOOLS_DIR")), path.join(APP_ROOT, "tools")));
export const HISTORY_ON = pick(envBool(env("PROJECTS_GIT")), file.projectsHistory, true);
export const LIMITS = { ficha: 4500, hilo: 5500, instrucciones: 16000, ...(file.limits ?? {}) };
export const RESERVATION_HOURS = Number(pick(file.reservationHours, 24));

/** Attachments sent from the panel to a chat: kept out of synced folders and deleted after `dias` days. */
export const ATTACHMENTS = {
  dir: path.resolve(
    pick(resolvePath(env("ATTACHMENTS_DIR")), resolvePath(file.attachmentsDir), path.join(DATA_DIR, "attachments")),
  ),
  maxBytes: 25 * 1024 * 1024,
  dias: 30,
};

// ---------- scribe (keeps thread logs up to date with a cheap model) ----------
const scribe = sub("scribe");
/**
 * The `claude` CLI the scribe runs: the native install (~/.local/bin), then PATH, then the binary bundled with the
 * newest VS Code extension. Someone who only installed the extension has no `claude` on PATH (found on a clean
 * Windows 11 VM, 2026-11-26): without the last step the scribe stayed "on" but could never run.
 */
function findClaude() {
  const exe = IS_WIN ? "claude.exe" : "claude";
  const native = path.join(os.homedir(), ".local", "bin", exe);
  if (fs.existsSync(native)) return native;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const p = path.join(dir, exe);
    if (fs.existsSync(p)) return p;
  }
  for (const base of [".vscode", ".vscode-insiders", ".cursor"]) {
    const extDir = path.join(os.homedir(), base, "extensions");
    let names = [];
    try {
      names = fs.readdirSync(extDir).filter((n) => n.toLowerCase().startsWith("anthropic.claude-code-"));
    } catch {
      continue;
    }
    names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const n of names) {
      const p = path.join(extDir, n, "resources", "native-binary", exe);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
const defaultClaude = findClaude() ?? "claude";
export const SCRIBE = {
  on: pick(envBool(env("SCRIBE")), scribe.enabled, true),
  model: String(pick(env("SCRIBE_MODEL"), scribe.model, "haiku")),
  claude: pick(resolvePath(env("CLAUDE_EXE")), resolvePath(scribe.claudeExe), defaultClaude),
  // Empty folder: `claude -p` runs there without any project CLAUDE.md.
  cwd: path.resolve(pick(resolvePath(env("SCRIBE_CWD")), resolvePath(scribe.cwd), path.join(DATA_DIR, "scribe-cwd"))),
};

// ---------- panel-owned sessions (claude -p driven by the panel instead of a VS Code tab) ----------
const cliSessions = sub("cliSessions");
export const CLI_SESSIONS = {
  on: pick(envBool(env("CLI_SESSIONS")), cliSessions.enabled, true),
  // An idle process (no turn running, nothing pending) is closed after this; the next message resumes it.
  idleMin: Number(pick(envNum(env("CLI_IDLE_MIN")), cliSessions.idleMinutes, 15)),
  // The stream-json protocol is not a documented public API: the panel warns when the CLI differs from this.
  tested: "2.1.287",
};

// ---------- verifiable tasks with escalation (panel-cli/escalation.mjs) ----------
const escalation = sub("escalation");
export const ESCALATION = {
  // The verification command a person types in the panel runs WITHOUT a shell by default (an executable and its
  // arguments); with this on it runs through the system shell, so && | > and %VAR% work. A token holder can run any
  // command either way: the setting only decides whether shell syntax is interpreted (dependency-security S2).
  shellCommands: pick(envBool(env("ESCALATION_SHELL")), escalation.shellCommands, false),
};

// ---------- Jefe, Jarvis and voice (upstream feat/jefe; every one off by default) ----------
/**
 * "Jefe": one free message picks the project and the thread, and the panel launches a panel session (POST /api/jefe).
 * Off: the routes answer 404 and the page shows nothing of it.
 */
export const JEFE = { on: pick(envBool(env("JEFE")), sub("jefe").enabled, false) };
/**
 * "Jarvis": a long-lived panel session (Sonnet) that runs the panel through the CLI. It needs the panel sessions
 * (cliSessions) and is never auto-accepted. Off: the routes answer 404.
 */
export const JARVIS = { on: pick(envBool(env("JARVIS")), sub("jarvis").enabled, false) && CLI_SESSIONS.on };
const voice = sub("voice");
/**
 * Voice on the PC: dictation and spoken replies to Jarvis (the browser sends the audio to its vendor's service: Google in
 * Chrome, Microsoft in Edge). `approvals` lets the person answer Jarvis's permissions and questions by voice; it needs
 * `enabled`. Voice talks to Jarvis, so it is on only when Jarvis is.
 */
export const VOICE = {
  on: pick(envBool(env("VOICE")), voice.enabled, false) && JARVIS.on,
  approvals:
    pick(envBool(env("VOICE")), voice.enabled, false) &&
    JARVIS.on &&
    pick(envBool(env("VOICE_APPROVALS")), voice.approvals, false),
};

// ---------- VS Code ----------
const vs = sub("vscode");
export const VSCODE = {
  label: String(pick(vs.label, "VS Code")),
  exe: pick(
    resolvePath(env("VSCODE_EXE")),
    resolvePath(vs.exe),
    IS_WIN ? path.join(local, "Programs", "Microsoft VS Code", "Code.exe") : "code",
  ),
  // Only set when the panel drives a separate VS Code instance (sandbox profile); null = the normal one.
  userDataDir: pick(resolvePath(env("VSCODE_USER_DIR")), resolvePath(vs.userDataDir)),
  // Folder or .code-workspace opened when no VS Code window is running.
  workspace: pick(resolvePath(env("VSCODE_WORKSPACE")), resolvePath(vs.workspace)),
  // Title of the window with a NEW chat focused (the tab is still called "Claude Code"). Enter is only pressed
  // when the window in front matches this.
  // The folder part is optional: with no folder open VS Code titles the window "Claude Code - Visual Studio Code"
  // (found on a clean VM: the new chat opened but its prompt was never sent, send_reason no_window).
  titleRe: String(pick(vs.titlePattern, "^Claude Code( - .+)? - Visual Studio Code( - Insiders)?$")),
};

// Keyboard / UI Automation on existing tabs (send text, approve permissions, auto-accept). Windows only.
export const KEYBOARD_ON = IS_WIN && pick(envBool(env("KEYBOARD")), file.keyboard, true);

// ---------- optional integrations ----------
const ado = sub("azureDevOps");
const adoOrg = String(pick(env("ADO_ORG", "ADO_ORG_URL"), ado.org, "")).replace(/\/+$/, "");
/** Azure DevOps organization URL (https://dev.azure.com/<org>) or null when the integration is off. */
export const ADO_ORG = /^https:\/\/dev\.azure\.com\/[\w-]+$/.test(adoOrg) ? adoOrg : null;
/** GitHub PR status through the `gh` CLI (only if it is installed and logged in). */
export const GITHUB_ON = pick(envBool(env("GITHUB")), sub("github").enabled, true);

// ---------- display ----------
/**
 * Locale for numbers and dates (a BCP 47 tag such as "es-CL" or "en-US"). The interface text is Spanish, so the
 * default keeps the formatting it was written with. Dates are always shown in the machine's (and the browser's) own
 * time zone; there is no time zone setting.
 */
/** @param {string | null | undefined} v */
function pickLocale(v) {
  if (v === undefined || v === null || v === "") return "es-CL";
  try {
    const ok = Intl.DateTimeFormat.supportedLocalesOf([String(v)]);
    if (ok.length) return ok[0];
  } catch {
    /* not a valid tag: reported below */
  }
  console.error(`[config] locale "${v}" is not a supported BCP 47 tag; using es-CL`);
  return "es-CL";
}
export const LOCALE = pickLocale(pick(env("LOCALE"), file.locale));

// ---------- timings ----------
export const STALE_HOURS = Number(pick(envNum(env("STALE_HOURS")), file.staleHours, 3));
export const CONFLICT_HOURS = Number(pick(envNum(env("CONFLICT_HOURS")), file.conflictHours, 24));
// Prompt cache lifetime used by Claude Code (1 h writes, measured in the transcripts). Drives the "cache expires in" badge.
export const CACHE_TTL_MIN = Number(pick(envNum(env("CACHE_TTL_MIN")), file.cacheTtlMinutes, 60));
export const PERMISSION_WAIT_S = Number(pick(envNum(env("PERMISSION_WAIT_S")), file.permissionWaitSeconds, 120));

/** What the front end needs (embedded in the HTML, no secrets). */
export function publicConfig() {
  return {
    perfil: PROFILE,
    vscode_label: VSCODE.label,
    flujos_dir: PROJECTS_DIR,
    limits: LIMITS,
    brief_migracion: path.join(TOOLS_DIR, "MIGRATION_BRIEF.md"),
    extractor: path.join(TOOLS_DIR, "extract-transcript.cjs"),
    historial: HISTORY_ON,
    escriba: SCRIBE.on,
    teclado: KEYBOARD_ON,
    // A separate VS Code instance cannot receive vscode:// links from the browser: route them through the server.
    links_via_server: !!VSCODE.userDataDir,
    ado: !!ADO_ORG,
    tags: TAGS,
    locale: LOCALE,
    sesiones_cli: CLI_SESSIONS.on,
    roots: WORKSPACE_ROOTS,
    jefe: JEFE.on,
    jarvis: JARVIS.on,
    voz: VOICE.on,
    voz_permisos: VOICE.approvals,
  };
}

/** @type {boolean | null} */
let elevated = null;
/**
 * Does the panel run as administrator? Then everything it opens (VS Code on restart, claude sessions, their terminals)
 * comes out elevated: VS Code shows "[Administrator]" (upstream 302baab). `net session` only works elevated. Measured
 * once by panelElevated.
 * @param {{ platform?: string, probe?: () => void }} [opts] for tests: the platform and the command that throws when the process is not elevated
 * @returns {boolean}
 */
export function detectElevation({ platform = process.platform, probe = netSession } = {}) {
  if (platform !== "win32") return false;
  try {
    probe();
    return true;
  } catch {
    return false;
  }
}
/** net.exe by absolute path: a bare name resolves through PATH and the current folder, so a planted net.exe would run. */
const NET_EXE = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "net.exe");
function netSession() {
  execFileSync(NET_EXE, ["session"], { stdio: "ignore", windowsHide: true, timeout: 5000 });
}
/** Whether this process is elevated (detectElevation, measured the first time it is asked). */
export function panelElevated() {
  elevated ??= detectElevation();
  return elevated;
}

/** Summary printed at startup and served by /api/diagnostico. */
export function describeConfig() {
  return {
    elevated: panelElevated(),
    config_file: CONFIG_FILE,
    config_file_found: fs.existsSync(CONFIG_FILE),
    profile: PROFILE,
    port: PORT,
    claude_home: CLAUDE_HOME,
    workspace_roots: WORKSPACE_ROOTS,
    data_dir: DATA_DIR,
    database: DB_PATH,
    projects_dir: PROJECTS_DIR,
    scribe: SCRIBE.on ? SCRIBE.model : false,
    scribe_cli: SCRIBE.claude,
    scribe_cli_found: SCRIBE.claude !== "claude" && fs.existsSync(SCRIBE.claude),
    keyboard: KEYBOARD_ON,
    azure_devops: ADO_ORG,
    github: GITHUB_ON,
    vscode: VSCODE.exe,
    locale: LOCALE,
    cli_sessions: CLI_SESSIONS.on ? { idle_minutes: CLI_SESSIONS.idleMin, tested_cli: CLI_SESSIONS.tested } : false,
    escalation_shell_commands: ESCALATION.shellCommands,
    jefe: JEFE.on,
    jarvis: JARVIS.on,
    voice: VOICE.on ? { approvals: VOICE.approvals } : false,
  };
}
