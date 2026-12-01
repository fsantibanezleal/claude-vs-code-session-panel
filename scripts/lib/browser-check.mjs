/**
 * Front-end gate used by the smoke run: loads a page in a headless Chromium browser (Edge or Chrome, or the one in
 * PANEL_BROWSER) and drives it through the DevTools protocol with Node's built-in WebSocket (no dependency).
 *
 *   loadInBrowser(url, { exe, profileDir, evaluate, settleMs })  ->  { problems, facts }
 *     problems.exceptions  uncaught exceptions of the page (module load errors included)
 *     problems.console     console.error / console.assert calls and browser log errors
 *     problems.failed      requests that failed to load (not cancelled)
 *     problems.http        responses with status 400 or more
 *     facts                the value of `evaluate` (a JS expression) after the page settled
 *
 * The browser runs with a throwaway profile folder and is closed before returning: Browser.close, then every process
 * whose command line carries that unique profile path is stopped (a managed Edge, for example under Intune app
 * management, keeps running after Browser.close, and the launcher PID is not the browser). Chrome is preferred for
 * that reason; Edge is the fallback.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * The details of an uncaught exception in a DevTools event.
 * @typedef {{ url?: string, lineNumber?: number, text?: string, exception?: { description?: string } }} ExceptionDetails
 */

/**
 * The params of a DevTools protocol event; which fields are set depends on the event.
 * @typedef {object} CdpEvent
 * @property {ExceptionDetails} [exceptionDetails] Runtime.exceptionThrown
 * @property {string} [type] Runtime.consoleAPICalled: error, assert, log...
 * @property {{ value?: unknown, description?: string }[]} [args] Runtime.consoleAPICalled
 * @property {{ level?: string, source?: string, text?: string, url?: string }} [entry] Log.entryAdded
 * @property {string} [requestId] Network events
 * @property {{ url: string }} [request] Network.requestWillBeSent
 * @property {boolean} [canceled] Network.loadingFailed
 * @property {string} [errorText] Network.loadingFailed
 * @property {{ status: number, url: string }} [response] Network.responseReceived
 */

/**
 * The result of a DevTools command; Runtime.evaluate puts its value in result.value.
 * @typedef {{ result?: { value?: unknown }, [key: string]: unknown }} CdpReply
 */

/**
 * A DevTools protocol session over a WebSocket.
 * @typedef {object} CdpSession
 * @property {(method: string, params?: Record<string, unknown>) => Promise<CdpReply>} send
 * @property {(method: string, fn: (params: CdpEvent) => void) => void} on
 * @property {(method: string, ms: number) => Promise<CdpEvent>} once resolves with the first such event, or rejects after `ms`
 * @property {() => void} close
 */

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** First Chromium-based browser found: PANEL_BROWSER, then Chrome, then Edge (per-machine and per-user installs). */
/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function findBrowser(env = process.env) {
  const candidates = [
    env.PANEL_BROWSER,
    env.ProgramFiles && path.join(env.ProgramFiles, "Google", "Chrome", "Application", "chrome.exe"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
    env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
    env.ProgramFiles && path.join(env.ProgramFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
  ].filter(/** @param {string | undefined} p @returns {p is string} */ (p) => !!p);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

/**
 * @param {string} wsUrl
 * @returns {Promise<CdpSession>}
 */
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 0;
    /** @type {Map<number, { resolve: (reply: CdpReply) => void, reject: (e: Error) => void }>} */
    const pending = new Map();
    /** @type {Map<string, ((params: CdpEvent) => void)[]>} */
    const handlers = new Map();
    /** @type {CdpSession["on"]} */
    const on = (method, fn) => handlers.set(method, [...(handlers.get(method) ?? []), fn]);
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id) {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message));
        else p.resolve(m.result);
        return;
      }
      for (const fn of handlers.get(m.method) ?? []) fn(m.params);
    };
    ws.onerror = () => reject(new Error(`DevTools connection failed: ${wsUrl}`));
    ws.onopen = () =>
      resolve({
        send: (method, params = {}) =>
          /** @type {Promise<CdpReply>} */ (
            new Promise((res, rej) => {
              const id = ++nextId;
              pending.set(id, { resolve: res, reject: rej });
              ws.send(JSON.stringify({ id, method, params }));
            })
          ),
        on,
        once: (method, ms) =>
          /** @type {Promise<CdpEvent>} */ (
            new Promise((res, rej) => {
              const timer = setTimeout(() => rej(new Error(`timeout waiting for ${method}`)), ms);
              on(method, (p) => {
                clearTimeout(timer);
                res(p);
              });
            })
          ),
        close: () => ws.close(),
      });
  });
}

/**
 * Stops every process whose command line contains `profileDir` (only this run uses that path); Windows only.
 * @param {string} profileDir
 */
function stopByProfile(profileDir) {
  if (process.platform !== "win32") return;
  const needle = profileDir.replace(/'/g, "''");
  // Processes that already exited but are still held open by another component (endpoint protection, app management)
  // cannot be stopped and are skipped: only live ones are stopped.
  const script = `$n = '${needle}'; for ($i = 0; $i -lt 10; $i++) { $l = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($n) } | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } | Where-Object { -not $_.HasExited }); if (-not $l.Count) { break }; $l | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 300 }`;
  spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    stdio: "ignore",
    windowsHide: true,
    timeout: 20_000,
  });
}

const describe = (/** @type {ExceptionDetails | undefined} */ d) => {
  const where = d?.url ? ` (${d.url.replace(/^https?:\/\/[^/]+/, "")}:${(d.lineNumber ?? 0) + 1})` : "";
  return `${d?.exception?.description ?? d?.text ?? "exception"}${where}`.split("\n")[0];
};

/**
 * Loads `url` in a throwaway headless browser and reports what went wrong on the page.
 * @param {string} url
 * @param {{ exe: string, profileDir: string, evaluate?: string, settleMs?: number, timeoutMs?: number }} opts
 * @returns {Promise<{ problems: { exceptions: string[], console: string[], failed: string[], http: string[] }, facts: unknown }>}
 */
export async function loadInBrowser(url, { exe, profileDir, evaluate = "null", settleMs = 6000, timeoutMs = 30_000 }) {
  fs.mkdirSync(profileDir, { recursive: true });
  const proc = spawn(
    exe,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      "--mute-audio",
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true },
  );
  /** @type {{ port: string, browserPath: string } | null} */
  let browser = null;
  try {
    const portFile = path.join(profileDir, "DevToolsActivePort");
    const until = Date.now() + timeoutMs;
    while (!fs.existsSync(portFile) && Date.now() < until && proc.exitCode === null) await sleep(100);
    if (!fs.existsSync(portFile)) throw new Error("the browser did not open its DevTools port");
    await sleep(100); // the file is written in two steps
    const [port, browserPath] = fs.readFileSync(portFile, "utf8").split(/\r?\n/);
    const targets = /** @type {Array<{ type: string, webSocketDebuggerUrl: string }>} */ (
      await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    );
    const target = targets.find((t) => t.type === "page");
    if (!target) throw new Error("no page target in the browser");
    browser = { port, browserPath };
    const page = await connect(target.webSocketDebuggerUrl);
    /** @type {{ exceptions: string[], console: string[], failed: string[], http: string[] }} */
    const problems = { exceptions: [], console: [], failed: [], http: [] };
    /** @type {Map<string, string>} */
    const urls = new Map();
    page.on("Runtime.exceptionThrown", (p) => problems.exceptions.push(describe(p.exceptionDetails)));
    page.on("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error" || p.type === "assert")
        problems.console.push((p.args ?? []).map((a) => a.value ?? a.description ?? "").join(" "));
    });
    page.on("Log.entryAdded", (p) => {
      if (p.entry?.level === "error")
        problems.console.push(`${p.entry.source}: ${p.entry.text} ${p.entry.url ?? ""}`.trim());
    });
    page.on("Network.requestWillBeSent", (p) => urls.set(p.requestId ?? "", p.request?.url ?? ""));
    page.on("Network.loadingFailed", (p) => {
      if (!p.canceled) problems.failed.push(`${p.errorText} ${urls.get(p.requestId ?? "") ?? ""}`.trim());
    });
    page.on("Network.responseReceived", (p) => {
      if (p.response && p.response.status >= 400) problems.http.push(`${p.response.status} ${p.response.url}`);
    });
    for (const domain of ["Runtime", "Log", "Network", "Page"]) await page.send(`${domain}.enable`);
    const loaded = page.once("Page.loadEventFired", timeoutMs);
    await page.send("Page.navigate", { url });
    await loaded;
    await sleep(settleMs);
    const r = await page.send("Runtime.evaluate", { expression: evaluate, returnByValue: true, awaitPromise: true });
    page.close();
    return { problems, facts: r?.result?.value ?? null };
  } finally {
    if (browser) {
      try {
        const b = await connect(`ws://127.0.0.1:${browser.port}${browser.browserPath}`);
        await b.send("Browser.close").catch(() => {});
        b.close();
      } catch {
        /* the browser is going away anyway */
      }
    }
    const until = Date.now() + 5000;
    while (proc.exitCode === null && proc.signalCode === null && Date.now() < until) await sleep(100);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    stopByProfile(profileDir);
  }
}
