// Prints, as JSON, every route the real router registers: it builds the router of src/server/http.mjs and registers each
// module of src/server/routes/ exactly as src/server/main.mjs does (the contract test checks that main.mjs registers all
// of them). Run by routes.contract.test.ts in an isolated environment (PANEL_DATA_DIR, CLAUDE_CONFIG_DIR, PANEL_CONFIG
// point into a temporary folder), so importing the modules never touches the real data.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { createRouter, createToken } = await import(pathToFileURL(path.join(root, "src", "server", "http.mjs")).href);
const token = createToken();
const router = createRouter({ token });
const dir = path.join(root, "src", "server", "routes");
const modules = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".mjs"))
  .sort();
for (const f of modules) {
  const m = await import(pathToFileURL(path.join(dir, f)).href);
  m.register(router, { token });
}
const list = router.routes.map((r) => ({
  method: r.method,
  pattern:
    typeof r.pattern === "string"
      ? { type: "string", value: r.pattern }
      : { type: "regex", source: r.pattern.source, flags: r.pattern.flags },
  auth: r.auth,
  limit: r.limit,
  raw: r.raw,
}));
process.stdout.write(JSON.stringify({ modules, routes: list }));
process.exit(0);
