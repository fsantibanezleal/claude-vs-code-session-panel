// Phone access (src/server/lan.mjs). Ported from upstream test/lan.test.mjs (7a36f80): same cases and expected values,
// simulated requests, no port opened (its QR case is in qr.test.mjs). The security rules added by this port (rate
// limit, headers, real second server) are in lan-security.test.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lan-test-"));
process.env.PANEL_DATA_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_PORT = "7999";

const L = await import("../../src/server/lan.mjs");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const IP = "192.168.1.50";

/**
 * A simulated request from the network.
 * @param {{ url?: string, host?: string, cookie?: string, method?: string, ua?: string, remote?: string }} [o]
 */
const req = ({
  url = "/",
  host = `${IP}:7999`,
  cookie = "",
  method = "GET",
  ua = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A)",
  remote = "192.168.1.77",
} = {}) =>
  /** @type {import("node:http").IncomingMessage} */ (
    /** @type {unknown} */ ({
      url,
      method,
      headers: { host, cookie, "user-agent": ua },
      socket: { remoteAddress: remote },
    })
  );

/** A simulated response that records what was written. */
function res() {
  /** @type {{ code: number | null, headers: Record<string, string>, body: string }} */
  const seen = { code: null, headers: {}, body: "" };
  const r = {
    setHeader(/** @type {string} */ k, /** @type {string} */ v) {
      seen.headers[k.toLowerCase()] = v;
    },
    writeHead(/** @type {number} */ c, /** @type {Record<string, string>} */ h = {}) {
      seen.code = c;
      for (const [k, v] of Object.entries(h)) seen.headers[k.toLowerCase()] = v;
    },
    end(/** @type {string} */ b = "") {
      seen.body = String(b);
    },
    headersSent: false,
  };
  return { out: seen, res: /** @type {import("node:http").ServerResponse} */ (/** @type {unknown} */ (r)) };
}

/**
 * Sends a simulated request through the network server and returns what was answered.
 * @param {Parameters<typeof req>[0]} [o]
 */
async function ask(o) {
  const r = res();
  await L.serveNetwork(req(o), r.res, IP);
  return r.out;
}

test("addresses: only private, Wi-Fi first, virtual last", () => {
  const ds = L.addresses({
    "vEthernet (WSL)": [{ family: "IPv4", address: "172.20.0.1", internal: false }],
    "Wi-Fi": [
      { family: "IPv4", address: "192.168.1.50", internal: false },
      { family: "IPv6", address: "fe80::1", internal: false },
    ],
    Ethernet: [{ family: "IPv4", address: "8.8.8.8", internal: false }],
    Loopback: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
  });
  assert.deepEqual(
    ds.map((d) => d.address),
    ["192.168.1.50", "172.20.0.1"],
  );
  assert.equal(ds[1].virtual, true);
  assert.equal(L.isPrivate("172.32.0.1"), false);
  assert.equal(L.isPrivate("10.1.2.3"), true);
});

test("unpaired: everything answers 401 (reads too) and the Host is checked", async () => {
  let called = 0;
  L._testing.listen(IP, async (_q, r) => {
    called++;
    r.writeHead(200);
    r.end("panel");
  });
  for (const url of ["/", "/api/sesiones", "/static/js/app.js"]) {
    const r = await ask({ url });
    assert.equal(r.code, 401, url);
  }
  const r = await ask({ host: "evil.example:7999" });
  assert.equal(r.code, 421);
  assert.equal(called, 0, "the panel is never touched without a device");
});

test("pairing: one-use code, HttpOnly cookie and access; /api/lan never from the network; revoking cuts", async () => {
  let called = 0;
  L._testing.listen(IP, async (_q, r) => {
    called++;
    r.writeHead(200);
    r.end("panel");
  });
  const e = L.createPairing();
  assert.equal(e.ok, true);
  assert.ok(e.ok);
  assert.match(e.url, /^http:\/\/192\.168\.1\.50:7999\/emparejar\?c=[0-9a-f]{32}$/);
  assert.match(e.qr, /^<svg /);
  const c = new URL(e.url).searchParams.get("c");

  const r1 = await ask({ url: `/emparejar?c=${c}` });
  assert.equal(r1.code, 302);
  const ck = r1.headers["set-cookie"];
  assert.match(ck, /HttpOnly/);
  assert.match(ck, /SameSite=Strict/);
  const cookie = ck.split(";")[0];

  const r2 = await ask({ url: `/emparejar?c=${c}` });
  assert.equal(r2.code, 403, "the code is not reused");

  const r3 = await ask({ cookie });
  assert.equal(r3.code, 200);
  assert.equal(called, 1);

  const r4 = await ask({ url: "/api/lan/emparejar", method: "POST", cookie });
  assert.equal(r4.code, 403, "pairing another device only from the PC");

  const r5 = await ask({ cookie: cookie.replace(/.$/, (x) => (x === "0" ? "1" : "0")) });
  assert.equal(r5.code, 401, "tampered secret");

  const st = L.lanState();
  assert.equal(st.dispositivos.length, 1);
  assert.equal(st.dispositivos[0].nombre, "Pixel 8");
  assert.equal("hash" in st.dispositivos[0], false, "the hash does not leave through the API");
  const saved = JSON.parse(fs.readFileSync(path.join(DIR, "lan.json"), "utf8"));
  assert.equal(JSON.stringify(saved).includes(cookie.split(".")[1]), false, "the secret is not stored in clear");

  assert.equal(L.revoke(st.dispositivos[0].id).ok, true);
  const r6 = await ask({ cookie });
  assert.equal(r6.code, 401);
});
