/**
 * The command line of claude-sessions: the subcommand, the flags, the positional arguments and the two ways a command
 * ends (`out` with its result, `fail` with an error). Read once from process.argv, like the entry point that uses it.
 *
 * Every command accepts --json (one JSON document on stdout). Exit codes: 0 ok or nothing to attend, 1 error,
 * 2 wrong usage, 3 something to attend (clashes: another session touches the path; vscode state: hidden or ghost).
 */

const argv = process.argv.slice(2);
/** The subcommands that act on the running panel (implemented in actions.mjs). */
export const ACTION_COMMANDS = ["pendientes", "responder", "enviar", "archivar", "hilo", "nueva", "derivar"];
const SUBCOMMANDS = new Set([
  "sesiones",
  "choques",
  "proyectos",
  "ficha",
  "vscode",
  "terminar",
  "ayuda",
  "help",
  ...ACTION_COMMANDS,
]);
const hasSub = SUBCOMMANDS.has(argv[0]);
/** The subcommand (no subcommand is the session summary). */
export const sub = hasSub ? argv[0] : argv.includes("--help") || argv.includes("-h") ? "ayuda" : "sesiones";
/** The arguments after the subcommand. */
export const args = hasSub ? argv.slice(1) : argv;

/** @param {string} f */
export const flag = (f) => args.includes(f);

/**
 * The value that follows an option, or undefined.
 * @param {string} f
 * @returns {string | undefined}
 */
export const val = (f) => {
  const i = args.indexOf(f);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v && !v.startsWith("--") ? v : undefined;
};

// Positionals: what is neither an option nor the value of an option that takes one.
const WITH_VALUE = new Set([
  "--hours",
  "--horas",
  "--excluir",
  "--opcion",
  "--expect",
  "--cwd",
  "--model",
  "--effort",
  "--modo",
]);
export const pos = args.filter((a, i) => !a.startsWith("--") && !WITH_VALUE.has(args[i - 1]));
export const JSON_OUT = flag("--json");
/** The session that asks (marked "(esta sesión)" and excluded from clashes): --excluir, or the caller's own id. */
export const me = val("--excluir") ?? process.env.CLAUDE_CODE_SESSION_ID ?? process.env.CLAUDE_SESSION_ID ?? null;

/**
 * Prints the result (JSON with --json, the text otherwise) and ends the process.
 * @param {unknown} obj
 * @param {string} text
 * @param {number} [code]
 * @returns {never}
 */
export function out(obj, text, code = 0) {
  process.stdout.write(JSON_OUT ? `${JSON.stringify(obj, null, 2)}\n` : text.endsWith("\n") ? text : `${text}\n`);
  process.exit(code);
}

/**
 * Ends the process with an error: `{ ok: false, reason }` with --json, the text otherwise.
 * @param {number} code
 * @param {string} reason
 * @param {string} [text]
 * @returns {never}
 */
export function fail(code, reason, text) {
  return out({ ok: false, reason }, text ?? `error: ${reason}`, code);
}
