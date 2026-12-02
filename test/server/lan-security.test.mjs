// Security of the phone access (src/server/lan.mjs). The "network" server of these tests binds 127.0.0.1 on a free
// port (never an address of a real interface) and runs the same code path as the real one; the PC server is a plain
// loopback server in front of the same router. Rules checked: nothing from the network reaches the panel without a
// paired device, pairing and the /api/lan routes only from the PC, one-use and expiring codes, rate limit, Host check,
// private addresses only, the security headers, and LAN off by default.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, mock, test } from "node:test";

/** @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {net.AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lan-sec-test-"));
const PORT = await freePort();
process.env.PANEL_DATA_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_PORT = String(PORT);
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
process.env.PANEL_WORKSPACE_ROOTS = path.join(DIR, "work");

const L = await import("../../src/server/lan.mjs");
const { createRouter, createToken, send } = await import("../../src/server/http.mjs");
const pageRoutes = await import("../../src/server/routes/page.mjs");
const lanRoutes = await import("../../src/server/routes/lan.mjs");

const LAN_FILE = path.join(DIR, "lan.json");
const token = createToken();
const router = createRouter({ token });
pageRoutes.register(router, { token });
lanRoutes.register(router);

/** The panel's own handler, with a count of the requests that reached it. */
let reached = 0;
/** @param {import("node:http").IncomingMessage} req @param {import("node:http").ServerResponse} res @param {URL} url */
async function handler(req, res, url) {
  reached++;
  if (url.pathname === "/boom") throw new Error("secret detail C:\\private\\path");
  if (!(await router.handle(req, res, url))) send(res, 404, "text/plain", "no encontrado");
}
await L.configureLan(handler);

// The PC server: loopback, no mark of the network server.
const pc = http.createServer((req, res) => {
  router
    .handle(req, res, new URL(req.url ?? "/", "http://127.0.0.1"))
    .then((served) => {
      if (!served) send(res, 404, "text/plain", "no encontrado");
    })
    .catch(() => res.end());
});
await new Promise((r) => pc.listen(0, "127.0.0.1", () => r(undefined)));
const PC_PORT = /** @type {net.AddressInfo} */ (pc.address()).port;

after(() => {
  L.closeLan();
  pc.close();
  pc.closeAllConnections();
  fs.rmSync(DIR, { recursive: true, force: true });
});

/**
 * @typedef {{ status: number, headers: http.IncomingHttpHeaders, text: string }} Reply
 * @param {number} port
 * @param {{ path?: string, method?: string, headers?: Record<string, string>, body?: string, host?: string | null }} [o]
 * @returns {Promise<Reply>}
 */
function request(port, { path: p = "/", method = "GET", headers = {}, body, host } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (host !== null) h.host = host ?? `127.0.0.1:${port}`;
    const r = http.request(
      { host: "127.0.0.1", port, path: p, method, headers: h, agent: false, setHost: host !== null },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    r.on("error", reject);
    r.end(body);
  });
}
/** A request to the network server (host = its address and port unless given). @param {Parameters<typeof request>[1]} [o] */
const net_ = (o) => request(PORT, o);
/** A request to the PC server. @param {Parameters<typeof request>[1]} [o] */
const onPc = (o) => request(PC_PORT, { host: `127.0.0.1:${PORT}`, ...o });
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A) Mobile";

/** Switches the second server on over loopback and pairs a device; returns its cookie. @param {string} [ua] */
async function pair(ua = DESKTOP) {
  if (!L._testing.servers().length) assert.equal(await L._testing.openLoopback(), true);
  const made = L.createPairing();
  assert.ok(made.ok, "pairing code");
  const code = new URL(made.url).searchParams.get("c");
  L._testing.resetLimits();
  const r = await net_({ path: `/emparejar?c=${code}`, headers: { "user-agent": ua } });
  assert.equal(r.status, 302);
  return String(r.headers["set-cookie"]).split(";")[0];
}

test("LAN is off by default: nothing is listening and no code can be made", async () => {
  const st = L.lanState();
  assert.equal(st.enabled, false);
  assert.deepEqual(st.escuchando, []);
  assert.deepEqual(L._testing.servers(), []);
  assert.deepEqual(L.createPairing(), { ok: false, reason: "apagado" });
  // Nothing answers on the panel port (the PC server of this test uses another one).
  await assert.rejects(net_(), /ECONNREFUSED/);
  assert.equal(reached, 0);
});

test("no private address: the switch reports it and stays off", async () => {
  L._testing.setInterfaces(() => ({ lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }] }));
  try {
    const st = /** @type {import("../../src/server/lan.mjs").LanStatus} */ (await L.setLan(true));
    assert.equal(st.ok, true);
    assert.equal(st.enabled, false);
    assert.deepEqual(st.escuchando, []);
    assert.match(String(st.error), /direcci/i);
    assert.deepEqual(L._testing.servers(), []);
    assert.equal(JSON.parse(fs.readFileSync(LAN_FILE, "utf8")).enabled, false);
  } finally {
    L._testing.setInterfaces(null);
  }
});

test("a public address is never chosen nor bound, even if the configuration names it", async () => {
  const ifaces = {
    Ethernet: [{ family: "IPv4", address: "8.8.8.8", internal: false }],
    "Wi-Fi": [{ family: "IPv4", address: "192.168.1.50", internal: false }],
  };
  // lan.json names a public address: it is ignored, the private one is used.
  fs.writeFileSync(LAN_FILE, JSON.stringify({ enabled: true, address: "8.8.8.8", dispositivos: [] }));
  L._testing.reload();
  assert.equal(L._testing.chooseAddress(ifaces), "192.168.1.50");
  assert.equal(L._testing.chooseAddress({ Ethernet: ifaces.Ethernet }), null, "only a public address: none");
  // The switch refuses to be told one.
  L._testing.setInterfaces(() => ifaces);
  try {
    assert.deepEqual(await L.setLan(true, { address: "8.8.8.8" }), { ok: false, reason: "direccion" });
    assert.deepEqual(await L.setLan(true, { address: "127.0.0.1" }), { ok: false, reason: "direccion" });
    assert.deepEqual(await L.setLan(true, { address: "0.0.0.0" }), { ok: false, reason: "direccion" });
  } finally {
    L._testing.setInterfaces(null);
    fs.rmSync(LAN_FILE, { force: true });
    L._testing.reload();
  }
  assert.equal(L.isPrivate("8.8.8.8"), false);
  assert.equal(L.isPrivate("127.0.0.1"), false);
  assert.equal(L.isPrivate("0.0.0.0"), false);
  assert.equal(L.isPrivate("169.254.1.1"), false);
  assert.equal(L.isPrivate("192.168.1.256"), false, "not a valid octet");
  assert.equal(L.isPrivate("192.168.1.1.1"), false);
});

test("a corrupt or missing lan.json means LAN off and no devices", () => {
  for (const content of ["{ not json", "null", "[]", '{"enabled":true,"dispositivos":"x"}', ""]) {
    fs.writeFileSync(LAN_FILE, content);
    L._testing.reload();
    const st = L.lanState();
    assert.equal(st.enabled, false, content);
    assert.deepEqual(st.dispositivos, [], content);
  }
  fs.rmSync(LAN_FILE, { force: true });
  L._testing.reload();
  assert.equal(L.lanState().enabled, false);
});

test("a request from the network without a paired cookie never reaches the panel", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  reached = 0;
  /** @type {NonNullable<Parameters<typeof request>[1]>[] } */
  const bad = [
    {},
    { path: "/api/sesiones" },
    { path: "/api/config" },
    { path: "/api/pendientes" },
    { path: "/static/js/app.js" },
    { path: "/ver/C:/Windows/win.ini" },
    { path: "/m" },
    { path: "/health" },
    { path: "/api/sesiones/nueva", method: "POST", body: "{}", headers: { "content-type": "application/json" } },
    { path: "/api/lan" },
    { headers: { cookie: "panel_disp=abc" } },
    { headers: { cookie: `panel_disp=${"0".repeat(12)}.${"0".repeat(64)}` } },
    { headers: { cookie: "panel_disp=%E0%A4%A" } }, // a malformed percent sequence is a bad cookie, not a 500
    { headers: { "x-monitor-token": token.value } }, // the write token alone does not open anything
  ];
  for (const o of bad) {
    const r = await net_(o);
    assert.equal(r.status, 401, JSON.stringify(o));
    assert.ok(!r.text.includes(token.value), "the token is never in a refusal");
  }
  assert.equal(reached, 0, "the panel is never touched without a device");
  const api = await net_({ path: "/api/sesiones" });
  assert.equal(api.text, '{"ok":false,"reason":"no_emparejado"}');
  await L.setLan(false);
});

test("pairing and the /api/lan routes only answer from the PC", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const cookie = await pair();
  const auth = { "x-monitor-token": token.value, "content-type": "application/json" };

  // From the PC (loopback server, write token): works.
  const state = await onPc({ path: "/api/lan" });
  assert.equal(state.status, 200);
  assert.equal(JSON.parse(state.text).enabled, true);
  const made = await onPc({ path: "/api/lan/emparejar", method: "POST", headers: auth, body: "{}" });
  assert.equal(made.status, 200);
  assert.equal(JSON.parse(made.text).ok, true);
  // From the PC without the token: the router refuses the write.
  assert.equal((await onPc({ path: "/api/lan/emparejar", method: "POST", body: "{}" })).status, 403);

  // From the network, paired device and write token included: refused, whatever the route.
  const before = JSON.stringify(L.lanState().dispositivos.map((d) => d.id));
  const id = L.lanState().dispositivos[0].id;
  const attempts = [
    { path: "/api/lan" },
    { path: "/api/lan/emparejar", method: "POST", body: "{}" },
    { path: "/api/lan/activar", method: "POST", body: JSON.stringify({ on: false }) },
    { path: "/api/lan/revocar", method: "POST", body: JSON.stringify({ id }) },
    { path: "/api/lan/", method: "GET" },
    { path: "/api/lan/anything", method: "DELETE" },
  ];
  for (const a of attempts) {
    const r = await net_({ ...a, headers: { cookie, ...auth } });
    assert.equal(r.status, 403, `${a.method ?? "GET"} ${a.path}`);
    assert.equal(r.text, '{"ok":false,"reason":"solo_desde_el_pc"}');
  }
  assert.equal(JSON.stringify(L.lanState().dispositivos.map((d) => d.id)), before, "nothing was revoked");
  assert.equal(L.lanState().enabled, true, "nothing was switched off");

  await L.setLan(false);
});

test("codes are one-use and expire in 5 minutes; a used and an expired code are refused alike", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const devicesBefore = L.lanState().dispositivos.length;
  const first = L.createPairing();
  assert.ok(first.ok);
  assert.ok(Date.parse(first.vence) - Date.now() <= 5 * 60_000 + 1000);
  const code = new URL(first.url).searchParams.get("c");
  const good = await net_({ path: `/emparejar?c=${code}` });
  assert.equal(good.status, 302);
  assert.equal(good.headers.location, "/");
  const used = await net_({ path: `/emparejar?c=${code}` });

  const second = L.createPairing();
  assert.ok(second.ok);
  const code2 = new URL(second.url).searchParams.get("c");
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  /** @type {Reply} */
  let expired;
  try {
    mock.timers.tick(5 * 60_000 + 1000);
    expired = await net_({ path: `/emparejar?c=${code2}` });
  } finally {
    mock.timers.reset();
  }
  L._testing.resetLimits();
  const unknown = await net_({ path: `/emparejar?c=${"f".repeat(32)}` });
  const none = await net_({ path: "/emparejar" });
  for (const r of [used, expired, unknown, none]) {
    assert.equal(r.status, 403);
    assert.equal(r.headers["set-cookie"], undefined);
  }
  assert.equal(used.text, expired.text, "a used and an expired code read the same");
  assert.equal(used.text, unknown.text, "and so does one that never existed");
  assert.ok(
    !/venci|ya se us/i.test(used.text.replace("El código no es válido, venció o ya se usó", "")),
    "no hint of which",
  );
  assert.equal(L.lanState().dispositivos.length, devicesBefore + 1, "only the good code made a device");
  await L.setLan(false);
});

test("the pairing exchange is rate limited per remote address", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  L._testing.resetLimits();
  /** @type {number[]} */
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await net_({ path: `/emparejar?c=${"a".repeat(31)}${i}` })).status);
  assert.deepEqual(codes.slice(0, 5), [403, 403, 403, 403, 403], "a few attempts are answered");
  assert.deepEqual(codes.slice(5), [429, 429, 429], "then it is limited");
  // Even a valid code is not exchanged while limited.
  const made = L.createPairing();
  assert.ok(made.ok);
  const limited = await net_({ path: `/emparejar?c=${new URL(made.url).searchParams.get("c")}` });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers["retry-after"]) > 0);
  assert.equal(limited.headers["set-cookie"], undefined);
  // The window passes.
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    mock.timers.tick(61_000);
    const later = await net_({ path: `/emparejar?c=${"b".repeat(32)}` });
    assert.equal(later.status, 403, "answered again, not limited");
  } finally {
    mock.timers.reset();
  }
  await L.setLan(false);
});

test("the Host must be the address and port of the server", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const cookie = await pair();
  reached = 0;
  const ok = await net_({ headers: { cookie } });
  assert.equal(ok.status, 200);
  assert.equal(reached, 1);
  for (const host of [
    "evil.example",
    `evil.example:${PORT}`,
    `127.0.0.1:${PORT + 1}`,
    "127.0.0.1",
    `localhost:${PORT}`,
    `192.168.1.50:${PORT}`,
    `127.0.0.1.evil.example:${PORT}`,
  ]) {
    const r = await net_({ headers: { cookie }, host });
    assert.equal(r.status, 421, JSON.stringify(host));
  }
  const noHost = await net_({ headers: { cookie }, host: null });
  assert.ok([421, 400].includes(noHost.status), `no Host header: ${noHost.status}`);
  assert.equal(reached, 1, "no request with a wrong Host reached the panel");
  await L.setLan(false);
});

test("the device cookie is HttpOnly, SameSite=Strict, and only its hash is stored", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const made = L.createPairing();
  assert.ok(made.ok);
  const r = await net_({ path: `/emparejar?c=${new URL(made.url).searchParams.get("c")}` });
  const setCookie = String(r.headers["set-cookie"]);
  assert.match(setCookie, /^panel_disp=[0-9a-f]{12}\.[0-9a-f]{64};/);
  assert.match(setCookie, /; HttpOnly/);
  assert.match(setCookie, /; SameSite=Strict/);
  assert.match(setCookie, /; Path=\//);
  assert.match(setCookie, /; Max-Age=7776000/);
  const secret = setCookie.split(";")[0].split(".")[1];
  const raw = fs.readFileSync(LAN_FILE, "utf8");
  assert.ok(!raw.includes(secret), "the secret is not on disk");
  const saved = JSON.parse(raw);
  assert.deepEqual(Object.keys(saved).sort(), ["address", "dispositivos", "enabled"]);
  assert.deepEqual(Object.keys(saved.dispositivos[0]).sort(), [
    "creado",
    "hash",
    "id",
    "ip",
    "nombre",
    "vence",
    "visto",
  ]);
  assert.match(saved.dispositivos[0].hash, /^[0-9a-f]{64}$/);
  const st = L.lanState();
  assert.ok(!JSON.stringify(st).includes(saved.dispositivos[0].hash), "the hash does not leave through the API");
  await L.setLan(false);
});

test("revoking a device invalidates its cookie at once", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const cookie = await pair();
  assert.equal((await net_({ headers: { cookie } })).status, 200);
  const id = L.lanState().dispositivos.at(-1)?.id ?? "";
  assert.equal(L.revoke(id).ok, true);
  assert.equal((await net_({ headers: { cookie } })).status, 401);
  assert.deepEqual(L.revoke(id), { ok: false, reason: "no_existe" });
  await L.setLan(false);
});

test("a device cookie expires after its 90 days", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const cookie = await pair();
  assert.equal((await net_({ headers: { cookie } })).status, 200);
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    mock.timers.tick(91 * 86_400_000);
    assert.equal((await net_({ headers: { cookie } })).status, 401);
  } finally {
    mock.timers.reset();
  }
  await L.setLan(false);
});

test("switching LAN off closes the second server at once, open connections included", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const cookie = await pair();
  // A keep-alive connection that is open when the switch goes off.
  const agent = new http.Agent({ keepAlive: true });
  /** @type {net.Socket | null} */
  let kept = null;
  await new Promise((resolve, reject) => {
    const r = http.request(
      { host: "127.0.0.1", port: PORT, path: "/", headers: { host: `127.0.0.1:${PORT}`, cookie }, agent },
      (res) => {
        res.resume();
        res.on("end", () => resolve(undefined));
      },
    );
    r.on("socket", (sock) => {
      kept = sock;
    });
    r.on("error", reject);
    r.end();
  });
  assert.ok(kept, "the connection stayed open");
  const socket = /** @type {net.Socket} */ (kept);
  const closed = new Promise((resolve) => socket.once("close", resolve));
  const st = /** @type {import("../../src/server/lan.mjs").LanStatus} */ (await L.setLan(false));
  assert.equal(st.enabled, false);
  assert.deepEqual(st.escuchando, []);
  await closed;
  agent.destroy();
  await assert.rejects(net_({ headers: { cookie } }), /ECONNREFUSED/);
  assert.deepEqual(L._testing.servers(), []);
  assert.deepEqual(L.createPairing(), { ok: false, reason: "apagado" }, "no code while off");
});

test("security headers: CSP and frame headers on every kind of answer, the same as the PC server", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const cookie = await pair();
  /** @param {Reply} r */
  const frame = (r) => {
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["referrer-policy"], "no-referrer");
  };
  // Not paired page.
  const unpaired = await net_();
  assert.equal(unpaired.status, 401);
  frame(unpaired);
  assert.match(String(unpaired.headers["content-security-policy"]), /frame-ancestors 'none'/);
  assert.match(String(unpaired.headers["content-security-policy"]), /default-src 'none'/);
  // Pairing failure page and the rate-limit answer.
  const failed = await net_({ path: `/emparejar?c=${"c".repeat(32)}` });
  frame(failed);
  assert.match(String(failed.headers["content-security-policy"]), /frame-ancestors 'none'/);
  // Wrong Host.
  const host = await net_({ host: "evil.example" });
  frame(host);
  // The pages the router serves to a paired device carry the same CSP as on the PC.
  for (const p of ["/", "/m"]) {
    const lan = await net_({ path: p === "/" ? "/?completo=1" : p, headers: { cookie, "user-agent": DESKTOP } });
    const pcPage = await onPc({ path: p, headers: { "user-agent": DESKTOP } });
    assert.equal(lan.status, 200, p);
    assert.equal(pcPage.status, 200, p);
    frame(lan);
    const csp = String(lan.headers["content-security-policy"]);
    assert.equal(csp, pcPage.headers["content-security-policy"], `${p}: same CSP on the LAN server and the PC server`);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp), `${p}: no inline script allowed`);
    assert.ok(!/unsafe-eval/.test(csp));
  }
  // An API answer (no page) still says it cannot be framed or sniffed.
  const api = await net_({ path: "/api/config", headers: { cookie } });
  assert.equal(api.status, 200);
  frame(api);
  assert.match(String(api.headers["content-security-policy"]), /frame-ancestors 'none'/);
  await L.setLan(false);
});

test("an error in the panel's handler answers a generic 500 and never leaks its detail", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const cookie = await pair();
  const errors = mock.method(console, "error", () => {});
  try {
    const r = await net_({ path: "/boom", headers: { cookie } });
    assert.equal(r.status, 500);
    assert.ok(!/secret|private|C:/.test(r.text), r.text);
    assert.ok(
      errors.mock.calls.some((c) => /secret detail/.test(String(c.arguments.join(" ")))),
      "the detail goes to the log",
    );
  } finally {
    errors.mock.restore();
  }
  await L.setLan(false);
});

test("a paired phone is sent to /m, a PC never is; ?completo=1 keeps the full version", async () => {
  assert.equal(await L._testing.openLoopback(), true);
  const cookie = await pair(PHONE);
  const toPhone = await net_({ headers: { cookie, "user-agent": PHONE } });
  assert.equal(toPhone.status, 302);
  assert.equal(toPhone.headers.location, "/m");
  const full = await net_({ path: "/?completo=1", headers: { cookie, "user-agent": PHONE } });
  assert.equal(full.status, 200);
  assert.match(String(full.headers["set-cookie"]), /^panel_vista=completa; Path=\/; SameSite=Strict/);
  const stays = await net_({ headers: { cookie: `${cookie}; panel_vista=completa`, "user-agent": PHONE } });
  assert.equal(stays.status, 200);
  const back = await net_({
    path: "/?completo=0",
    headers: { cookie: `${cookie}; panel_vista=completa`, "user-agent": PHONE },
  });
  assert.equal(back.status, 302);
  assert.match(String(back.headers["set-cookie"]), /^panel_vista=; Path=\/; Max-Age=0/);
  const desktop = await net_({ headers: { cookie, "user-agent": DESKTOP } });
  assert.equal(desktop.status, 200);
  // From the PC itself nothing is redirected, whatever the browser says.
  const pcPhone = await onPc({ headers: { "user-agent": PHONE } });
  assert.equal(pcPhone.status, 200);
  const pcFlag = await onPc({ path: "/?completo=0", headers: { "user-agent": DESKTOP } });
  assert.equal(pcFlag.status, 200);
  await L.setLan(false);
});

test("/m is the phone page: token and config inside, only its own scripts, no inline script", async () => {
  const r = await onPc({ path: "/m", headers: { "user-agent": PHONE } });
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"] ?? "", /text\/html/);
  assert.ok(r.text.includes(`name="monitor-token" content="${token.value}"`));
  assert.ok(!r.text.includes("{{"), "every placeholder is filled");
  assert.deepEqual(
    [...r.text.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]),
    ['<script type="module" src="/static/js/mobile.js">'],
  );
  assert.ok(!/\son[a-z]+\s*=/i.test(r.text), "no inline event handler");
  for (const asset of ["/static/js/mobile.js", "/static/css/mobile.css", "/static/img/mobile-icon.svg"]) {
    const a = await onPc({ path: asset });
    assert.equal(a.status, 200, asset);
  }
  assert.equal((await onPc({ path: "/static/img/..%2Fconfig.mjs" })).status, 404);
});
