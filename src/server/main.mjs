#!/usr/bin/env node
/**
 * Claude session panel: the local web server. Listens on 127.0.0.1; on the network only when phone access is switched
 * on (server/lan.mjs: home Wi-Fi, off by default, paired devices only).
 *
 *   node src/server/main.mjs [--port 7820]
 *   PANEL_CONFIG=<another config.json> node src/server/main.mjs     another profile (for example a sandbox on its own port)
 *
 * Normally started by ClaudeSessionPanel.cmd / scripts/panel.ps1 (its own process, independent of any terminal or
 * Claude session) or by scripts/run_local.ps1 (foreground).
 *
 * Layout (each part can be changed without reading the others):
 *   config.mjs                 profile, ports, paths and switches (single source)
 *   server/http.mjs            responses, size-limited body, write token, router
 *   server/routes/page.mjs     HTML, web assets, /ver, /health, /api/config, /api/diagnostico
 *   server/routes/sessions.mjs sessions, activity, search, git, permissions, VS Code actions, auto-accept
 *   server/routes/projects.mjs projects (card + threads), scribe, history, opening chats
 *   server/routes/jefe.mjs, jarvis.mjs   "Jefe" (one message -> project and thread -> panel session) and Jarvis (off by default)
 *   server/lan.mjs, routes/lan.mjs, qr.mjs   the panel from a phone on the home Wi-Fi (pair with a QR code)
 *   sessions/                  live registry, transcripts, state, detail, pending request, assets, panel.db, incognito chats
 *   activity/                  day activity, search, daily summary, clashes
 *   projects/                  model (read), changes (write), history (git), scribe, suggestions, finish, thread states, inheritance
 *   automation/                VS Code actions and auto-accept through one UI Automation worker (powershell/)
 *   panel-cli/                 panel-owned sessions: claude -p driven without VS Code (config.cliSessions)
 *   integrations/              git, gh and az without a shell, Azure DevOps work items
 *   ../web/                    the front end (no build step)
 *
 * Security: every write (POST) needs X-Monitor-Token, a random per-start token that only travels inside the panel's
 * HTML (another page cannot read it), and the Host header must be 127.0.0.1/localhost (DNS rebinding). The network
 * server of lan.mjs shares the router below but answers nothing without a paired device.
 */
import http from "node:http";
import { startAutoAccept, stopAutoAccept } from "../automation/auto-accept.mjs";
import { setMode } from "../automation/permissions.mjs";
import { stopWorker } from "../automation/ui-worker.mjs";
import {
  ADO_ORG,
  CLI_SESSIONS,
  CONFIG_FILE,
  PORT,
  PROFILE,
  PROJECTS_DIR,
  panelElevated,
  SCRIBE,
  VERSION,
  WORKSPACE_ROOTS,
} from "../config.mjs";
import { errorMessage } from "../errors.mjs";
import { isPanelSession } from "../panel-cli/engine.mjs";
import { cliVersion, closeAllPanelProcesses, killPanelProcessesOnExit } from "../panel-cli/manager.mjs";
import { startHistory } from "../projects/history.mjs";
import { startInheritance } from "../projects/inheritance.mjs";
import { startScribe } from "../projects/scribe.mjs";
import { startIncognito } from "../sessions/incognito.mjs";
import { openSessionsDb } from "../sessions/index.mjs";
import { createRouter, createToken, send } from "./http.mjs";
import { closeLan, configureLan } from "./lan.mjs";
import * as jarvisRoutes from "./routes/jarvis.mjs";
import * as jefeRoutes from "./routes/jefe.mjs";
import * as lanRoutes from "./routes/lan.mjs";
import * as pageRoutes from "./routes/page.mjs";
import * as projectRoutes from "./routes/projects.mjs";
import * as sessionRoutes from "./routes/sessions.mjs";

// Create the tables once at start: later reads are read-only.
openSessionsDb().close();
// A restart turns the remote approval mode off: nothing is approved through it without the panel open.
setMode(false);

const token = createToken();
const router = createRouter({ token });
pageRoutes.register(router, { token });
sessionRoutes.register(router);
projectRoutes.register(router);
lanRoutes.register(router);
jefeRoutes.register(router);
jarvisRoutes.register(router);

/**
 * The router shared by the local server and the network server (which already checked Host and the paired device).
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {URL} url
 */
async function serve(req, res, url) {
  try {
    if (!(await router.handle(req, res, url))) send(res, 404, "text/plain", "no encontrado");
  } catch (e) {
    // The detail goes to the log, not to the client: error text can carry internal paths.
    console.error(`[${new Date().toISOString()}] ${req.method} ${url.pathname}: ${errorMessage(e)}`);
    if (!res.headersSent) send(res, 500, "text/plain; charset=utf-8", "error interno del panel");
  }
}

const server = http.createServer(async (req, res) => {
  const host = String(req.headers.host ?? "").toLowerCase();
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) {
    send(res, 421, "text/plain", "host no permitido");
    return;
  }
  await serve(req, res, new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`));
});

server.on("error", (/** @type {NodeJS.ErrnoException} */ e) => {
  if (e.code === "EADDRINUSE")
    console.error(`El puerto ${PORT} ya está en uso (¿el panel ya corre?). Usa --port N o "port" en ${CONFIG_FILE}.`);
  else console.error(`No se pudo levantar el servidor: ${e.message}`);
  process.exit(1);
});

function shutdown() {
  stopAutoAccept();
  stopWorker();
  closeLan(); // the phone access goes down with the panel
  closeAllPanelProcesses(); // no claude -p of a panel-owned session outlives the server
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(sig, shutdown);
killPanelProcessesOnExit(); // and none survives any other way out either (an uncaught error, process.exit)
process.on("unhandledRejection", (e) =>
  console.error(`[${new Date().toISOString()}] promesa rechazada sin manejar:`, e),
);
// An error nobody caught leaves the process in an unknown state: log it and shut down cleanly (panel-owned processes
// and the UI worker are stopped), so the launcher can start a clean panel, instead of dying with children left behind.
process.on("uncaughtException", (e) => {
  console.error(`[${new Date().toISOString()}] error sin manejar, el panel se cierra:`, e);
  process.exitCode = 1;
  shutdown();
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    `[${new Date().toISOString()}] Claude session panel v${VERSION} (${PROFILE}) en http://127.0.0.1:${PORT}/`,
  );
  console.log(
    `  config: ${CONFIG_FILE} · proyectos: ${PROJECTS_DIR} · escribano: ${SCRIBE.on ? SCRIBE.model : "apagado"}`,
  );
  console.log(
    `  raices de trabajo: ${WORKSPACE_ROOTS.length ? WORKSPACE_ROOTS.join(", ") : "(automaticas)"} · Azure DevOps: ${ADO_ORG ?? "apagado"}`,
  );
  if (panelElevated())
    console.warn(
      "  ATENCION: el panel corre como administrador. Las sesiones claude que abre salen elevadas; «Reiniciar VS Code» lo abre sin elevar. Arráncalo con la tarea programada o desde una consola normal.",
    );
  configureLan(serve).catch((e) => console.error(`  acceso desde el celular: ${errorMessage(e)}`)); // home Wi-Fi, if switched on in Ajustes > Celular
  startHistory(); // projects folder in git: one commit per change + a sweep of external edits every minute
  startScribe(); // keeps hilos/*.md up to date from the transcripts
  startInheritance(projectRoutes.assignChild); // "Seguir desde la ficha": the new session inherits the attributes of the previous one
  startAutoAccept(); // approves the permission prompts of the chats it is switched on for
  startIncognito({ isPanelOwned: (sid) => isPanelSession(sid) }); // deletes the incognito chats once they are closed
  // Panel-owned sessions: the claude -p protocol is not a public API, so warn when the CLI is not the tested version.
  if (CLI_SESSIONS.on)
    cliVersion().then((v) => {
      if (!v) console.warn("  sesiones del panel: no se pudo leer la version del CLI de Claude");
      else if (v !== CLI_SESSIONS.tested)
        console.warn(
          `  sesiones del panel: CLI ${v}, probado con ${CLI_SESSIONS.tested}; revisa test/panel-cli/manager.test.mjs y una sesion real`,
        );
      else console.log(`  sesiones del panel: CLI ${v} (probado)`);
    });
});
