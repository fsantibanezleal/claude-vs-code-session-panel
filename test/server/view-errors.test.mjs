// /ver never crashes the server on a read error (dependency-security audit S5, 2026-12-02): the file was streamed with
// no error handler, so a file that vanished or could not be read between the check and the read threw an uncaught
// exception and took the whole panel down. A folder named like a page reproduces it deterministically.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { after, test } from "node:test";

const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "view-errors-test-")));
const CLAUDE = path.join(DIR, "claude");
const ROOT = path.join(DIR, "work");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.PANEL_WORKSPACE_ROOTS = ROOT;
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

// A session that "wrote" docs/report/report.html, which is a folder: it passes every serving rule, and reading it fails.
const page = path.join(ROOT, "repo", "docs", "report", "report.html");
fs.mkdirSync(page, { recursive: true });
fs.mkdirSync(path.join(ROOT, "repo", ".git"), { recursive: true });
const sid = "aaaaaaaa-0000-4000-8000-000000000071";
const proj = path.join(CLAUDE, "projects", "d--work-repo");
fs.mkdirSync(proj, { recursive: true });
const at = new Date().toISOString();
fs.writeFileSync(
  path.join(proj, `${sid}.jsonl`),
  [
    {
      type: "user",
      timestamp: at,
      cwd: path.join(ROOT, "repo"),
      message: { role: "user", content: "make the report" },
    },
    {
      type: "assistant",
      timestamp: at,
      message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: page } }] },
    },
  ]
    .map((r) => JSON.stringify(r))
    .join("\n") + "\n",
);

const { register } = await import("../../src/server/routes/page.mjs");

/** @type {Map<string, (c: object) => unknown>} */
const routes = new Map();
const router = {
  get: (/** @type {string | RegExp} */ p, /** @type {(c: object) => unknown} */ h) => routes.set(String(p), h),
  post: () => {},
};
register(/** @type {never} */ (router), { token: { value: "t" } });
const view = [...routes.entries()].find(([k]) => k.includes("ver"))?.[1];

test("a page that cannot be read answers 404 (or ends the response) instead of crashing the server", async () => {
  assert.ok(view, "the /ver route is registered");
  /** @type {{ status: number | null, destroyed: boolean }} */
  const seen = { status: null, destroyed: false };
  const res = Object.assign(
    new Writable({
      write(_chunk, _enc, done) {
        done();
      },
    }),
    {
      headersSent: false,
      /** @param {number} status */
      writeHead(status) {
        seen.status = status;
        this.headersSent = true;
        return this;
      },
    },
  );
  res.on("close", () => {
    seen.destroyed = true;
  });
  const done = new Promise((resolve) => {
    const ctx = {
      url: new URL(`http://127.0.0.1/ver/${encodeURI(page.replace(/\\/g, "/"))}`),
      res,
      /** @param {number} status */
      send(status) {
        seen.status = status;
        resolve(undefined);
      },
    };
    res.on("close", () => resolve(undefined));
    view?.(ctx);
  });
  await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
  assert.ok(seen.status === 404 || seen.destroyed, `answered ${seen.status}, destroyed ${seen.destroyed}`);
});

test("a malformed percent sequence in /ver is a 404, not a server error", () => {
  /** @type {number | null} */
  let status = null;
  view?.({
    url: new URL("http://127.0.0.1/ver/%E0%A4%A"),
    res: {},
    send: (/** @type {number} */ s) => {
      status = s;
    },
  });
  assert.equal(status, 404);
});
