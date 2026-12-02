/**
 * Rutas del esqueleto: HTML del panel (con token y configuracion publica), archivos estaticos, /ver y /health.
 *   GET /                 panel HTML (se relee en cada pedido: editarlo no exige reiniciar)
 *   GET /m                version para el celular (mobile.html + js/mobile.js): sesiones, responder y aprobar
 *   GET /static/js|css|img/<archivo> front (solo nombres simples dentro de web/js, web/css y web/img)
 *   GET /ver/<ruta>       archivo generado por una sesion (solo los autorizados por resolveServable)
 *   GET /api/config       configuracion publica (perfil, rutas de flujos, interruptores)
 *   GET /health           ok
 *   GET /api/diagnostico  version, rutas efectivas e integraciones activas
 *   GET  /api/vscode            estado de VS Code (procesos, ventanas, diagnostico) + sesiones que se cortarian
 *   POST /api/vscode/mostrar    hace visibles, restaura y trae al frente sus ventanas (automation/vscode-rescue.mjs)
 *   POST /api/vscode/reiniciar  { confirmar: true, force? }  cierra todos los Code.exe y lo abre de nuevo
 *       (mostrar y reiniciar pasan por la cola unica de UI y se niegan con el teclado apagado)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { restartVscode, showVscode, vscodeState } from "../../automation/vscode-rescue.mjs";
import { describeConfig, publicConfig, VERSION } from "../../config.mjs";
import { collectSessions, resolveServable } from "../../sessions/index.mjs";
import { hasConfiguredRoots, roots } from "../../sessions/workspace.mjs";
import { isNetworkRequest } from "../lan.mjs";

/** @typedef {import("../http.mjs").Router} Router */
/** @typedef {import("../http.mjs").Ctx} Ctx */

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(here, "..", "..", "web");
const HTML = path.join(WEB, "index.html");
const MOBILE_HTML = path.join(WEB, "mobile.html");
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
 * Content security policy of the panel page. Scripts only from the panel itself plus the inline scripts of
 * index.html, allowed by their hash (computed from the page as served, so editing the page keeps it valid): an HTML
 * injection through transcript text cannot run script that reads the write token. Images only from the panel (no
 * remote image can carry data out), connections only to the panel, frames only of /ver (sandboxed previews), and the
 * page itself cannot be framed by another site (clickjacking). Styles stay inline-capable: the page sets style
 * attributes (project colors) that a hash cannot cover.
 * @param {string} html
 */
function pageCsp(html) {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) =>
      `'sha256-${crypto
        .createHash("sha256")
        .update(m[1] ?? "")
        .digest("base64")}'`,
  );
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(" ")}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Headers every panel page carries besides its CSP. */
const PAGE_HEADERS = {
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/**
 * @param {Router} router
 * @param {{ token: { value: string } }} deps
 */
export function register(router, { token }) {
  const page = (/** @type {Ctx} */ c) => {
    // Phone through the Wi-Fi (lan.mjs marks the requests of the network server): it goes to the phone version unless
    // it asks for the full one (?completo=1 leaves a session cookie; ?completo=0 deletes it). From the PC never.
    if (isNetworkRequest(c.req)) {
      const q = c.query.get("completo");
      const cookie = String(c.req.headers.cookie ?? "");
      if (q === "1") c.res.setHeader("set-cookie", "panel_vista=completa; Path=/; SameSite=Strict");
      else if (
        q === "0" ||
        (!/(?:^|;\s*)panel_vista=completa/.test(cookie) &&
          /Mobi|Android|iPhone|iPad/i.test(String(c.req.headers["user-agent"] ?? "")))
      ) {
        // ?chat=<id> (the links Jarvis leaves): on the phone, that conversation.
        const chat = /^[0-9a-f-]{36}$/i.test(c.query.get("chat") ?? "") ? `#s=${c.query.get("chat")}` : "";
        c.send(302, "text/plain", "", {
          location: `/m${chat}`,
          ...(q === "0" ? { "set-cookie": "panel_vista=; Path=/; Max-Age=0" } : {}),
        });
        return;
      }
    }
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
    c.send(200, "text/html; charset=utf-8", html, { "content-security-policy": pageCsp(html), ...PAGE_HEADERS });
  };
  router.get("/", page);
  // The phone page: same token and public configuration as the panel's, its own script and styles.
  router.get("/m", (c) => {
    const html = fs
      .readFileSync(MOBILE_HTML, "utf8")
      .replace("{{MONITOR_TOKEN}}", token.value)
      .replace("{{PANEL_CONFIG}}", attr(JSON.stringify(publicConfig())));
    c.send(200, "text/html; charset=utf-8", html, { "content-security-policy": pageCsp(html), ...PAGE_HEADERS });
  });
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

  // Only simple names inside web/js, web/css and web/img: no traversal is expressible.
  router.get(/^\/static\/(js|css|img)\/([a-z0-9_-]+\.(?:js|css|svg))$/i, (c) => {
    const file = path.join(WEB, c.params[0].toLowerCase(), c.params[1]);
    if (!fs.existsSync(file)) {
      c.send(404, "text/plain", "no encontrado");
      return;
    }
    c.send(200, MIME[path.extname(file)] ?? "application/octet-stream", fs.readFileSync(file));
  });

  // /ver/C:/ruta/al/archivo.html. Las rutas relativas de un HTML (css, imagenes) caen en la misma ruta.
  router.get(/^\/ver\/(.+)$/, (c) => {
    const notAvailable = () =>
      c.send(
        404,
        "text/plain; charset=utf-8",
        "No disponible: el archivo no fue generado por una sesión, no existe o no se permite.",
      );
    /** @type {string} */
    let requested;
    try {
      requested = decodeURIComponent(c.url.pathname.slice(5));
    } catch {
      notAvailable(); // a malformed percent sequence is a bad path, not a server error
      return;
    }
    const real = resolveServable(requested, collectSessions({ hours: 168, includeArchived: true }).sessions);
    if (!real) {
      notAvailable();
      return;
    }
    const ext = path.extname(real).slice(1).toLowerCase();
    // The file can vanish or be locked between the check and the read (a session deleting its output, an antivirus
    // scan): an unhandled stream error would crash the whole server. Headers go out only once the file is open.
    const stream = fs.createReadStream(real);
    stream.on("error", () => {
      if (!c.res.headersSent) notAvailable();
      else c.res.destroy();
    });
    stream.on("open", () => {
      c.res.writeHead(200, {
        "content-type": VIEW_MIME[ext] ?? "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        // The content runs in an opaque origin (it cannot call the panel's API) and only the panel may frame it.
        "content-security-policy":
          "sandbox allow-scripts allow-popups allow-forms allow-modals; frame-ancestors 'self'",
        "x-frame-options": "SAMEORIGIN",
      });
      stream.pipe(c.res);
    });
  });
}
