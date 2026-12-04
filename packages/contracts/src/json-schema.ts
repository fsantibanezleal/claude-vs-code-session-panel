/**
 * JSON Schema export of the route table, for the docs and for MCP tool definitions: `toJsonSchema(id)` converts the
 * response schema of a route with `z.toJSONSchema`. `toRequestJsonSchema` does the same for a route's body and query.
 */
import { z } from "zod";
import { ROUTES, type RouteSpec, routeById } from "./routes.ts";

export type JsonSchemaPart = "response" | "body" | "query";

/** The JSON Schema (draft 2020-12) of a route's response, body or query. Throws for an unknown id or a missing part. */
export function toJsonSchema(id: string, part: JsonSchemaPart = "response"): Record<string, unknown> {
  const route = routeById(id);
  if (!route) throw new Error(`unknown route id: ${id}`);
  const schema = route[part];
  if (!schema) throw new Error(`route ${id} has no ${part} schema`);
  return z.toJSONSchema(schema, { target: "draft-2020-12", io: "output" }) as Record<string, unknown>;
}

/** Every route's response schema keyed by route id (for a docs page or an MCP tool list). */
export function allResponseSchemas(): Record<string, Record<string, unknown>> {
  return Object.fromEntries(ROUTES.map((r: RouteSpec) => [r.id, toJsonSchema(r.id)]));
}
