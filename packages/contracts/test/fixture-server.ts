/**
 * The real panel server on an isolated, generated fixture, for the contract tests. Same isolation as scripts/smoke.mjs:
 * CLAUDE_CONFIG_DIR, PANEL_CONFIG (a file that does not exist), PANEL_DATA_DIR and TEMP/TMP point into one temporary
 * folder; every inherited PANEL_* variable is dropped; the scribe, the keyboard, GitHub and the projects git history are
 * off, so nothing drives VS Code, calls a model or reaches the network. The fixture is one live VS Code session with a
 * two-turn transcript (the same one the smoke gate builds). Extra switches go in `extraEnv` (a second server with the
 * Jefe or the phone access on, for example).
 */
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export interface FixtureReply {
  status: number;
  type: string;
  text: string;
  json: unknown;
  headers: http.IncomingHttpHeaders;
}
export interface RequestOpts {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: Buffer;
  host?: string;
}
export interface FixtureServer {
  port: number;
  token: string;
  sid: string;
  tmp: string;
  workDir: string;
  claudeHome: string;
  dataDir: string;
  /** A request to the server; a POST carries the write token unless `headers` overrides it. */
  request(url: string, opts?: RequestOpts): Promise<FixtureReply>;
  stop(): Promise<void>;
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

function writeFixture(claudeHome: string, workDir: string, sid: string): void {
  fs.mkdirSync(path.join(claudeHome, "sessions"), { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  const now = Date.now();
  // pid = this process, so the server sees a live session (the live registry checks the pid).
  fs.writeFileSync(
    path.join(claudeHome, "sessions", `${process.pid}.json`),
    JSON.stringify({
      pid: process.pid,
      sessionId: sid,
      cwd: workDir,
      startedAt: now - 120_000,
      kind: "interactive",
      entrypoint: "claude-vscode",
      name: "Contract session",
      status: "idle",
      statusUpdatedAt: now,
      updatedAt: now,
    }),
  );
  const slug = path.resolve(workDir).replace(/[^A-Za-z0-9]/g, "-");
  const dir = path.join(claudeHome, "projects", slug);
  fs.mkdirSync(dir, { recursive: true });
  const at = (agoMs: number) => new Date(now - agoMs).toISOString();
  const base = { sessionId: sid, cwd: workDir, isSidechain: false };
  const lines = [
    {
      ...base,
      type: "user",
      uuid: crypto.randomUUID(),
      timestamp: at(90_000),
      message: { role: "user", content: "Contract check: describe the contract repository" },
    },
    {
      ...base,
      type: "assistant",
      uuid: crypto.randomUUID(),
      timestamp: at(80_000),
      message: {
        role: "assistant",
        model: "claude-contract",
        content: [{ type: "text", text: "The contract repository holds one README file." }],
        usage: { input_tokens: 12, output_tokens: 9, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
  ];
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
}

function isolatedEnv(
  tmp: string,
  claudeHome: string,
  dataDir: string,
  workRoot: string,
  extra: Record<string, string>,
) {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^PANEL_/i.test(k) || /^(ADO_ORG_URL|CLAUDE_CONFIG_DIR|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/i.test(k)) continue;
    env[k] = v;
  }
  return Object.assign(env, {
    CLAUDE_CONFIG_DIR: claudeHome,
    PANEL_CONFIG: path.join(tmp, "no-config.json"),
    PANEL_DATA_DIR: dataDir,
    PANEL_WORKSPACE_ROOTS: workRoot,
    PANEL_SCRIBE: "0",
    // The CLI the panel runs for panel-owned sessions and asks for its version at start: node, never the real claude.
    PANEL_CLAUDE_EXE: process.execPath,
    PANEL_KEYBOARD: "0",
    PANEL_GITHUB: "0",
    PANEL_PROJECTS_GIT: "0",
    TEMP: tmp,
    TMP: tmp,
    ...extra,
  });
}

/** Starts the server and waits for /health; resolves with a handle whose `stop()` ends only that child process. */
export async function startFixtureServer(extraEnv: Record<string, string> = {}): Promise<FixtureServer> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "panel-contracts-"));
  const claudeHome = path.join(tmp, "claude");
  const dataDir = path.join(tmp, "data");
  const workRoot = path.join(tmp, "work");
  const workDir = path.join(workRoot, "contract-repo");
  const sid = crypto.randomUUID();
  writeFixture(claudeHome, workDir, sid);
  const port = await freePort();
  const child: ChildProcess = spawn(
    process.execPath,
    [path.join(ROOT, "src", "server", "main.mjs"), "--port", String(port)],
    {
      cwd: ROOT,
      env: isolatedEnv(tmp, claudeHome, dataDir, workRoot, extraEnv) as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  let stderr = "";
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", (d) => {
    stderr = (stderr + d).slice(-4000);
  });

  const request = (url: string, opts: RequestOpts = {}): Promise<FixtureReply> =>
    new Promise((resolve, reject) => {
      const method = opts.method ?? "GET";
      const payload = opts.rawBody ?? (opts.body === undefined ? null : Buffer.from(JSON.stringify(opts.body)));
      const headers: Record<string, string> = {
        host: opts.host ?? `127.0.0.1:${port}`,
        ...(payload && !opts.rawBody ? { "content-type": "application/json" } : {}),
        ...(method === "POST" && !("x-monitor-token" in (opts.headers ?? {}))
          ? { "x-monitor-token": handle.token }
          : {}),
        ...opts.headers,
      };
      const req = http.request({ host: "127.0.0.1", port, method, path: url, headers, timeout: 60_000 }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* not JSON */
          }
          resolve({
            status: res.statusCode ?? 0,
            type: String(res.headers["content-type"] ?? ""),
            text,
            json,
            headers: res.headers,
          });
        });
      });
      req.on("timeout", () => req.destroy(new Error(`timeout ${method} ${url}`)));
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });

  const handle: FixtureServer = {
    port,
    token: "",
    sid,
    tmp,
    workDir,
    claudeHome,
    dataDir,
    request,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        const until = Date.now() + 5000;
        while (child.exitCode === null && child.signalCode === null && Date.now() < until)
          await new Promise((r) => setTimeout(r, 100));
      }
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        /* a later run of the smoke gate sweeps panel-* folders; ours is under the temp folder of the run */
      }
    },
  };

  const until = Date.now() + 20_000;
  let healthy = false;
  while (Date.now() < until && child.exitCode === null) {
    try {
      const r = await request("/health");
      if (r.status === 200 && r.text === "ok") {
        healthy = true;
        break;
      }
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!healthy) {
    await handle.stop();
    throw new Error(`the panel server did not answer /health (exit ${child.exitCode}); stderr: ${stderr.trim()}`);
  }
  const page = await request("/");
  const token = /<meta name="monitor-token" content="([0-9a-f]{48})">/.exec(page.text)?.[1];
  if (!token) {
    await handle.stop();
    throw new Error("the panel page carried no monitor token");
  }
  handle.token = token;
  return handle;
}
