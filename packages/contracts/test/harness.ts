/** Helpers of the contract tests: exact-shape validation and the router's registered routes. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..", "..", "..");

/**
 * Parses `data` with `schema` and fails when it does not parse, or when parsing dropped a field the server sent (every
 * served field must be declared: a schema that silently ignores a field would not be a contract). Zod objects strip
 * unknown keys, so a parse that is not deep-equal to its input names a field the schema lacks.
 */
export function assertShape(schema: z.ZodType, data: unknown, label: string): void {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issues = r.error.issues
      .slice(0, 8)
      .map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    assert.fail(`${label} does not match its schema:\n${issues}\nbody: ${JSON.stringify(data).slice(0, 600)}`);
  }
  try {
    assert.deepStrictEqual(r.data, data);
  } catch {
    const dropped = diffKeys(data, r.data, "");
    assert.fail(`${label} carries fields its schema does not declare: ${dropped.slice(0, 8).join(", ")}`);
  }
}

/** Paths present in `served` but missing from `parsed`. */
function diffKeys(served: unknown, parsed: unknown, at: string): string[] {
  if (Array.isArray(served)) {
    const out: string[] = [];
    for (const [i, v] of served.entries())
      out.push(...diffKeys(v, Array.isArray(parsed) ? parsed[i] : undefined, `${at}[${i}]`));
    return out;
  }
  if (served && typeof served === "object") {
    const out: string[] = [];
    const p = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(served)) {
      if (!(k in p)) out.push(`${at}.${k}`);
      else out.push(...diffKeys(v, p[k], `${at}.${k}`));
    }
    return out;
  }
  return [];
}

export interface RegisteredRoute {
  method: string;
  pattern: { type: "string"; value: string } | { type: "regex"; source: string; flags: string };
  auth: boolean;
  limit: number;
  raw: boolean;
}

/** Every route the real router registers (src/server/http.mjs with each module of src/server/routes/). */
export function registeredRoutes(): { modules: string[]; routes: RegisteredRoute[] } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "panel-contracts-routes-"));
  try {
    const env: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (/^PANEL_/i.test(k) || /^(CLAUDE_CONFIG_DIR|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/i.test(k)) continue;
      env[k] = v;
    }
    Object.assign(env, {
      CLAUDE_CONFIG_DIR: path.join(tmp, "claude"),
      PANEL_CONFIG: path.join(tmp, "no-config.json"),
      PANEL_DATA_DIR: path.join(tmp, "data"),
      PANEL_SCRIBE: "0",
      PANEL_KEYBOARD: "0",
      PANEL_GITHUB: "0",
      PANEL_PROJECTS_GIT: "0",
      TEMP: tmp,
      TMP: tmp,
    });
    const r = spawnSync(process.execPath, [path.join(HERE, "list-routes.mjs")], {
      env: env as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
    if (r.status !== 0) throw new Error(`list-routes.mjs failed (${r.status}): ${r.stderr}`);
    return JSON.parse(r.stdout);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Whether the router would run this registered route for `pathname` (the router's own `test` function). */
export function routeMatches(route: RegisteredRoute, pathname: string): boolean {
  if (route.pattern.type === "string") return route.pattern.value === pathname;
  return new RegExp(route.pattern.source, route.pattern.flags).test(pathname);
}

/** A readable name of a registered route, for failure messages. */
export function describeRoute(route: RegisteredRoute): string {
  return `${route.method} ${route.pattern.type === "string" ? route.pattern.value : `/${route.pattern.source}/${route.pattern.flags}`}`;
}
