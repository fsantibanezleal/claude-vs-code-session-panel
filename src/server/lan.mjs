/**
 * Panel on the home Wi-Fi: a second server on the PC's private address (same port) to open it from a phone.
 *
 * Off by default. It is switched on and off from Ajustes > Celular (kept in <data>/lan.json) and needs no restart.
 * Security (the panel sends prompts and approves permissions: whoever gets in can run code on the PC):
 *   - Only private addresses (192.168/16, 10/8, 172.16/12), and a Host equal to that address and port (DNS rebinding).
 *     The server never binds anything else: a public or loopback address named in lan.json or by a caller is ignored.
 *   - EVERY request from the network, reads included, needs a paired device (HttpOnly SameSite=Strict cookie, 90 days).
 *     Without one only the "not paired" page and the exchange of a pairing code answer.
 *   - Pairing: the PC (only from 127.0.0.1) creates a one-use code that expires in 5 minutes and shows it as a QR. The
 *     phone opens http://<ip>:<port>/emparejar?c=<code> and receives its cookie. Only the hash of the secret is stored.
 *     The exchange is rate limited per remote address and refuses a used, expired or unknown code with the same answer.
 *   - POSTs still need X-Monitor-Token (it travels inside the HTML, which only a paired device sees).
 *   - /api/lan/* (pair, revoke, switch on) is never served from the network: only from the PC.
 *   - Every answer of this server carries the frame and content type headers; the pages the router serves keep their
 *     own CSP (the same router answers on both servers).
 * It is plain HTTP, so the cookie cannot be Secure: meant for a trusted network (home), not office or public Wi-Fi.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DATA_DIR, PORT } from "../config.mjs";
import { errorMessage } from "../errors.mjs";
import { qrSvg } from "./qr.mjs";

/** @typedef {import("node:http").IncomingMessage} Req */
/** @typedef {import("node:http").ServerResponse} Res */
/** @typedef {(req: Req, res: Res, url: URL) => Promise<void>} PanelHandler The panel's router, shared with the PC server. */
/** @typedef {{ family: string | number, address: string, internal: boolean }} Iface */
/** @typedef {Record<string, Iface[] | undefined>} Ifaces what os.networkInterfaces() returns, as far as it is read here */
/** @typedef {{ nombre: string, address: string, virtual: boolean }} NetAddress a private address of the PC */
/**
 * A paired device as lan.json keeps it (`hash` is the SHA-256 of the secret; the secret itself is only in the phone).
 * @typedef {{ id: string, hash: string, nombre: string, creado: string, visto: string | null, vence: string, ip: string | null }} Device
 */
/** @typedef {{ enabled: boolean, address: string | null, dispositivos: Device[] }} LanFile lan.json */
/** @typedef {Omit<Device, "hash"> & { vencido: boolean }} PublicDevice a device as the API lists it (no hash) */
/**
 * GET /api/lan: the state of the phone access.
 * @typedef {object} LanStatus
 * @property {true} ok
 * @property {boolean} enabled
 * @property {number} puerto
 * @property {string[]} escuchando addresses the second server listens on (empty when off or when it could not)
 * @property {string | null} direccion the address that would be used
 * @property {NetAddress[]} direcciones every private address of the PC, Wi-Fi first
 * @property {string | null} error why it is not listening, in words
 * @property {PublicDevice[]} dispositivos
 */
/** @typedef {{ ok: true, url: string, qr: string, vence: string } | { ok: false, reason: "apagado" | "sin_direccion" }} PairingReply */

const STATE_FILE = path.join(DATA_DIR, "lan.json");
const COOKIE = "panel_disp";
const DAYS = 90;
const CODE_MIN = 5;
const MAX_DEVICES = 10;
/** Pairing exchanges per remote address in a window, and the window. */
const PAIR_MAX = 5;
const PAIR_WINDOW_MS = 60_000;

/** @param {unknown} s */
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const nowIso = () => new Date().toISOString();

/** @returns {LanFile} */
function load() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (s && typeof s === "object" && Array.isArray(s.dispositivos)) {
      const devices = s.dispositivos.filter(
        (/** @type {Device | null} */ d) =>
          d &&
          typeof d.id === "string" &&
          typeof d.hash === "string" &&
          typeof d.vence === "string" &&
          typeof d.nombre === "string",
      );
      return {
        enabled: s.enabled === true,
        address: typeof s.address === "string" ? s.address : null,
        dispositivos: devices,
      };
    }
  } catch {
    /* missing or corrupt: LAN off and no devices */
  }
  return { enabled: false, address: null, dispositivos: [] };
}
function save() {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), "utf8");
  fs.renameSync(tmp, STATE_FILE);
}

let state = load();
/** Why the second server is not listening, for the settings page (not persisted). @type {string | null} */
let lastError = null;
/** code -> expiry (ms). @type {Map<string, number>} */
const codes = new Map();
/** Pairing exchanges per remote address (timestamps in ms). @type {Map<string, number[]>} */
const attempts = new Map();
/** @type {{ address: string, server: http.Server | null }[]} */
let servers = [];
/** The panel's router, set by configureLan. @type {PanelHandler | null} */
let handler = null;
/** Requests that arrived through the second server (a request cannot mark itself: only this module holds the set). @type {WeakSet<Req>} */
const networkRequests = new WeakSet();
/** Only for the tests: a stand-in for os.networkInterfaces. @type {(() => Ifaces) | null} */
let ifaceOverride = null;
const interfaces = () => (ifaceOverride ? ifaceOverride() : /** @type {Ifaces} */ (os.networkInterfaces()));

/**
 * True for a request that came through the second server (the page and the /api/lan routes ask).
 * @param {Req} req
 */
export const isNetworkRequest = (req) => networkRequests.has(req);

/**
 * Private IPv4 address (192.168/16, 10/8, 172.16/12).
 * @param {unknown} ip
 */
export function isPrivate(ip) {
  const m = String(ip ?? "").match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((o) => o > 255)) return false;
  const [a, b] = octets;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * The PC's private addresses, the Wi-Fi one first (Hyper-V, WSL or VPN ones go last).
 * @param {Ifaces} [ifaces]
 * @returns {NetAddress[]}
 */
export function addresses(ifaces = interfaces()) {
  /** @type {(NetAddress & { prio: number })[]} */
  const out = [];
  for (const [name, list] of Object.entries(ifaces ?? {}))
    for (const i of list ?? []) {
      if (i.family !== "IPv4" && i.family !== 4) continue;
      if (i.internal || !isPrivate(i.address)) continue;
      const virtual = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Docker|Loopback|Tailscale|ZeroTier|VPN|TAP/i.test(name);
      const wifi = /Wi-?Fi|Wireless|WLAN|Inal/i.test(name);
      out.push({
        nombre: name,
        address: i.address,
        virtual,
        prio: (virtual ? 2 : 0) + (wifi ? 0 : 1) + (i.address.startsWith("192.168.") ? 0 : 0.5),
      });
    }
  return out.sort((a, b) => a.prio - b.prio).map(({ prio: _prio, ...x }) => x);
}

/**
 * The address the server would bind: the configured one if it is a private address of this machine, else the first
 * non-virtual private one. Never a public, loopback or wildcard address, whatever lan.json says.
 * @param {Ifaces} [ifaces]
 * @returns {string | null}
 */
function chooseAddress(ifaces = interfaces()) {
  const ds = addresses(ifaces);
  return (
    (state.address && ds.find((d) => d.address === state.address)?.address) ??
    ds.find((d) => !d.virtual)?.address ??
    null
  );
}

// ---------- devices and cookie ----------
/**
 * @param {Req} req
 * @returns {{ id: string, secret: string } | null}
 */
function readCookie(req) {
  const c = String(req.headers.cookie ?? "")
    .split(/;\s*/)
    .find((x) => x.startsWith(`${COOKIE}=`));
  let v = "";
  try {
    v = c ? decodeURIComponent(c.slice(COOKIE.length + 1)) : "";
  } catch {
    return null; // a malformed percent sequence is not a cookie of ours
  }
  const m = v.match(/^([0-9a-f]{12})\.([0-9a-f]{64})$/);
  return m ? { id: m[1], secret: m[2] } : null;
}

/**
 * The paired device of a request, or null. Updates "last seen" at most once a minute.
 * @param {Req} req
 * @returns {Device | null}
 */
export function authorize(req) {
  const c = readCookie(req);
  if (!c) return null;
  const d = state.dispositivos.find((x) => x.id === c.id);
  if (!d) return null;
  const a = Buffer.from(d.hash, "hex");
  const b = Buffer.from(sha(c.secret), "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Date.parse(d.vence) < Date.now()) return null;
  if (!d.visto || Date.now() - Date.parse(d.visto) > 60_000) {
    d.visto = nowIso();
    d.ip = req.socket?.remoteAddress ?? null;
    try {
      save();
    } catch {
      /* a failed write only loses "last seen" */
    }
  }
  return d;
}

/**
 * A one-use pairing code (only from the PC). Returns the URL and its QR as SVG.
 * @returns {PairingReply}
 */
export function createPairing() {
  if (!state.enabled) return { ok: false, reason: "apagado" };
  const address = servers[0]?.address;
  if (!address) return { ok: false, reason: "sin_direccion" };
  for (const [k, v] of codes) if (v < Date.now()) codes.delete(k);
  const code = crypto.randomBytes(16).toString("hex");
  const expires = Date.now() + CODE_MIN * 60_000;
  codes.set(code, expires);
  const url = `http://${address}:${PORT}/emparejar?c=${code}`;
  return { ok: true, url, qr: qrSvg(url), vence: new Date(expires).toISOString() };
}

/**
 * Exchanges a code: creates the device and returns the Set-Cookie header. The reason is for the callers' tests: the
 * answer the network gets is the same for every refusal.
 * @param {unknown} code
 * @param {Req} req
 * @returns {{ ok: true, id: string, cookie: string } | { ok: false, reason: "codigo_invalido" | "codigo_vencido" }}
 */
export function redeem(code, req) {
  const key = String(code ?? "");
  const expires = codes.get(key);
  if (!expires) return { ok: false, reason: "codigo_invalido" };
  codes.delete(key);
  if (expires < Date.now()) return { ok: false, reason: "codigo_vencido" };
  const id = crypto.randomBytes(6).toString("hex");
  const secret = crypto.randomBytes(32).toString("hex");
  const ua = String(req.headers["user-agent"] ?? "");
  const name = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? (ua.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build|\))/)?.[1] ?? "Android")
        : "Navegador";
  const expiry = new Date(Date.now() + DAYS * 86_400_000).toISOString();
  state.dispositivos.push({
    id,
    hash: sha(secret),
    nombre: name.slice(0, 40),
    creado: nowIso(),
    visto: nowIso(),
    vence: expiry,
    ip: req.socket?.remoteAddress ?? null,
  });
  state.dispositivos = state.dispositivos.slice(-MAX_DEVICES);
  save();
  return {
    ok: true,
    id,
    cookie: `${COOKIE}=${id}.${secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAYS * 86_400}`,
  };
}

/**
 * Removes a device: its cookie stops working at once.
 * @param {string} id
 * @returns {{ ok: true } | { ok: false, reason: "no_existe" }}
 */
export function revoke(id) {
  const n = state.dispositivos.length;
  state.dispositivos = state.dispositivos.filter((d) => d.id !== id);
  if (state.dispositivos.length === n) return { ok: false, reason: "no_existe" };
  save();
  return { ok: true };
}

/** @returns {LanStatus} */
export function lanState() {
  return {
    ok: true,
    enabled: !!state.enabled,
    puerto: PORT,
    escuchando: servers.map((s) => s.address),
    direccion: chooseAddress(),
    direcciones: addresses(),
    error: lastError,
    dispositivos: state.dispositivos.map(({ hash: _hash, ...d }) => ({
      ...d,
      vencido: Date.parse(d.vence) < Date.now(),
    })),
  };
}

/**
 * Counts a pairing exchange of a remote address and says whether it may go on (PAIR_MAX per PAIR_WINDOW_MS). Refused
 * ones are not counted, so waiting out the window works.
 * @param {string} remote
 */
function pairingAllowed(remote) {
  const now = Date.now();
  const recent = (attempts.get(remote) ?? []).filter((t) => t <= now && now - t < PAIR_WINDOW_MS);
  const allowed = recent.length < PAIR_MAX;
  if (allowed) recent.push(now);
  attempts.set(remote, recent);
  if (attempts.size > 1000)
    for (const [k, v] of attempts) if (!v.some((t) => t <= now && now - t < PAIR_WINDOW_MS)) attempts.delete(k);
  return allowed;
}

// ---------- the network server ----------
/**
 * @param {string} title
 * @param {string} body
 */
const PAGE = (
  title,
  body,
) => `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><body style="font:16px system-ui;margin:0;padding:24px 16px;background:#0f1115;color:#e6e6e6"><h2 style="margin-top:0">${title}</h2>${body}</body></html>`;
const NOT_PAIRED = PAGE(
  "Panel de sesiones",
  "<p>Este dispositivo no está emparejado.</p><p>En el PC abre el panel, ve a <b>Ajustes › Celular</b>, pulsa <b>Emparejar celular</b> y escanea el código QR.</p>",
);
const PAIR_FAILED = PAGE(
  "No se pudo emparejar",
  "<p>El código no es válido, venció o ya se usó. Genera uno nuevo en el PC (Ajustes › Celular).</p>",
);

/**
 * Policy of the pages this server writes itself: nothing loads from anywhere, only inline styles, never framed.
 * The pages and files the router serves keep their own (a page sets its CSP over this one).
 */
const NETWORK_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SECURITY_HEADERS = {
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": NETWORK_CSP,
  "cache-control": "no-store",
};

/**
 * @param {Res} res
 * @param {number} code
 * @param {string} body
 * @param {Record<string, string>} [headers]
 * @param {string} [type]
 */
const answer = (res, code, body, headers = {}, type = "text/html; charset=utf-8") => {
  res.writeHead(code, { "content-type": type, ...SECURITY_HEADERS, ...headers });
  res.end(body);
};

/**
 * Serves a request that came through the network (exported for the tests).
 * @param {Req} req
 * @param {Res} res
 * @param {string} address the address this server is bound to
 */
export async function serveNetwork(req, res, address) {
  const host = String(req.headers.host ?? "").toLowerCase();
  if (host !== `${address}:${PORT}`) {
    answer(res, 421, "host no permitido", {}, "text/plain; charset=utf-8");
    return;
  }
  /** @type {URL} */
  let url;
  try {
    url = new URL(req.url ?? "/", `http://${address}:${PORT}`);
  } catch {
    answer(res, 400, "pedido inválido", {}, "text/plain; charset=utf-8");
    return;
  }
  if (url.pathname === "/emparejar" && req.method === "GET") {
    if (!pairingAllowed(req.socket?.remoteAddress ?? "?")) {
      answer(res, 429, PAIR_FAILED, { "retry-after": String(Math.ceil(PAIR_WINDOW_MS / 1000)) });
      return;
    }
    const r = redeem(url.searchParams.get("c"), req);
    if (!r.ok) {
      answer(res, 403, PAIR_FAILED); // the same for a used, an expired and an unknown code
      return;
    }
    answer(res, 302, "", { "set-cookie": r.cookie, location: "/" });
    return;
  }
  if (!authorize(req)) {
    if (url.pathname.startsWith("/api/")) {
      answer(res, 401, '{"ok":false,"reason":"no_emparejado"}', {}, "application/json; charset=utf-8");
      return;
    }
    answer(res, 401, NOT_PAIRED);
    return;
  }
  if (url.pathname.startsWith("/api/lan")) {
    answer(res, 403, '{"ok":false,"reason":"solo_desde_el_pc"}', {}, "application/json; charset=utf-8");
    return;
  }
  if (!handler) {
    answer(res, 503, "panel no disponible", {}, "text/plain; charset=utf-8");
    return;
  }
  networkRequests.add(req);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  try {
    await handler(req, res, url);
  } catch (e) {
    // The detail goes to the log, not to the phone: error text can carry internal paths.
    console.error(`[${nowIso()}] LAN ${req.method} ${url.pathname}: ${errorMessage(e)}`);
    if (!res.headersSent) answer(res, 500, "error interno del panel", {}, "text/plain; charset=utf-8");
    else res.destroy();
  }
}

function closeServers() {
  for (const s of servers) {
    try {
      s.server?.close();
      s.server?.closeAllConnections(); // off means off: keep-alive connections do not outlive the switch
    } catch {
      /* already closed */
    }
  }
  servers = [];
}

/**
 * Starts a server bound to exactly one address, on the panel's port.
 * @param {string} address
 * @returns {Promise<boolean>}
 */
function listenOn(address) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      serveNetwork(req, res, address).catch((e) => {
        console.error(`[${nowIso()}] LAN: ${errorMessage(e)}`);
        if (!res.headersSent) answer(res, 500, "error interno del panel", {}, "text/plain; charset=utf-8");
        else res.destroy();
      });
    });
    server.on("error", (/** @type {NodeJS.ErrnoException} */ e) => {
      lastError = `No se pudo escuchar en ${address}:${PORT} (${e.code ?? e.message}).`;
      servers = servers.filter((s) => s.server !== server);
      resolve(false);
    });
    server.listen(PORT, address, () => {
      servers.push({ address, server });
      console.log(`[${nowIso()}] panel también en la red: http://${address}:${PORT}/ (solo dispositivos emparejados)`);
      resolve(true);
    });
  });
}

/** @returns {Promise<boolean>} */
function openServers() {
  closeServers();
  lastError = null;
  const address = chooseAddress();
  if (!address || !isPrivate(address)) {
    lastError = "No se encontró una dirección de red privada (¿el PC está conectado al Wi-Fi?).";
    return Promise.resolve(false);
  }
  return listenOn(address);
}

/**
 * Switches network access on or off (persisted in lan.json). `address` optional: which IP to use. With no private
 * address, or when it cannot listen, it stays off and `error` says why.
 * @param {unknown} on
 * @param {{ address?: string | null }} [opts]
 * @returns {Promise<LanStatus | { ok: false, reason: "direccion" }>}
 */
export async function setLan(on, { address } = {}) {
  if (address !== undefined) {
    if (address !== null && !addresses().some((d) => d.address === address)) return { ok: false, reason: "direccion" };
    state.address = address;
  }
  state.enabled = !!on;
  if (state.enabled) {
    if (!(await openServers())) state.enabled = false;
  } else {
    closeServers();
    codes.clear();
    lastError = null;
  }
  save();
  return lanState();
}

/**
 * Called by main.mjs at start: `h(req, res, url)` is the panel's own router.
 * @param {PanelHandler} h
 */
export async function configureLan(h) {
  handler = h;
  if (state.enabled) await openServers();
}
export const closeLan = closeServers;

/** Only for the tests (test/server/lan*.test.mjs). */
export const _testing = {
  /** Pretends to listen on `address` without opening a port. @param {string} address @param {PanelHandler | null} [h] */
  listen(address, h = null) {
    state.enabled = true;
    servers = [{ address, server: null }];
    if (h) handler = h;
  },
  /** Opens the real second server on 127.0.0.1 (the tests never bind a real interface). */
  openLoopback() {
    closeServers();
    lastError = null;
    state.enabled = true;
    return listenOn("127.0.0.1");
  },
  servers: () => servers.map((s) => s.address),
  resetLimits: () => attempts.clear(),
  /** Reads lan.json again (after a test wrote it). */
  reload() {
    state = load();
  },
  chooseAddress,
  /** @param {(() => Ifaces) | null} fn */
  setInterfaces(fn) {
    ifaceOverride = fn;
  },
};
