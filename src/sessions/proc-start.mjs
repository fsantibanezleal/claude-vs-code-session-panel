/**
 * Process creation time check for the live registry. Windows reuses PIDs, so `process.kill(pid, 0)` alone reads a
 * dead session as alive while another process holds its PID. Claude Code writes `procStart` (the creation time as a
 * Windows FILETIME) in each registry file; this compares it with the running process's creation time.
 *
 * The check is synchronous for callers and never waits for PowerShell: `verdict` answers from a cache and, for a pair it
 * does not know yet (or whose answer is older than the ttl), schedules one batched background query. Until an answer is
 * in, and whenever the query fails, the verdict is true, which is the plain PID check. An answer older than the ttl is
 * still used while its refresh runs, so a session does not flicker alive every few minutes.
 */
import { execFile } from "node:child_process";

const TTL_MS = 5 * 60_000;
const QUERY_TIMEOUT_MS = 15_000;

/**
 * Creation time (FILETIME, as a string: it is beyond 2^53) of each running process among `pids`.
 * @param {number[]} pids
 * @returns {Promise<Map<number, string>>} a pid with no process is absent
 */
export function queryProcStarts(pids) {
  const list = pids.filter((p) => Number.isInteger(p) && p > 0);
  if (!list.length) return Promise.resolve(new Map());
  const script = `Get-Process -Id ${list.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { try { "{0} {1}" -f $_.Id, $_.StartTime.ToFileTimeUtc() } catch {} }`;
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: QUERY_TIMEOUT_MS, encoding: "utf8" },
      (err, stdout) => {
        if (err) return reject(err);
        /** @type {Map<number, string>} */
        const out = new Map();
        for (const line of stdout.split(/\r?\n/)) {
          const m = /^(\d+) (\d+)$/.exec(line.trim());
          if (m) out.set(Number(m[1]), /** @type {string} */ (m[2]));
        }
        resolve(out);
      },
    );
  });
}

/**
 * @param {{ query?: (pids: number[]) => Promise<Map<number, string>>, now?: () => number, ttlMs?: number, enabled?: boolean }} [opts]
 */
export function createProcStartCheck({
  query = queryProcStarts,
  now = Date.now,
  ttlMs = TTL_MS,
  enabled = process.platform === "win32",
} = {}) {
  /**
   * pid -> when it was asked, for which registry procStart, and what came back (null: no process; undefined: the query
   * failed, so unknown). An answer only judges the procStart it was asked for: a registry file rewritten by a new
   * process that got the same pid carries another procStart and is asked again, never judged by the old answer.
   * @type {Map<number, { at: number, for: string, start: string | null | undefined }>}
   */
  const known = new Map();
  /** pid -> the procStart to check it against. @type {Map<number, string>} */
  const wanted = new Map();
  /** @type {Promise<void> | null} */
  let inFlight = null;

  async function drain() {
    await Promise.resolve(); // let the caller's synchronous loop add every pid first: one batch
    while (wanted.size) {
      const batch = [...wanted];
      wanted.clear();
      /** @type {Map<number, string> | null} */
      let found = null;
      try {
        found = await query(batch.map(([p]) => p));
      } catch {}
      const at = now();
      for (const [p, ps] of batch) known.set(p, { at, for: ps, start: found ? (found.get(p) ?? null) : undefined });
    }
    inFlight = null;
  }

  /** @param {number} pid @param {string} procStart */
  function ask(pid, procStart) {
    wanted.set(pid, procStart);
    if (!inFlight) inFlight = drain();
  }

  return {
    /**
     * False when the process now holding `pid` was created at another time than `procStart`, or when there is none.
     * @param {number | undefined} pid
     * @param {string | undefined} procStart
     */
    verdict(pid, procStart) {
      if (!enabled || !pid || !procStart) return true;
      const k = known.get(pid);
      const mine = k && k.for === procStart ? k : null;
      if (!mine || now() - mine.at >= ttlMs) ask(pid, procStart);
      if (!mine || mine.start === undefined) return true;
      return mine.start === procStart;
    },
    /** Resolves when no background query is running (for tests). */
    async settled() {
      while (inFlight) await inFlight;
    },
  };
}

export const procStartCheck = createProcStartCheck();
