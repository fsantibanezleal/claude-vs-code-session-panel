#!/usr/bin/env node
/**
 * claude-sessions: el panel en la terminal, pensado tambien para que otros chats de Claude lo usen.
 * Todas las ordenes aceptan --json (una sola salida JSON en stdout) y devuelven codigos de salida estables.
 *
 *   claude-sessions [sesiones]             sesiones vivas + cerradas en 12 h (tabla legible)
 *       --md | --json                      Markdown (lo usa /sesiones) o JSON crudo
 *       --hours 48 | --vivas | --activas   ventana de cerradas, solo vivas, solo las que importan ahora
 *       --excluir <id>                     marca esa sesion como "(esta sesion)" (por defecto, la que llama)
 *       --hoy                              resumen del dia por proyecto (PRs, AB#, archivos)
 *   claude-sessions choques <ruta>         ¿otra sesion abierta esta tocando esa ruta o repo? (antes de editar)
 *       --horas N  --excluir <id>          ruta: absoluta, "repo", "repo/carpeta" o "repo/carpeta/archivo"
 *   claude-sessions proyectos              pseudoproyectos: ficha, tamaño, reservas, hilos
 *   claude-sessions ficha <proyecto>       texto de la ficha (con --json: secciones utiles y reservas)
 *   claude-sessions vscode [estado|mostrar|reiniciar]
 *       reiniciar exige --si (corta los turnos en curso); --force reinicia aunque haya una ventana sana
 *   claude-sessions terminar <id>          «Terminar» del panel: cierra la pestaña y guarda en segundo plano
 *       --sin-cerrar                       guarda sin cerrar la pestaña (necesita el panel corriendo)
 *   claude-sessions pendientes | responder | enviar | archivar | hilo | nueva | derivar
 *                                          act on the running panel (actions.mjs; Jarvis uses them)
 *   claude-sessions ayuda
 *
 * Codigos de salida: 0 ok o nada que atender · 1 error · 2 uso incorrecto · 3 hay algo que atender
 * (choques: otra sesion toca la ruta; vscode estado: oculto o fantasma).
 *
 * The code: args.mjs (command line, out, fail), summary.mjs (the session summary), commands.mjs (the other commands).
 */
import { action } from "./actions.mjs";
import { ACTION_COMMANDS, sub } from "./args.mjs";
import { card, clashes, finish, projects, vscode } from "./commands.mjs";
import { summary } from "./summary.mjs";

function usage() {
  process.stdout.write(`claude-sessions: el panel de sesiones en la terminal (todas las ordenes aceptan --json)

  sesiones [--md|--json] [--hours N] [--vivas|--activas] [--hoy]   sesiones de Claude Code
  choques <ruta> [--horas N] [--excluir <id>]                      ¿otra sesion abierta toca esa ruta o repo?
  proyectos                                                         pseudoproyectos (fichas, reservas, hilos)
  ficha <proyecto>                                                  texto de la ficha
  vscode [estado|mostrar|reiniciar --si [--force]]                  VS Code oculto o «fantasma»
  terminar <id> [--sin-cerrar]                                      «Terminar» del panel (necesita el panel corriendo)

Acciones sobre el panel en marcha:
  pendientes                                                        permisos y preguntas que esperan decisión
  responder <id> --aprobar | --rechazar | --opcion "<etiqueta>" --expect <pedido>   responde un permiso o una pregunta
  enviar <id> <texto…>                                              escribe en un chat abierto (panel o VS Code)
  archivar <id> [--no]                                              archiva o desarchiva un chat
  hilo <proyecto> <hilo> --resuelto | --reabrir                     marca un hilo
  nueva <texto…> --cwd <dir> [--model m] [--effort e] [--modo m]    sesión del panel (CLI)
  derivar <texto…> [--lanzar [--opcion N | --todas]]                el Jefe: a qué proyecto/hilo/chat va; --lanzar lo lanza

Salida: 0 ok · 1 error · 2 uso incorrecto · 3 hay algo que atender (choque, VS Code oculto)
`);
  process.exit(0);
}

switch (sub) {
  case "ayuda":
  case "help":
    usage();
    break;
  case "choques":
    await clashes();
    break;
  case "proyectos":
    projects();
    break;
  case "ficha":
    card();
    break;
  case "vscode":
    await vscode();
    break;
  case "terminar":
    await finish();
    break;
  default:
    if (ACTION_COMMANDS.includes(sub)) await action(sub);
    else await summary();
}
