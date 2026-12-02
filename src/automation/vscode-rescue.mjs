/**
 * VS Code "fantasma" u oculto: diagnostico, traer las ventanas a la vista y reiniciar (powershell/vscode-rescue.ps1).
 * Lo usan el boton «VS Code» del panel (server/routes/page.mjs) y la CLI (`claude-sessions vscode`).
 *
 * Diagnosticos (diagnose):
 *   sin_vscode      no hay ningun Code.exe
 *   ok              hay al menos una ventana visible, en pantalla y sin minimizar
 *   minimizada      todas las ventanas estan minimizadas          → «Mostrar» la resuelve
 *   oculta          hay ventanas, pero ocultas o fuera de pantalla → «Mostrar» suele resolverla
 *   otro_escritorio la ventana esta en otro escritorio virtual (Win+Tab); «Mostrar» no la mueve
 *   fantasma        hay procesos y ninguna ventana                 → solo «Reiniciar»
 * Ver docs/known-issues.md.
 *
 * «Mostrar» y «Reiniciar» pelean por el foco como cualquier accion de UI: pasan por la cola unica del worker
 * (ui-worker.mjs runExclusive) y se niegan con el teclado apagado (config.keyboard = false). El estado es solo lectura.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { KEYBOARD_ON, VSCODE } from "../config.mjs";
import { errorMessage } from "../errors.mjs";
import { runExclusive } from "./ui-worker.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "powershell", "vscode-rescue.ps1");
const execFileP = promisify(execFile);
export const VSCODE_ON = process.platform === "win32";

/**
 * One VS Code window as the script reports it.
 * @typedef {{ titulo: string, pid: number, visible: boolean, minimizada: boolean, fuera_pantalla: boolean, cloaked: boolean }} RawWindow
 */
/**
 * What the script prints: the state, plus the fields of each action (hechos, cerrados, quedan, abierto, reason...).
 * A restart also says whether the script ran elevated (`elevado`) and whether it opened VS Code through explorer.exe
 * to leave it without elevation (`abierto_sin_elevar`; upstream 302baab).
 * @typedef {{ ok?: boolean, reason?: string, detail?: string, procesos?: number, ventanas?: RawWindow | RawWindow[] | null,
 *   hechos?: string[], cerrados?: number, quedan?: number, abierto?: boolean, elevado?: boolean,
 *   abierto_sin_elevar?: boolean }} RawState
 */
/** @typedef {"sin_vscode" | "ok" | "minimizada" | "oculta" | "otro_escritorio" | "fantasma"} Diagnosis */
/** @typedef {{ titulo: string, pid: number, visible: boolean, minimizada: boolean, fuera_pantalla: boolean, cloaked: boolean, sana: boolean }} VsWindow One window with its verdict (`sana` = visible, on screen, not minimized). */
/** @typedef {{ diagnostico: Diagnosis, texto: string, procesos: number, ventanas: VsWindow[], sugerencia: "mostrar" | "reiniciar" | null }} Diagnostic */
/** @typedef {Omit<RawState, "ventanas" | "procesos"> & Partial<Diagnostic>} VsReply A script answer, with the diagnosis added when it carries a state. */
/** @typedef {(action: "Status" | "Show" | "Restart", opts?: { force?: boolean, timeout?: number }) => Promise<RawState>} Runner Runs the script; tests replace it. */

/** @type {Record<Diagnosis, string>} */
const LABEL = {
  sin_vscode: "VS Code no está abierto",
  ok: "VS Code está visible",
  minimizada: "VS Code está minimizado",
  oculta: "VS Code tiene ventanas, pero están ocultas o fuera de la pantalla",
  otro_escritorio: "La ventana de VS Code está en otro escritorio virtual (Win+Tab)",
  fantasma: "VS Code «fantasma»: hay procesos vivos y ninguna ventana",
};

/**
 * @template T
 * @param {T | T[] | null | undefined} v
 * @returns {T[]}
 */
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);

/**
 * Diagnostico a partir del estado crudo del script (funcion pura: tiene pruebas).
 * @param {RawState} raw
 * @returns {Diagnostic}
 */
export function diagnose(raw) {
  const ventanas = arr(raw?.ventanas);
  const procesos = Number(raw?.procesos ?? 0);
  const sana = (/** @type {RawWindow} */ w) => w.visible && !w.minimizada && !w.cloaked && !w.fuera_pantalla;
  /** @type {Diagnosis} */
  let diag;
  if (!procesos) diag = "sin_vscode";
  else if (!ventanas.length) diag = "fantasma";
  else if (ventanas.some(sana)) diag = "ok";
  else if (ventanas.every((w) => w.cloaked)) diag = "otro_escritorio";
  else if (ventanas.every((w) => w.minimizada || w.cloaked)) diag = "minimizada";
  else diag = "oculta";
  return {
    diagnostico: diag,
    texto: LABEL[diag],
    procesos,
    ventanas: ventanas.map((w) => ({
      titulo: w.titulo,
      pid: w.pid,
      visible: !!w.visible,
      minimizada: !!w.minimizada,
      fuera_pantalla: !!w.fuera_pantalla,
      cloaked: !!w.cloaked,
      sana: !!sana(w),
    })),
    // Que conviene hacer: mostrar primero (no corta nada); reiniciar solo si no hay ventana que rescatar.
    sugerencia: diag === "ok" || diag === "sin_vscode" ? null : diag === "fantasma" ? "reiniciar" : "mostrar",
  };
}

/** @type {Runner} */
async function runScript(action, { force = false, timeout = 15000 } = {}) {
  if (!VSCODE_ON) return { ok: false, reason: "solo_windows" };
  const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Action", action];
  if (VSCODE.exe && path.isAbsolute(VSCODE.exe)) args.push("-Exe", VSCODE.exe);
  if (force) args.push("-Force");
  try {
    const { stdout } = await execFileP("powershell.exe", args, { timeout, windowsHide: true });
    return JSON.parse(stdout.trim().split(/\r?\n/).at(-1) ?? "");
  } catch (e) {
    return { ok: false, reason: "script_error", detail: errorMessage(e).slice(0, 300) };
  }
}

/**
 * @param {RawState} raw
 * @returns {VsReply}
 */
function withDiagnosis(raw) {
  const { ventanas, procesos, ...rest } = raw ?? {};
  return ventanas !== undefined || procesos !== undefined ? { ...rest, ...diagnose(raw) } : rest;
}

/** @returns {VsReply} */
const disabled = () => ({ ok: false, reason: "keyboard_disabled" });

/**
 * Estado actual: procesos, ventanas y diagnostico. Solo lectura: no pasa por la cola de UI.
 * @param {{ run?: Runner }} [opts]
 * @returns {Promise<VsReply>}
 */
export async function vscodeState({ run = runScript } = {}) {
  return withDiagnosis(await run("Status"));
}

/**
 * Muestra, restaura y mete en pantalla las ventanas de VS Code; trae la primera al frente. Una ventana sana no se toca.
 * @param {{ run?: Runner }} [opts]
 * @returns {Promise<VsReply>}
 */
export async function showVscode({ run = runScript } = {}) {
  if (!KEYBOARD_ON) return disabled();
  return runExclusive(async () => withDiagnosis(await run("Show")));
}

/**
 * Cierra todos los Code.exe y abre VS Code de nuevo. Se niega (reason «sana») si hay una ventana sana, salvo force.
 * Corta los turnos en curso de las sesiones de Claude Code abiertas en VS Code: quien llama debe confirmarlo.
 * @param {{ force?: boolean, run?: Runner }} [opts]
 * @returns {Promise<VsReply>}
 */
export async function restartVscode({ force = false, run = runScript } = {}) {
  if (!KEYBOARD_ON) return disabled();
  return runExclusive(async () => withDiagnosis(await run("Restart", { force, timeout: 45000 })));
}
