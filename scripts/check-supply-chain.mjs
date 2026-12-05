#!/usr/bin/env node
/**
 * Supply-chain policy check: the 16 rules (R1 to R16) of the suite's dependency policy, enforced by this one script.
 *
 *   node scripts/check-supply-chain.mjs --check <R1..R16 | R3,R9 | all> [--json] [--local] [--root <dir>]
 *
 *   exit 0  every rule passed, was waived or was skipped (a check that needs the GitHub API says so)
 *   exit 1  at least one rule failed (one line per finding: rule, status, file:line, message)
 *   exit 2  a prerequisite is missing (no network for npm audit, an unknown rule): never reported as a pass
 *
 * `--local` leaves out the checks that need the registry or run npm (audit, signatures, release age, lockfile drift,
 * SBOM count); `npm run check:supply` uses it so `npm run verify` works offline, CI runs the full `--check all`.
 * Waivers live in deps-policy.json (rule, id, owner, reason, expires); an expired or incomplete waiver fails (R7) and
 * never waives. The rules, their thresholds and the reasons are in docs/dependencies.md and docs/scripts.md.
 *
 * One script with parameters: there is never one per rule or per release. The tests (test/scripts) build fixture
 * repositories and replace the commands it runs with a fake, so every rule is proven to pass and to fail.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {Record<string, unknown>} Json */
/** @typedef {"pass" | "fail" | "waived" | "skip" | "prereq"} Status */
/** @typedef {{ rule: string, status: Status, message: string, file?: string, line?: number }} Result */
/** @typedef {{ status: number | null, stdout: string, stderr: string }} RunResult */
/** @typedef {{ cwd?: string, env?: Record<string, string | undefined> }} RunOpts */
/** The command runner: a logical tool name ("npm" or "gh") and its arguments. @typedef {(tool: string, args: string[], opts?: RunOpts) => RunResult} Runner */
/** @typedef {{ root: string, rules?: string[], local?: boolean, now?: Date, env?: Record<string, string | undefined>, run?: Runner }} Options */

/** The rules: id and title. */
export const RULES = [
  { id: "R1", title: "Zero-dependency default: a runtime dependency is documented in docs/dependencies.md" },
  { id: "R2", title: "Add-a-dependency gate: allowed licences and recorded transitive count" },
  { id: "R3", title: "Exact pins: no range, URL, git or file spec; engines floor of the built-ins in use" },
  { id: "R4", title: "Lockfile integrity: integrity, registry host, no git or file source, npm ci only" },
  { id: "R5", title: "No install-time code: .npmrc ignore-scripts and an allowlist of install scripts" },
  { id: "R6", title: "Cooldown: min-release-age and Dependabot cooldown of at least 7 days" },
  { id: "R7", title: "Audit gate: npm audit levels, CI steps and unexpired waivers" },
  { id: "R8", title: "Signatures and provenance: npm audit signatures" },
  { id: "R9", title: "Actions pinned by commit SHA, least-privilege tokens, no script injection" },
  { id: "R10", title: "Update cadence: Dependabot weekly and the Node end-of-life window" },
  { id: "R11", title: "Release pipeline: trusted publishing, a protected environment, no stored npm token" },
  { id: "R12", title: "SBOM: a CycloneDX job whose component count equals the lockfile" },
  { id: "R13", title: "Vulnerability scanning beyond npm audit: OSV-Scanner or a recorded reason" },
  { id: "R14", title: "Non-npm tools pinned by exact version and verified by Authenticode signature" },
  { id: "R15", title: "Executables and server surface: no shell, no bare names, stream errors, uncaughtException" },
  { id: "R16", title: "Repository hygiene: SECURITY.md, CODEOWNERS, branch protection" },
];

const LICENSES = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC"]);
const REGISTRY = "https://registry.npmjs.org/";
/** Lowest Node version where a built-in is usable without a flag (dependency-security D2-F10). */
const BUILTIN_FLOORS = { "node:sqlite": [22, 13, 0] };
/** Node release schedule (nodejs/Release schedule.json, read 2026-12-02): end of life, and the start of Active LTS. */
const NODE_LINES = /** @type {Record<number, { eol: string, lts?: string }>} */ ({
  20: { eol: "2026-04-30", lts: "2023-10-24" },
  22: { eol: "2027-04-30", lts: "2024-10-29" },
  24: { eol: "2028-04-30", lts: "2025-10-28" },
  25: { eol: "2026-06-01" },
  26: { eol: "2029-04-30", lts: "2026-10-28" },
});
const DAY = 86_400_000;
const REQUIRED_OWNERS = ["package.json", "package-lock.json", ".github/", ".npmrc"];
const NETWORK_RE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|getaddrinfo|audit endpoint|fetch failed|network/i;

/** @param {unknown} v @returns {v is Json} */
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** @param {unknown} v */
const obj = (v) => (isObj(v) ? v : /** @type {Json} */ ({}));
/** @param {unknown} v */
const strOf = (v) => (typeof v === "string" ? v : "");
/** 1-based line of the first occurrence of `needle` in `text` (undefined when absent). @param {string} text @param {string} needle */
const lineOf = (text, needle) => {
  const i = text.indexOf(needle);
  return i < 0 ? undefined : text.slice(0, i).split("\n").length;
};

/** The default runner: npm through the node that runs this script, gh by name. @type {Runner} */
function defaultRun(tool, args, opts = {}) {
  let cmd = tool;
  let argv = args;
  if (tool === "npm") {
    const cli = [
      process.env.npm_execpath ?? "",
      path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
      path.join(path.dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    ].find((c) => /npm-cli\.js$/.test(c) && fs.existsSync(c));
    if (cli) {
      cmd = process.execPath;
      argv = [cli, ...args];
    }
  }
  const r = spawnSync(cmd, argv, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    shell: tool === "npm" && cmd === "npm" && process.platform === "win32", // npm.cmd only when npm-cli.js was not found
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: `${r.stderr ?? ""}${r.error ? String(r.error) : ""}` };
}

/**
 * Runs the checks of the chosen rules over a repository folder.
 * @param {Options} opts
 * @returns {{ results: Result[], exit: 0 | 1 | 2 }}
 */
export function runChecks(opts) {
  const root = path.resolve(opts.root);
  const now = opts.now ?? new Date();
  const env = opts.env ?? process.env;
  const run = opts.run ?? defaultRun;
  const local = opts.local ?? false;
  const wanted = opts.rules?.length ? opts.rules : ["all"];
  const ids = wanted.includes("all") ? RULES.map((r) => r.id) : wanted;
  for (const id of ids) if (!RULES.some((r) => r.id === id)) throw new Error(`unknown rule ${id}`);

  /** @type {Result[]} */
  const results = [];
  const read = (/** @type {string} */ f) => {
    try {
      return fs.readFileSync(path.join(root, f), "utf8");
    } catch {
      return null;
    }
  };
  const readJson = (/** @type {string} */ f) => {
    const t = read(f);
    if (t === null) return null;
    try {
      return /** @type {unknown} */ (JSON.parse(t));
    } catch {
      return null;
    }
  };

  // ---- policy, waivers
  const policy = obj(readJson("deps-policy.json"));
  const today = now.getTime();
  /** @param {unknown} w @returns {string | null} the reason a waiver is invalid, or null */
  const waiverProblem = (w) => {
    const x = obj(w);
    if (!/^R\d+$/.test(strOf(x.rule))) return "rule is missing";
    if (!strOf(x.id)) return "id is missing";
    if (!strOf(x.owner).trim()) return "owner is missing";
    if (!strOf(x.reason).trim()) return "reason is missing";
    const exp = strOf(x.expires);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) return "expires (YYYY-MM-DD) is missing";
    if (new Date(`${exp}T23:59:59Z`).getTime() < today) return `expired on ${exp}`;
    return null;
  };
  const waivers = (Array.isArray(policy.waivers) ? policy.waivers : [])
    .filter((w) => waiverProblem(w) === null)
    .map(obj);

  /**
   * Records a finding; a failure with a valid waiver for (rule, id) becomes "waived".
   * @param {string} rule @param {Status} status @param {string} message
   * @param {{ file?: string, line?: number, id?: string }} [at]
   */
  const add = (rule, status, message, at = {}) => {
    let st = status;
    let msg = message;
    if (st === "fail" && at.id) {
      const w = waivers.find((x) => x.rule === rule && x.id === at.id);
      if (w) {
        st = "waived";
        msg = `${message} (waived by ${strOf(w.owner)} until ${strOf(w.expires)}: ${strOf(w.reason)})`;
      }
    }
    /** @type {Result} */
    const r = { rule, status: st, message: msg };
    if (at.file) r.file = at.file;
    if (at.line) r.line = at.line;
    results.push(r);
  };
  /** The rule passes when it has no failure of its own: call after the checks. @param {string} rule @param {string} message */
  const passIfClean = (rule, message) => {
    if (!results.some((r) => r.rule === rule && (r.status === "fail" || r.status === "prereq")))
      add(rule, "pass", message);
  };
  /** @param {string} rule @param {string} what */
  const skipLocal = (rule, what) => add(rule, "skip", `${what}: skipped (--local; CI runs it)`);

  // ---- shared reads
  /** Manifests: root plus every workspace member. @type {{ file: string, text: string, json: Json }[]} */
  const manifests = [];
  const rootText = read("package.json");
  if (rootText !== null) {
    const json = obj(readJson("package.json"));
    manifests.push({ file: "package.json", text: rootText, json });
    const globs = Array.isArray(json.workspaces) ? json.workspaces.map(strOf) : [];
    for (const g of globs) {
      const base = g.replace(/\/\*$/, "");
      /** @type {fs.Dirent[]} */
      let entries = [];
      try {
        entries = fs.readdirSync(path.join(root, base), { withFileTypes: true }).filter((e) => e.isDirectory());
      } catch {
        // the glob matches nothing yet
      }
      for (const e of entries) {
        const f = `${base}/${e.name}/package.json`;
        const t = read(f);
        if (t !== null) manifests.push({ file: f, text: t, json: obj(readJson(f)) });
      }
    }
  }
  const lock = obj(readJson("package-lock.json"));
  const lockText = read("package-lock.json");
  /** Registry entries of the lockfile (workspace members and links are not third-party packages). */
  const lockEntries = Object.entries(obj(lock.packages))
    .filter(([key, e]) => key !== "" && !obj(e).link && /(^|\/)node_modules\//.test(key))
    .map(([key, e]) => {
      const x = obj(e);
      const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
      return { key, name, version: strOf(x.version), x, id: `${name}@${strOf(x.version)}` };
    });
  const npmrcText = read(".npmrc");
  /** @type {Record<string, string>} */
  const npmrc = {};
  for (const l of (npmrcText ?? "").split(/\r?\n/)) {
    const m = /^\s*([\w@:/.-]+)\s*=\s*(.*?)\s*$/.exec(l);
    if (m && !/^[#;]/.test(l.trim())) npmrc[m[1] ?? ""] = m[2] ?? "";
  }
  /** @type {{ file: string, text: string, lines: string[] }[]} */
  const workflows = [];
  try {
    for (const f of fs.readdirSync(path.join(root, ".github", "workflows")).sort()) {
      if (!/\.ya?ml$/.test(f)) continue;
      const file = `.github/workflows/${f}`;
      const text = (read(file) ?? "").replace(/^﻿/, "");
      workflows.push({ file, text, lines: text.split(/\r?\n/) });
    }
  } catch {
    // no workflows folder
  }
  const dependenciesDoc = read("docs/dependencies.md");
  const sourceFiles = () => {
    /** @type {{ file: string, text: string }[]} */
    const out = [];
    const roots = ["src"];
    for (const m of manifests.slice(1)) roots.push(`${path.posix.dirname(m.file)}/src`);
    /** @param {string} dir */
    const walk = (dir) => {
      /** @type {fs.Dirent[]} */
      let entries = [];
      try {
        entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const f = `${dir}/${e.name}`;
        if (e.isDirectory()) {
          if (e.name !== "node_modules" && f !== "src/web") walk(f);
        } else if (/\.(mjs|cjs|js|ts|mts|cts)$/.test(e.name) && !f.startsWith("apps/web/")) {
          out.push({ file: f, text: read(f) ?? "" });
        }
      }
    };
    for (const r of new Set(roots)) walk(r);
    return out;
  };
  /** The set of non-comment run lines of every workflow. */
  const runText = workflows.map((w) => w.text).join("\n");

  /** @param {unknown} v */
  const isExact = (v) => typeof v === "string" && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(v);
  /** @param {string} s @returns {boolean} whether an SPDX expression is allowed */
  const licenseOk = (s) =>
    s
      .replace(/[()]/g, "")
      .split(/\s+OR\s+/)
      .some((alt) => alt.split(/\s+AND\s+/).every((l) => LICENSES.has(l.trim())));

  /** Reads `npm audit --json` style output: parsed object, or null. @param {string} s */
  const parseJson = (s) => {
    try {
      return /** @type {unknown} */ (JSON.parse(s));
    } catch {
      return null;
    }
  };
  /** @param {RunResult} r */
  const isNetwork = (r) => NETWORK_RE.test(`${r.stdout}\n${r.stderr}`);
  /** @param {RunResult} r */
  const firstLines = (r) =>
    `${r.stderr}\n${r.stdout}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(" | ");

  // ---------------------------------------------------------------------------------------------------------- rules
  /** @type {Record<string, () => void>} */
  const checks = {
    R1() {
      const doc = dependenciesDoc ?? "";
      let n = 0;
      for (const m of manifests) {
        for (const name of Object.keys(obj(m.json.dependencies))) {
          n++;
          if (!doc.includes(`\`${name}\``))
            add("R1", "fail", `runtime dependency ${name} is not documented in docs/dependencies.md`, {
              file: m.file,
              line: lineOf(m.text, `"${name}"`),
              id: name,
            });
        }
      }
      if (dependenciesDoc === null && n > 0)
        add("R1", "fail", "docs/dependencies.md is missing", { file: "docs/dependencies.md" });
      passIfClean("R1", n === 0 ? "no runtime dependencies" : `${n} runtime dependencies, all documented`);
    },

    R2() {
      for (const e of lockEntries) {
        const lic = strOf(e.x.license);
        if (!lic)
          add("R2", "fail", `${e.id} has no license field in the lockfile`, {
            file: "package-lock.json",
            line: lineOf(lockText ?? "", `"${e.key}"`),
            id: e.id,
          });
        else if (!licenseOk(lic))
          add("R2", "fail", `${e.id} has licence ${lic}, outside the allow-list (${[...LICENSES].join(", ")})`, {
            file: "package-lock.json",
            line: lineOf(lockText ?? "", `"${e.key}"`),
            id: e.id,
          });
      }
      passIfClean("R2", `${lockEntries.length} packages in the lockfile, every licence allowed`);
    },

    R3() {
      for (const m of manifests) {
        for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
          for (const [name, spec] of Object.entries(obj(m.json[field]))) {
            if (!isExact(spec))
              add("R3", "fail", `${m.file}: ${field} ${name} "${strOf(spec)}" is not an exact version`, {
                file: m.file,
                line: lineOf(m.text, `"${name}"`),
                id: `${m.file}:${name}`,
              });
          }
        }
      }
      const rootJson = manifests[0]?.json ?? {};
      const engines = strOf(obj(rootJson.engines).node);
      const floor = /(\d+)\.(\d+)\.(\d+)/.exec(engines);
      const have = floor ? [Number(floor[1]), Number(floor[2]), Number(floor[3])] : null;
      const src = sourceFiles();
      for (const [mod, min] of Object.entries(BUILTIN_FLOORS)) {
        const user = src.find((s) => s.text.includes(`"${mod}"`) || s.text.includes(`'${mod}'`));
        if (!user) continue;
        const ok =
          have &&
          (have[0] ?? 0) * 1e6 + (have[1] ?? 0) * 1e3 + (have[2] ?? 0) >=
            (min[0] ?? 0) * 1e6 + (min[1] ?? 0) * 1e3 + (min[2] ?? 0);
        if (!ok)
          add(
            "R3",
            "fail",
            `${user.file} uses ${mod}, so engines.node must be >=${min.join(".")} (found "${engines || "none"}")`,
            {
              file: "package.json",
              line: lineOf(rootText ?? "", '"engines"'),
              id: `engines:${mod}`,
            },
          );
      }
      passIfClean("R3", `${manifests.length} manifest(s) pinned exactly, engines floor consistent`);
    },

    R4() {
      if (lockText === null) {
        add("R4", "fail", "package-lock.json is missing", { file: "package-lock.json" });
      } else {
        for (const e of lockEntries) {
          const at = { file: "package-lock.json", line: lineOf(lockText, `"${e.key}"`), id: e.id };
          const resolved = strOf(e.x.resolved);
          if (!resolved) add("R4", "fail", `${e.key} has no resolved URL`, at);
          else if (!resolved.startsWith(REGISTRY)) {
            const kind = /^(git|github:|ssh:|file:|link:)|\.git(#|$)/.test(resolved)
              ? "a git or file source"
              : `the host ${resolved.replace(/^(\w+:\/\/)?([^/]+).*$/, "$2")}`;
            add("R4", "fail", `${e.key} resolves from ${kind} (${resolved}), not ${REGISTRY}`, at);
          }
          if (!strOf(e.x.integrity)) add("R4", "fail", `${e.key} has no integrity hash`, at);
        }
      }
      // CI installs with npm ci only.
      for (const w of workflows) {
        w.lines.forEach((l, i) => {
          if (/^\s*(-\s+)?run:/.test(l) && /\bnpm (install|i|update|add)\b/.test(l) && !/--package-lock-only/.test(l))
            add("R4", "fail", `${w.file}: CI must install with npm ci only (found: ${l.trim()})`, {
              file: w.file,
              line: i + 1,
            });
        });
      }
      if (local) skipLocal("R4", "lockfile drift against npm install --package-lock-only");
      else if (lockText !== null) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "supply-drift-"));
        try {
          for (const m of manifests) {
            fs.mkdirSync(path.dirname(path.join(tmp, m.file)), { recursive: true });
            fs.writeFileSync(path.join(tmp, m.file), m.text);
          }
          fs.writeFileSync(path.join(tmp, "package-lock.json"), lockText);
          if (npmrcText !== null) fs.writeFileSync(path.join(tmp, ".npmrc"), npmrcText);
          const r = run("npm", ["install", "--package-lock-only", "--ignore-scripts"], { cwd: tmp });
          if (r.status !== 0 && isNetwork(r))
            add("R4", "prereq", `lockfile drift check needs the registry (network): ${firstLines(r)}`);
          else if (r.status !== 0)
            add("R4", "fail", `npm could not resolve the lockfile: ${firstLines(r)}`, { file: "package-lock.json" });
          else {
            const after = parseJson(fs.readFileSync(path.join(tmp, "package-lock.json"), "utf8"));
            if (JSON.stringify(after) !== JSON.stringify(lock))
              add("R4", "fail", "package-lock.json drift: npm install --package-lock-only would change it", {
                file: "package-lock.json",
              });
          }
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      }
      passIfClean("R4", `${lockEntries.length} lockfile entries, all from ${REGISTRY} with integrity`);
    },

    R5() {
      if (npmrcText === null) add("R5", "fail", ".npmrc is missing (ignore-scripts=true)", { file: ".npmrc" });
      else
        for (const key of ["ignore-scripts", "save-exact", "engine-strict"])
          if (npmrc[key] !== "true")
            add("R5", "fail", `.npmrc: ${key}=true is required (found ${npmrc[key] ?? "nothing"})`, {
              file: ".npmrc",
              line: lineOf(npmrcText, key),
            });
      const allow = Array.isArray(policy.installScriptAllowlist) ? policy.installScriptAllowlist.map(obj) : [];
      for (const e of lockEntries) {
        if (!e.x.hasInstallScript) continue;
        const a = allow.find((x) => x.package === e.name);
        const at = { file: "package-lock.json", line: lineOf(lockText ?? "", `"${e.key}"`), id: e.id };
        if (!a) add("R5", "fail", `${e.id} has an install script and is not allowlisted in deps-policy.json`, at);
        else if (!strOf(a.reason).trim())
          add("R5", "fail", `the install-script allowlist entry for ${e.name} has no reason`, {
            file: "deps-policy.json",
          });
      }
      passIfClean("R5", "ignore-scripts=true and no unlisted install script");
    },

    R6() {
      const age = Number(npmrc["min-release-age"]);
      if (!(age >= 7))
        add(
          "R6",
          "fail",
          `.npmrc: min-release-age=7 or more is required (found ${npmrc["min-release-age"] ?? "nothing"})`,
          { file: ".npmrc" },
        );
      const dep = read(".github/dependabot.yml");
      if (dep === null)
        add("R6", "fail", "dependabot.yml is missing, so no cooldown is set", { file: ".github/dependabot.yml" });
      else
        for (const b of dependabotBlocks(dep)) {
          const days = /cooldown:\s*\n(?:\s+[\w-]+:.*\n)*?\s+default-days:\s*(\d+)/.exec(`${b.text}\n`);
          if (!days || Number(days[1]) < 7)
            add("R6", "fail", `Dependabot ${b.ecosystem}: cooldown with default-days: 7 or more is required`, {
              file: ".github/dependabot.yml",
              line: b.line,
            });
        }
      if (local) skipLocal("R6", "age of the locked releases");
      else {
        /** @type {Map<string, Json | null>} */
        const times = new Map();
        for (const e of lockEntries) {
          if (!times.has(e.name)) {
            const r = run("npm", ["view", e.name, "time", "--json"]);
            if (r.status !== 0) {
              add("R6", isNetwork(r) ? "prereq" : "fail", `npm view ${e.name} failed: ${firstLines(r)}`, { id: e.id });
              times.set(e.name, null);
              continue;
            }
            times.set(e.name, obj(parseJson(r.stdout)));
          }
          const t = strOf(times.get(e.name)?.[e.version]);
          if (t && now.getTime() - new Date(t).getTime() < 7 * DAY)
            add("R6", "fail", `${e.id} was published ${t}, less than 7 days ago`, {
              file: "package-lock.json",
              line: lineOf(lockText ?? "", `"${e.key}"`),
              id: e.id,
            });
        }
      }
      passIfClean("R6", "min-release-age and Dependabot cooldown are 7 days or more");
    },

    R7() {
      if (policy.waivers === undefined && read("deps-policy.json") === null)
        add("R7", "fail", "deps-policy.json is missing", { file: "deps-policy.json" });
      (Array.isArray(policy.waivers) ? policy.waivers : []).forEach((w) => {
        const p = waiverProblem(w);
        if (p)
          add("R7", "fail", `waiver ${strOf(obj(w).id) || "(no id)"} in deps-policy.json: ${p}`, {
            file: "deps-policy.json",
            line: lineOf(read("deps-policy.json") ?? "", strOf(obj(w).id)),
          });
      });
      if (!["low", "moderate"].includes(npmrc["audit-level"] ?? ""))
        add(
          "R7",
          "fail",
          `.npmrc: audit-level=moderate (or low) is required (found ${npmrc["audit-level"] ?? "nothing"})`,
          { file: ".npmrc" },
        );
      if (workflows.length) {
        if (!/npm audit --omit=dev --audit-level=low/.test(runText))
          add("R7", "fail", "no workflow runs npm audit --omit=dev --audit-level=low", { file: ".github/workflows" });
        if (!/npm audit --audit-level=high/.test(runText))
          add("R7", "fail", "no workflow runs npm audit --audit-level=high", { file: ".github/workflows" });
        if (!/check-supply-chain\.mjs --check all/.test(runText))
          add("R7", "fail", "no workflow runs node scripts/check-supply-chain.mjs --check all", {
            file: ".github/workflows",
          });
      } else add("R7", "fail", "no CI workflow found", { file: ".github/workflows" });
      if (local) skipLocal("R7", "npm audit");
      else {
        /** @type {Set<string>} */
        const seen = new Set();
        for (const prod of [true, false]) {
          const args = prod ? ["audit", "--omit=dev", "--json"] : ["audit", "--json"];
          const r = run("npm", args);
          const out = obj(parseJson(r.stdout));
          if (!isObj(out.vulnerabilities)) {
            add(
              "R7",
              isNetwork(r) ? "prereq" : "fail",
              `npm ${args.slice(0, -1).join(" ")} gave no result${isNetwork(r) ? " (no network or registry)" : ""}: ${firstLines(r)}`,
            );
            continue;
          }
          for (const [name, v] of Object.entries(obj(out.vulnerabilities))) {
            const x = obj(v);
            const sev = strOf(x.severity);
            if (!prod && sev !== "high" && sev !== "critical") continue;
            const via = (Array.isArray(x.via) ? x.via : []).map(obj).filter((y) => strOf(y.url));
            const advIds = via.map((y) => strOf(y.url).split("/").pop() ?? name);
            for (const id of advIds.length ? advIds : [name]) {
              if (seen.has(id)) continue;
              seen.add(id);
              add("R7", "fail", `${id} in ${name} (${sev}) in ${prod ? "production" : "development"} dependencies`, {
                id,
              });
            }
          }
        }
      }
      passIfClean("R7", "audit gates configured, waivers valid");
    },

    R8() {
      if (!/npm audit signatures/.test(runText))
        add("R8", "fail", "no workflow runs npm audit signatures", { file: ".github/workflows" });
      if (local) skipLocal("R8", "npm audit signatures");
      else {
        const r = run("npm", ["audit", "signatures"]);
        if (r.status !== 0) add("R8", isNetwork(r) ? "prereq" : "fail", `npm audit signatures: ${firstLines(r)}`);
        const runtime = lockEntries.filter((e) => !e.x.dev && !e.x.optional);
        for (const e of runtime) {
          const v = run("npm", ["view", e.id, "dist.attestations", "--json"]);
          if (v.status !== 0)
            add("R8", isNetwork(v) ? "prereq" : "fail", `npm view ${e.id} dist.attestations failed: ${firstLines(v)}`, {
              id: e.id,
            });
          else if (!v.stdout.trim()) add("R8", "fail", `${e.id} carries no provenance attestation`, { id: e.id });
        }
      }
      passIfClean("R8", "signatures verified");
    },

    R9() {
      if (!workflows.length) add("R9", "pass", "no workflows");
      for (const w of workflows) {
        const { lines, file } = w;
        if (!/^permissions:/m.test(w.text))
          add("R9", "fail", `${file}: no top-level permissions block (contents: read)`, { file });
        else {
          const i = lines.findIndex((l) => /^permissions:/.test(l));
          if (/^permissions:\s*write-all/.test(lines[i] ?? ""))
            add("R9", "fail", `${file}: top-level permissions: write-all`, { file, line: i + 1 });
          for (let j = i + 1; j < lines.length && /^\s+\S|^\s*$/.test(lines[j] ?? "x"); j++)
            if (/^\s+[\w-]+:\s*write\b/.test(lines[j] ?? ""))
              add(
                "R9",
                "fail",
                `${file}: top-level permissions grant write (${(lines[j] ?? "").trim()}); declare it on the job that needs it`,
                { file, line: j + 1 },
              );
        }
        if (/^\s*pull_request_target\s*:/m.test(w.text) || /\bon:\s*\[?[^\n]*pull_request_target/.test(w.text))
          add("R9", "fail", `${file}: pull_request_target is not allowed`, {
            file,
            line: lines.findIndex((l) => l.includes("pull_request_target")) + 1,
          });
        lines.forEach((l, i) => {
          const m = /^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)["']?\s*(#\s*(\S.*))?$/.exec(l);
          if (m) {
            const ref = m[1] ?? "";
            const at = { file, line: i + 1 };
            if (ref.startsWith("./")) return;
            if (ref.startsWith("docker://")) {
              if (!/@sha256:[0-9a-f]{64}$/.test(ref)) add("R9", "fail", `${ref} is not pinned by a sha256 digest`, at);
              return;
            }
            if (!/^[^@\s]+@[0-9a-f]{40}$/.test(ref))
              add("R9", "fail", `${ref} is not pinned to a 40-character commit SHA`, at);
            else if (!m[3]) add("R9", "fail", `${ref} has no tag comment (# vX.Y.Z) after the SHA`, at);
            if (/^actions\/checkout@/.test(ref)) {
              const step = stepBlock(lines, i);
              if (!/persist-credentials:\s*false/.test(step))
                add("R9", "fail", `${ref}: checkout needs persist-credentials: false`, at);
            }
          }
          const r = /^(\s*)(-\s+)?run:\s*(.*)$/.exec(l);
          if (r) {
            const col = (r[1]?.length ?? 0) + (r[2]?.length ?? 0);
            let body = r[3] ?? "";
            const startLine = i;
            if (/^[|>][+-]?\d*\s*$/.test(body)) {
              body = "";
              for (let j = i + 1; j < lines.length; j++) {
                const t = lines[j] ?? "";
                if (t.trim() !== "" && t.length - t.trimStart().length <= col) break;
                body += `${t}\n`;
              }
            }
            const bad = /\$\{\{\s*(github\.event\.[^}]*|github\.head_ref[^}]*|inputs\.[^}]*)\}\}/.exec(body);
            if (bad)
              add(
                "R9",
                "fail",
                `${file}: untrusted expression \${{ ${(bad[1] ?? "").trim()} }} inside run (script injection); pass it through env`,
                { file, line: startLine + 1 },
              );
          }
        });
      }
      passIfClean("R9", `${workflows.length} workflow(s): SHA pins, permissions and run blocks are clean`);
    },

    R10() {
      const dep = read(".github/dependabot.yml");
      if (dep === null) add("R10", "fail", ".github/dependabot.yml is missing", { file: ".github/dependabot.yml" });
      else {
        const blocks = dependabotBlocks(dep);
        for (const eco of ["npm", "github-actions"])
          if (!blocks.some((b) => b.ecosystem === eco))
            add("R10", "fail", `dependabot.yml has no ${eco} ecosystem`, { file: ".github/dependabot.yml" });
        for (const b of blocks)
          if (!/interval:\s*["']?weekly["']?/.test(b.text))
            add("R10", "fail", `Dependabot ${b.ecosystem}: interval must be weekly`, {
              file: ".github/dependabot.yml",
              line: b.line,
            });
      }
      /** @type {Map<number, { file: string, line: number }>} */
      const lines = new Map();
      for (const w of workflows)
        w.lines.forEach((l, i) => {
          if (!/^\s*(-\s+)?(node|node-version|node-versions?)\s*:/i.test(l)) return;
          for (const m of l.matchAll(/["'\s[,](\d{2})(?:\.[x\d]+)*(?=["'\s,\]]|$)/g)) {
            const major = Number(m[1]);
            if (!lines.has(major)) lines.set(major, { file: w.file, line: i + 1 });
          }
        });
      const engines = /(\d+)\.\d+\.\d+/.exec(strOf(obj(manifests[0]?.json.engines).node));
      if (engines && !lines.has(Number(engines[1])))
        lines.set(Number(engines[1]), { file: "package.json", line: lineOf(rootText ?? "", '"engines"') ?? 1 });
      for (const [major, where] of lines) {
        const info = NODE_LINES[major];
        if (!info) continue;
        if (now.getTime() > new Date(`${info.eol}T00:00:00Z`).getTime() - 90 * DAY)
          add(
            "R10",
            "fail",
            `Node ${major} is still supported but reaches end of life ${info.eol}: drop it 90 days before`,
            { ...where, id: `node-${major}` },
          );
      }
      if (workflows.length) {
        const matrixMajors = new Set(lines.keys());
        for (const [major, info] of Object.entries(NODE_LINES)) {
          if (!info.lts || Number(major) % 2 || now.getTime() < new Date(`${info.lts}T00:00:00Z`).getTime() + 60 * DAY)
            continue;
          if (new Date(`${info.eol}T00:00:00Z`).getTime() < now.getTime()) continue;
          if (!matrixMajors.has(Number(major)))
            add(
              "R10",
              "fail",
              `Node ${major} has been LTS since ${info.lts} and is not in the CI matrix (add it within 60 days)`,
              { file: ".github/workflows", id: `node-add-${major}` },
            );
        }
      }
      passIfClean("R10", "Dependabot weekly for npm and github-actions; Node window within policy");
    },

    R11() {
      const pubs = workflows.filter((w) => /\bnpm publish\b/.test(w.text));
      if (!pubs.length) {
        add("R11", "pass", "not applicable (no publish workflow)");
        return;
      }
      for (const w of pubs) {
        if (!/id-token:\s*write/.test(w.text))
          add("R11", "fail", `${w.file}: the publish job needs permissions id-token: write (trusted publishing)`, {
            file: w.file,
          });
        if (!/^\s+environment:/m.test(w.text))
          add("R11", "fail", `${w.file}: the publish job needs an environment: with a required reviewer`, {
            file: w.file,
          });
        const t = w.lines.findIndex((l) => /NPM_TOKEN|NODE_AUTH_TOKEN/.test(l));
        if (t >= 0)
          add("R11", "fail", `${w.file}: a stored npm token (NPM_TOKEN / NODE_AUTH_TOKEN) is not allowed`, {
            file: w.file,
            line: t + 1,
          });
      }
      passIfClean("R11", "publish workflow uses trusted publishing");
    },

    R12() {
      const has = workflows.find(
        (w) => /npm sbom\b[^\n]*cyclonedx/.test(w.text) && /upload-artifact|gh release upload/.test(w.text),
      );
      if (!has)
        add("R12", "fail", "no workflow generates a CycloneDX SBOM (npm sbom --sbom-format cyclonedx) and uploads it", {
          file: ".github/workflows",
        });
      if (local) skipLocal("R12", "SBOM component count");
      else if (lockText !== null) {
        const r = run("npm", [
          "sbom",
          "--sbom-format",
          "cyclonedx",
          "--sbom-type",
          "application",
          "--package-lock-only",
        ]);
        const bom = obj(parseJson(r.stdout));
        if (r.status !== 0 || !isObj(bom)) add("R12", "fail", `npm sbom failed: ${firstLines(r)}`);
        else if (bom.bomFormat !== "CycloneDX")
          add("R12", "fail", `the SBOM is not CycloneDX (bomFormat ${strOf(bom.bomFormat) || "missing"})`);
        else {
          // npm sbom also lists the workspace members (linked, ours); the lockfile count holds only registry packages.
          const members = new Set(
            Object.entries(obj(lock.packages))
              .filter(([key, e]) => key !== "" && obj(e).link)
              .map(([key]) => key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length)),
          );
          const fullName = (/** @type {unknown} */ c) => {
            const x = obj(c);
            const purl = strOf(x.purl).match(/^pkg:npm\/(.+)@[^@/]*$/);
            if (purl) return decodeURIComponent(purl[1]);
            return (strOf(x.group) ? `${strOf(x.group)}/` : "") + strOf(x.name);
          };
          const comps = Array.isArray(bom.components) ? bom.components : [];
          const n = comps.filter((c) => !members.has(fullName(c))).length;
          if (n !== lockEntries.length)
            add("R12", "fail", `SBOM component count ${n} differs from the ${lockEntries.length} lockfile entries`, {
              file: "package-lock.json",
            });
        }
      }
      passIfClean("R12", "an SBOM job exists and its count matches the lockfile");
    },

    R13() {
      const osv = workflows.find((w) => /uses:\s*["']?google\/osv-scanner-action\//.test(w.text));
      if (osv) add("R13", "pass", `OSV-Scanner runs in ${osv.file}`);
      else if (/OSV-Scanner TODO/i.test(dependenciesDoc ?? ""))
        add("R13", "pass", "OSV-Scanner is not adopted; the reason is recorded in docs/dependencies.md");
      else
        add(
          "R13",
          "fail",
          "no OSV-Scanner job and no recorded reason (an 'OSV-Scanner TODO' line in docs/dependencies.md)",
          { file: ".github/workflows" },
        );
    },

    R14() {
      const users = workflows.filter((w) => /Install-Module/.test(w.text));
      if (!users.length) {
        add("R14", "pass", "no non-npm tool is installed in CI");
        return;
      }
      for (const w of users) {
        w.lines.forEach((l, i) => {
          if (/Install-Module/.test(l) && !/-RequiredVersion\s+\d+\.\d+/.test(l))
            add("R14", "fail", `${w.file}: Install-Module needs -RequiredVersion <exact version>`, {
              file: w.file,
              line: i + 1,
            });
          if (/Set-PSRepository/.test(l) && /Trusted/.test(l))
            add("R14", "fail", `${w.file}: PSGallery must not be set to Trusted globally`, {
              file: w.file,
              line: i + 1,
            });
        });
        if (!/Get-AuthenticodeSignature/.test(w.text))
          add("R14", "fail", `${w.file}: no Get-AuthenticodeSignature check after Install-Module`, { file: w.file });
        else {
          if (!/Valid/.test(w.text))
            add("R14", "fail", `${w.file}: the signature check must require status Valid`, { file: w.file });
          if (!/Microsoft Corporation/.test(w.text))
            add("R14", "fail", `${w.file}: the signature check must require the subject Microsoft Corporation`, {
              file: w.file,
            });
        }
      }
      passIfClean("R14", "non-npm tools pinned and verified");
    },

    R15() {
      const src = sourceFiles();
      let n = 0;
      // uncaughtException is process-wide: a module that creates a server is covered when it registers the handler
      // itself or a module that registers it imports it directly (the entry that starts every server of the process).
      const handlerFiles = src.filter((s) => /process\.on\(\s*["']uncaughtException["']/.test(s.text));
      /** @param {string} file */
      const importedByHandler = (file) => {
        const base = path.posix.basename(file.replace(/\\/g, "/"));
        return handlerFiles.some(
          (h) =>
            h.file !== file &&
            new RegExp(`from\\s+["'][^"']*/${base.replace(/\./g, "\\.")}["']`).test(h.text) &&
            path.posix.dirname(h.file.replace(/\\/g, "/")) === path.posix.dirname(file.replace(/\\/g, "/")),
        );
      };
      for (const s of src) {
        n++;
        const clean = s.text
          .split("\n")
          .map((l) => (/^\s*(\/\/|\/?\*)/.test(l) ? "" : l))
          .join("\n");
        /** @param {number} idx */
        const lineAt = (idx) => clean.slice(0, idx).split("\n").length;
        for (const m of clean.matchAll(/(?<![.\w$])exec(?:Sync)?\(/g))
          add("R15", "fail", `${s.file}: exec( runs a shell; use execFile with an argument array`, {
            file: s.file,
            line: lineAt(m.index),
            id: `${s.file}:exec`,
          });
        for (const m of clean.matchAll(/\bshell:\s*true\b/g))
          add("R15", "fail", `${s.file}: shell: true`, { file: s.file, line: lineAt(m.index), id: `${s.file}:shell` });
        for (const m of clean.matchAll(
          /\b(?:spawn|spawnSync|execFile|execFileSync|execFileP)\(\s*(["'`])([^"'`$]+)\1/g,
        )) {
          const lit = m[2] ?? "";
          if (!/^([A-Za-z]:[\\/]|[\\/]|%|\.{1,2}[\\/])/.test(lit))
            add("R15", "fail", `${s.file}: bare executable name "${lit}" (resolve an absolute path once)`, {
              file: s.file,
              line: lineAt(m.index),
              id: `${s.file}:${lit}`,
            });
        }
        const rows = clean.split("\n");
        rows.forEach((l, i) => {
          if (!/createReadStream\(/.test(l)) return;
          const window = rows.slice(i, i + 13).join("\n");
          if (!/["']error["']/.test(window))
            add("R15", "fail", `${s.file}: createReadStream has no error handler within 12 lines`, {
              file: s.file,
              line: i + 1,
              id: `${s.file}:createReadStream`,
            });
        });
        if (/\bcreateServer\(/.test(clean) && !/uncaughtException/.test(clean) && !importedByHandler(s.file))
          add("R15", "fail", `${s.file}: a server with no uncaughtException handler (log and exit cleanly)`, {
            file: s.file,
            id: `${s.file}:uncaughtException`,
          });
      }
      passIfClean("R15", `${n} source files: no shell, no bare executable, stream errors handled`);
    },

    R16() {
      const sec = ["SECURITY.md", ".github/SECURITY.md", "docs/SECURITY.md"].find((f) => read(f) !== null);
      if (!sec) add("R16", "fail", "SECURITY.md is missing (private reporting channel)", { file: "SECURITY.md" });
      const coFile = ["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"].find((f) => read(f) !== null);
      if (!coFile) add("R16", "fail", "CODEOWNERS is missing", { file: "CODEOWNERS" });
      else {
        const patterns = (read(coFile) ?? "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("#"))
          .map((l) => (l.split(/\s+/)[0] ?? "").replace(/^\//, "").replace(/\/?\*{0,2}$/, ""));
        for (const need of REQUIRED_OWNERS) {
          const n = need.replace(/\/$/, "");
          if (!patterns.some((p) => p === n || p === "*" || (need.endsWith("/") && n.startsWith(`${p}/`))))
            add("R16", "fail", `${coFile} does not cover ${need}`, { file: coFile });
        }
      }
      const token = env.GITHUB_TOKEN;
      if (!token) add("R16", "skip", "branch protection: skipped (needs GITHUB_TOKEN)");
      else {
        const slug =
          env.GITHUB_REPOSITORY ??
          /github\.com[/:]([^/]+\/[^/.]+)/.exec(JSON.stringify(manifests[0]?.json.repository ?? ""))?.[1] ??
          "";
        const r = run("gh", ["api", `repos/${slug}/branches/main/protection`], {
          env: { GH_TOKEN: env.GH_TOKEN ?? token },
        });
        if (r.status !== 0)
          add("R16", "fail", `branch protection of main is not readable or not enabled (${slug}): ${firstLines(r)}`);
        else {
          const p = obj(parseJson(r.stdout));
          const checks = obj(p.required_status_checks);
          const hasChecks =
            (Array.isArray(checks.contexts) && checks.contexts.length > 0) ||
            (Array.isArray(checks.checks) && checks.checks.length > 0);
          const reviews = Number(obj(p.required_pull_request_reviews).required_approving_review_count ?? 0);
          if (!hasChecks) add("R16", "fail", "branch protection requires no CI status check");
          if (!(reviews >= 1)) add("R16", "fail", "branch protection requires no review");
        }
      }
      passIfClean(
        "R16",
        token
          ? "SECURITY.md, CODEOWNERS and branch protection"
          : "SECURITY.md and CODEOWNERS (branch protection not checked)",
      );
    },
  };

  /**
   * The `- package-ecosystem:` blocks of a dependabot.yml.
   * @param {string} text
   */
  function dependabotBlocks(text) {
    const lines = text.split(/\r?\n/);
    /** @type {{ ecosystem: string, line: number, text: string }[]} */
    const out = [];
    lines.forEach((l, i) => {
      const m = /^\s*-\s+package-ecosystem:\s*["']?([\w-]+)["']?/.exec(l);
      if (m) out.push({ ecosystem: m[1] ?? "", line: i + 1, text: "" });
    });
    out.forEach((b, k) => {
      const end = out[k + 1]?.line ?? lines.length + 1;
      b.text = lines.slice(b.line - 1, end - 1).join("\n");
    });
    return out;
  }
  /**
   * The text of the workflow step that contains line `i` (from its `- ` line to the next step).
   * @param {string[]} lines @param {number} i
   */
  function stepBlock(lines, i) {
    let start = i;
    while (start > 0 && !/^\s*-\s/.test(lines[start] ?? "")) start--;
    const dash = (lines[start] ?? "").search(/-/);
    let end = start + 1;
    while (end < lines.length) {
      const t = lines[end] ?? "";
      const ind = t.length - t.trimStart().length;
      if (t.trim() !== "" && (ind < dash || (ind === dash && t.trimStart().startsWith("-")))) break;
      end++;
    }
    return lines.slice(start, end).join("\n");
  }

  for (const id of ids) (checks[id] ?? (() => {}))();
  const order = new Map(RULES.map((r, i) => [r.id, i]));
  results.sort((a, b) => (order.get(a.rule) ?? 0) - (order.get(b.rule) ?? 0));
  const exit = results.some((r) => r.status === "fail") ? 1 : results.some((r) => r.status === "prereq") ? 2 : 0;
  return { results, exit };
}

// ------------------------------------------------------------------------------------------------------------- CLI
/** @param {string[]} argv */
function main(argv) {
  /** @type {{ rules: string[], json: boolean, local: boolean, root: string, now?: Date }} */
  const o = {
    rules: ["all"],
    json: false,
    local: false,
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") o.rules = String(argv[++i] ?? "all").split(",");
    else if (a === "--json") o.json = true;
    else if (a === "--local") o.local = true;
    else if (a === "--root") o.root = path.resolve(String(argv[++i] ?? "."));
    else if (a === "--now") o.now = new Date(String(argv[++i]));
    else {
      console.error(`check-supply-chain: unknown argument ${a}`);
      return 2;
    }
  }
  /** @type {ReturnType<typeof runChecks>} */
  let r;
  try {
    r = runChecks({ ...o, env: process.env });
  } catch (e) {
    console.error(
      `check-supply-chain: ${e instanceof Error ? e.message : String(e)} (rules: ${RULES.map((x) => x.id).join(" ")})`,
    );
    return 2;
  }
  if (o.json) console.log(JSON.stringify(r, null, 2));
  else {
    for (const x of r.results)
      console.log(
        `${x.rule.padEnd(3)} ${x.status.toUpperCase().padEnd(6)} ${x.file ? `${x.file}${x.line ? `:${x.line}` : ""} ` : ""}${x.message}`,
      );
    const count = (/** @type {Status} */ s) => r.results.filter((x) => x.status === s).length;
    console.log(
      `check-supply-chain: ${count("pass")} pass, ${count("waived")} waived, ${count("skip")} skipped, ${count("fail")} fail, ${count("prereq")} missing prerequisite -> exit ${r.exit}`,
    );
  }
  return r.exit;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
