/**
 * The route table against the router: every route the router registers is in the table, every table route is served by
 * a registered route, and the auth, body limit and body kind of each agree with the router's own record.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fillPath, pathParams, ROUTES } from "../src/index.ts";
import { describeRoute, ROOT, registeredRoutes, routeMatches } from "./harness.ts";

/** A concrete value for each `:param` of the table (what a client would put there). */
export const SAMPLE_PARAMS: Record<string, string> = {
  id: ["11111111", "2222", "3333", "4444", "555555555555"].join("-"),
  dir: "js",
  file: "app.js",
  path: "C:/work/repo/index.html",
};

const registered = registeredRoutes();

describe("route table against the router", () => {
  it("has unique ids and unique method + path pairs", () => {
    assert.equal(new Set(ROUTES.map((r) => r.id)).size, ROUTES.length, "duplicate route id");
    const keys = ROUTES.map((r) => `${r.method} ${r.path}`);
    assert.equal(new Set(keys).size, keys.length, "duplicate method + path");
  });

  it("states auth as the router does: every POST needs the token, no GET does", () => {
    for (const r of ROUTES) assert.equal(r.auth, r.method === "POST" ? "token" : "none", r.id);
  });

  it("every :param of a path has a sample value", () => {
    for (const r of ROUTES) for (const p of pathParams(r.path)) assert.ok(p in SAMPLE_PARAMS, `${r.id}: :${p}`);
  });

  const hit = new Map<string, number>();
  it("every table route is served by a registered route (nothing is listed but not served)", () => {
    const missing: string[] = [];
    for (const r of ROUTES) {
      const url = fillPath(r.path, SAMPLE_PARAMS);
      const i = registered.routes.findIndex((rr) => rr.method === r.method && routeMatches(rr, url));
      if (i < 0) missing.push(`${r.id} (${r.method} ${r.path})`);
      else hit.set(r.id, i);
    }
    assert.deepEqual(missing, [], `listed in the table but not served: ${missing.join(", ")}`);
  });

  it("every registered route is in the table (nothing is served but missing from it)", () => {
    const covered = new Set(hit.values());
    const missing = registered.routes.filter((_, i) => !covered.has(i)).map(describeRoute);
    assert.deepEqual(missing, [], `served but missing from the table: ${missing.join(", ")}`);
  });

  it("no two table routes stand for the same registered route", () => {
    const seen = new Map<number, string>();
    for (const [id, i] of hit) {
      const prev = seen.get(i);
      assert.equal(prev, undefined, `${id} and ${prev} are the same registered route`);
      seen.set(i, id);
    }
  });

  it("the body limit and the body kind of each POST agree with the router", () => {
    for (const r of ROUTES) {
      const i = hit.get(r.id);
      if (i === undefined) continue;
      const rr = registered.routes[i];
      assert.ok(rr);
      assert.equal(rr.auth, r.auth === "token", `${r.id}: auth`);
      if (r.method === "POST") {
        assert.equal(rr.limit, r.bodyLimit ?? 8192, `${r.id}: body limit`);
        assert.equal(rr.raw, r.requestKind === "binary", `${r.id}: raw body`);
      }
    }
  });

  it("main.mjs registers every module of src/server/routes (the router the test builds is the served one)", () => {
    const main = fs.readFileSync(path.join(ROOT, "src", "server", "main.mjs"), "utf8");
    for (const f of registered.modules) {
      const name = f.replace(/\.mjs$/, "");
      assert.match(main, new RegExp(`from "\\./routes/${name}\\.mjs"`), `${f} is not imported by main.mjs`);
      assert.match(main, /\b\w+\.register\(router/, "main.mjs registers routes");
    }
    const registrations = [...main.matchAll(/\b(\w+Routes)\.register\(router/g)].length;
    assert.equal(
      registrations,
      registered.modules.length,
      "a route module is imported but not registered, or the reverse",
    );
  });
});
