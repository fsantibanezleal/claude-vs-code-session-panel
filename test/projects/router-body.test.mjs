// A JSON null (or number, or string) request body is no body: handlers read fields off it, and null made them throw
// (a 500 from the router) before the typing pass narrowed it.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { createRouter, send } from "../../src/server/http.mjs";

test("the router treats a JSON null (or number, or string) body as an empty object, not a 500", async () => {
  const router = createRouter({ token: { check: () => true } });
  router.post("/echo", (c) => c.json(200, { x: c.body.x ?? null }));
  const server = http.createServer(async (req, res) => {
    try {
      if (!(await router.handle(req, res, new URL(req.url ?? "/", "http://127.0.0.1"))))
        send(res, 404, "text/plain", "no");
    } catch (e) {
      send(res, 500, "text/plain", `error: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(undefined)));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const post = (/** @type {string} */ body) =>
      fetch(`http://127.0.0.1:${address.port}/echo`, { method: "POST", body });
    for (const body of ["null", "5", '"text"', "[]", "{}"]) {
      const r = await post(body);
      assert.equal(r.status, 200, `body ${body}`);
      assert.deepEqual(await r.json(), { x: null }, `body ${body}`);
    }
    const ok = await post('{"x":7}');
    assert.deepEqual(await ok.json(), { x: 7 });
    assert.equal((await post("{not json")).status, 400, "invalid JSON stays a 400");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
