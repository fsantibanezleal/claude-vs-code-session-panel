/**
 * Rutas del esqueleto: HTML del panel (con token y configuracion publica), archivos estaticos, /ver y /health.
 *   GET /                 panel HTML (se relee en cada pedido: editarlo no exige reiniciar)
 *   GET /static/<archivo> front (solo nombres simples dentro de static/)
 *   GET /ver/<ruta>       archivo generado por una sesion (solo los autorizados por resolveServable)
 *   GET /api/config       configuracion publica (perfil, rutas de flujos, interruptores)
 *   GET /health           ok
 *   GET /api/diagnostico  version, rutas efectivas e integraciones activas
 *   GET  /api/vscode            estado de VS Code (procesos, ventanas, diagnostico) + sesiones que se cortarian
 *   POST /api/vscode/mostrar    hace visibles, restaura y trae al frente sus ventanas (automation/vscode-rescue.mjs)
 *   POST /api/vscode/reiniciar  { confirmar: true, force? }  cierra todos los Code.exe y lo abre de nuevo
 *       (mostrar y reiniciar pasan por la cola unica de UI y se niegan con el teclado apagado)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { restartVscode, showVscode, vscodeState } from "../../automation/vscode-rescue.mjs";
import { describeConfig, publicConfig, VERSION } from "../../config.mjs";
import { collectSessions, resolveServable } from "../../sessions/index.mjs";
import { hasConfiguredRoots, roots } from "../../sessions/workspace.mjs";

/** @typedef {import("../http.mjs").Router} Router */
/** @typedef {import("../http.mjs").Ctx} Ctx */

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(here, "..", "..", "web");
const HTML = path.join(WEB, "index.html");
/** @type {Record<string, string>} */
const MIME = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
/** @type {Record<string, string>} */
const VIEW_MIME = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  md: "text/plain; charset=utf-8",
  markdown: "text/plain; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  pdf: "application/pdf",
  json: "application/json; charset=utf-8",
  csv: "text/plain; charset=utf-8",
  yml: "text/plain; charset=utf-8",
  yaml: "text/plain; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
};
/** @param {unknown} s */
const attr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * @param {Router} router
 * @param {{ token: { value: string } }} deps
 */
export function register(router, { token }) {
  const page = (/** @type {Ctx} */ c) => {
    const cfg = publicConfig();
    let html = fs
      .readFileSync(HTML, "utf8")
      .replace("{{MONITOR_TOKEN}}", token.value)
      .replace("{{PANEL_CONFIG}}", attr(JSON.stringify(cfg)));
    // Un perfil distinto del normal (p. ej. un sandbox) se marca en el titulo para no confundirlo.
    if (cfg.perfil !== "default")
      html = html.replace(
        "<title>Sesiones de Claude</title>",
        `<title>${attr(cfg.perfil.toUpperCase())} · Sesiones de Claude</title>`,
      );
    // Images only from the panel itself (and data:/blob: for generated previews): no remote image can be loaded, so
    // transcript text cannot turn into a request to another host. Scripts and styles are not restricted here.
    c.send(200, "text/html; charset=utf-8", html, { "content-security-policy": "img-src 'self' data: blob:" });
  };
  router.get("/", page);
  router.get("/index.html", page);
  router.get("/health", (c) => c.send(200, "text/plain", "ok"));
  router.get("/api/config", (c) => c.json(200, publicConfig()));
  // Rutas efectivas e integraciones activas: para diagnosticar una instalacion (sin secretos).
  router.get("/api/diagnostico", (c) =>
    c.json(200, {
      version: VERSION,
      node: process.version,
      ...describeConfig(),
      workspace_roots_effective: roots(),
      workspace_roots_mode: hasConfiguredRoots() ? "configuradas" : "automaticas",
    }),
  );

  // VS Code oculto o «fantasma» (docs/known-issues.md). Reiniciar corta los turnos en curso de las sesiones
  // abiertas en VS Code: el panel muestra cuales y exige confirmar.
  const vsSessions = () => {
    const alive = collectSessions({ hours: 12 }).sessions.filter(
      (s) => s.pid && s.entrypoint === "claude-vscode" && s.state !== "cerrada",
    );
    return {
      vivas: alive.length,
      trabajando: alive.filter((s) => s.state === "trabajando").map((s) => ({ id: s.session_id, title: s.title })),
    };
  };
  router.get("/api/vscode", async (c) => c.json(200, { ...(await vscodeState()), sesiones: vsSessions() }));
  router.post("/api/vscode/mostrar", async (c) => c.json(200, await showVscode()));
  router.post("/api/vscode/reiniciar", async (c) => {
    if (c.body.confirmar !== true) {
      c.json(400, { ok: false, reason: "confirmar" });
      return;
    }
    c.json(200, await restartVscode({ force: c.body.force === true }));
  });

  // Only simple names inside web/js and web/css: no traversal is expressible.
  router.get(/^\/static\/(js|css)\/([a-z0-9_-]+\.(?:js|css|svg))$/i, (c) => {
    const file = path.join(WEB, c.params[0].toLowerCase(), c.params[1]);
    if (!fs.existsSync(file)) {
      c.send(404, "text/plain", "no encontrado");
      return;
    }
    c.send(200, MIME[path.extname(file)] ?? "application/octet-stream", fs.readFileSync(file));
  });

  // /ver/C:/ruta/al/archivo.html. Las rutas relativas de un HTML (css, imagenes) caen en la misma ruta.
  router.get(/^\/ver\/(.+)$/, (c) => {
    const requested = decodeURIComponent(c.url.pathname.slice(5));
    const real = resolveServable(requested, collectSessions({ hours: 168, includeArchived: true }).sessions);
    if (!real) {
      c.send(
        404,
        "text/plain; charset=utf-8",
        "No disponible: el archivo no fue generado por una sesión, no existe o no se permite.",
      );
      return;
    }
    const ext = path.extname(real).slice(1).toLowerCase();
    c.res.writeHead(200, {
      "content-type": VIEW_MIME[ext] ?? "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      // El contenido corre en un origen opaco: no puede llamar a la API del panel.
      "content-security-policy": "sandbox allow-scripts allow-popups allow-forms allow-modals",
    });
    fs.createReadStream(real).pipe(c.res);
  });
}
