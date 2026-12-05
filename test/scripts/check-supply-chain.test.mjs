// Unit tests of scripts/check-supply-chain.mjs: for every rule R1 to R16 a repository fixture that passes and a mutation
// of it that fails, so each check is proven to bite. Fixtures are written to a temporary folder; the commands the script
// would run (npm audit, npm view, npm sbom, gh) are replaced by a fake runner, so no test needs the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { RULES, runChecks } from "../../scripts/check-supply-chain.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "check-supply-chain.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "supply-chain-test-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const SHA = "a".repeat(40);
const NOW = new Date("2026-12-02T00:00:00Z");

const GOOD_WORKFLOW = `name: ci
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
jobs:
  test:
    runs-on: windows-latest
    strategy:
      matrix:
        node: ["24.x"]
    steps:
      - uses: actions/checkout@${SHA} # v5.1.0
        with:
          persist-credentials: false
      - uses: actions/setup-node@${SHA} # v5.0.0
        with:
          node-version: \${{ matrix.node }}
      - run: npm ci
      - name: PSScriptAnalyzer
        shell: powershell
        run: |
          Install-Module PSScriptAnalyzer -RequiredVersion 1.25.0 -Scope CurrentUser -Force
          $sig = Get-AuthenticodeSignature -FilePath x.dll
          if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation') { exit 1 }
      - run: npm run verify
      - run: npm audit --omit=dev --audit-level=low
      - run: npm audit --audit-level=high
      - run: npm audit signatures
      - run: node scripts/check-supply-chain.mjs --check all
  sbom:
    runs-on: ubuntu-latest
    if: startsWith(github.ref, 'refs/tags/')
    steps:
      - uses: actions/checkout@${SHA} # v5.1.0
        with:
          persist-credentials: false
      - run: npm sbom --sbom-format cyclonedx --sbom-type application --package-lock-only > sbom.cdx.json
      - uses: actions/upload-artifact@${SHA} # v4.6.2
        with:
          name: sbom
          path: sbom.cdx.json
`;

const GOOD_OSV = `name: osv
on:
  pull_request:
permissions:
  contents: read
jobs:
  scan:
    permissions:
      actions: read
      security-events: write
      contents: read
    uses: google/osv-scanner-action/.github/workflows/osv-scanner-reusable-pr.yml@${SHA} # v2.7.1
`;

/** @type {{ name: string, lockfileVersion: number, requires: boolean, packages: Record<string, Record<string, unknown>> }} */
const GOOD_LOCK = {
  name: "demo",
  lockfileVersion: 3,
  requires: true,
  packages: {
    "": { name: "demo", version: "1.0.0", devDependencies: { tool: "1.2.3" } },
    "node_modules/tool": {
      version: "1.2.3",
      resolved: "https://registry.npmjs.org/tool/-/tool-1.2.3.tgz",
      integrity: "sha512-abc",
      dev: true,
      license: "MIT",
    },
  },
};

/** @returns {Record<string, string>} */
const goodFiles = () => ({
  "package.json": JSON.stringify(
    {
      name: "demo",
      version: "1.0.0",
      engines: { node: ">=22.13.0" },
      workspaces: ["apps/*", "packages/*"],
      devDependencies: { tool: "1.2.3" },
    },
    null,
    2,
  ),
  "package-lock.json": JSON.stringify(GOOD_LOCK, null, 2),
  ".npmrc": "ignore-scripts=true\nsave-exact=true\nengine-strict=true\nmin-release-age=7\naudit-level=moderate\n",
  "docs/dependencies.md": "# Dependencies\n\nRuntime: none.\n\n| Package | Why |\n|---|---|\n| `tool` | dev tool |\n",
  "deps-policy.json": JSON.stringify({ waivers: [], installScriptAllowlist: [] }),
  ".github/workflows/ci.yml": GOOD_WORKFLOW,
  ".github/workflows/osv.yml": GOOD_OSV,
  ".github/dependabot.yml": `version: 2
updates:
  - package-ecosystem: "npm"
    directory: "/"
    schedule:
      interval: "weekly"
    cooldown:
      default-days: 7
  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "weekly"
    cooldown:
      default-days: 7
`,
  "SECURITY.md": "# Security\n\nReport privately.\n",
  CODEOWNERS: "# owners\n/package.json @o\n/package-lock.json @o\n/.github/ @o\n/.npmrc @o\n",
  "src/a.mjs": 'import fs from "node:fs";\nexport const x = fs.existsSync(".");\n',
});

let n = 0;
/**
 * Writes a fixture repository, with `over` replacing or (null) removing files, and returns its folder.
 * @param {Record<string, string | null>} [over]
 */
function repo(over = {}) {
  const dir = path.join(TMP, `r${++n}`);
  const files = { ...goodFiles(), ...over };
  for (const [rel, text] of Object.entries(files)) {
    if (text === null) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

/** @typedef {Partial<import("../../scripts/check-supply-chain.mjs").Options>} Extra */
/** @param {string} dir @param {string} rule @param {Extra} [extra] */
const run = (dir, rule, extra = {}) =>
  runChecks({ root: dir, rules: [rule], local: extra.run === undefined, now: NOW, env: {}, run: noRun, ...extra });
/** A runner that must not be called. */
const noRun = () => ({ status: 1, stdout: "", stderr: "unexpected command", error: undefined });
/** @param {Awaited<ReturnType<typeof run>>} r @param {string} status */
const has = (r, status) => r.results.filter((x) => x.status === status);

/** @param {string} dir @param {string} rule @param {RegExp} re @param {Extra} [extra] */
function failsWith(dir, rule, re, extra) {
  const r = run(dir, rule, extra);
  assert.equal(r.exit, 1, JSON.stringify(r.results));
  assert.ok(
    has(r, "fail").some((x) => re.test(x.message)),
    `no failure matching ${re}: ${JSON.stringify(r.results)}`,
  );
  return r;
}

test("the rule table has R1 to R16, each with a title", () => {
  assert.deepEqual(
    RULES.map((r) => r.id),
    Array.from({ length: 16 }, (_, i) => `R${i + 1}`),
  );
  for (const r of RULES) assert.ok(r.title.length > 5);
});

test("a good fixture repository passes every local rule", () => {
  const r = runChecks({ root: repo(), rules: ["all"], local: true, now: NOW, env: {}, run: noRun });
  assert.equal(r.exit, 0, JSON.stringify(r.results.filter((x) => x.status !== "pass")));
  assert.deepEqual(new Set(r.results.map((x) => x.rule)), new Set(RULES.map((x) => x.id)));
});

// ---------------------------------------------------------------------------------------------------------------- R1
test("R1: a runtime dependency missing from docs/dependencies.md fails, a documented one passes", () => {
  const pkg = JSON.parse(goodFiles()["package.json"] ?? "{}");
  pkg.dependencies = { left: "1.0.0" };
  const bad = repo({ "package.json": JSON.stringify(pkg) });
  failsWith(bad, "R1", /left.*dependencies\.md/);
  const ok = repo({
    "package.json": JSON.stringify(pkg),
    "docs/dependencies.md": "| `left` | pads strings; 2 kB; MIT; no scripts |\n| `tool` | dev |",
  });
  assert.equal(run(ok, "R1").exit, 0);
});

test("R1: a workspace manifest is read too", () => {
  const bad = repo({
    "apps/web/package.json": JSON.stringify({ name: "web", version: "1.0.0", dependencies: { left: "1.0.0" } }),
  });
  failsWith(bad, "R1", /left/);
});

// ---------------------------------------------------------------------------------------------------------------- R2
test("R2: a licence outside the allow-list fails; an OR expression with an allowed side passes; a waiver passes", () => {
  const lock = structuredClone(GOOD_LOCK);
  lock.packages["node_modules/tool"].license = "GPL-3.0";
  const bad = repo({ "package-lock.json": JSON.stringify(lock) });
  failsWith(bad, "R2", /tool@1\.2\.3.*GPL-3\.0/);
  lock.packages["node_modules/tool"].license = "MIT OR Apache-2.0";
  assert.equal(run(repo({ "package-lock.json": JSON.stringify(lock) }), "R2").exit, 0);
  lock.packages["node_modules/tool"].license = "GPL-3.0";
  const waived = repo({
    "package-lock.json": JSON.stringify(lock),
    "deps-policy.json": JSON.stringify({
      waivers: [
        { rule: "R2", id: `tool@${"1.2.3"}`, owner: "me", reason: "dev only, never shipped", expires: "2027-01-01" },
      ],
    }),
  });
  const r = run(waived, "R2");
  assert.equal(r.exit, 0);
  assert.equal(has(r, "waived").length, 1);
});

test("R2: a missing licence field fails", () => {
  const lock = structuredClone(GOOD_LOCK);
  delete lock.packages["node_modules/tool"].license;
  failsWith(repo({ "package-lock.json": JSON.stringify(lock) }), "R2", /no license/i);
});

// ---------------------------------------------------------------------------------------------------------------- R3
for (const spec of [
  "^1.2.3",
  "~1.2.3",
  "*",
  "latest",
  "git+https://github.com/a/b.git",
  "file:../x",
  "https://x.io/a.tgz",
  ">=1",
]) {
  test(`R3: a ${spec} range fails`, () => {
    const pkg = JSON.parse(goodFiles()["package.json"] ?? "{}");
    pkg.devDependencies.tool = spec;
    failsWith(repo({ "package.json": JSON.stringify(pkg) }), "R3", /tool.*not an exact version/);
  });
}

test("R3: a range in a workspace manifest fails", () => {
  const bad = repo({
    "packages/core/package.json": JSON.stringify({ name: "core", version: "1.0.0", dependencies: { z: "^1.0.0" } }),
  });
  failsWith(bad, "R3", /packages\/core\/package\.json.*z/);
});

test("R3: node:sqlite with an engines floor under 22.13.0 fails", () => {
  const files = {
    "src/db.mjs": 'import { DatabaseSync } from "node:sqlite";\nexport const d = DatabaseSync;\n',
  };
  assert.equal(run(repo(files), "R3").exit, 0);
  const pkg = JSON.parse(goodFiles()["package.json"] ?? "{}");
  pkg.engines.node = ">=22.5.0";
  failsWith(repo({ ...files, "package.json": JSON.stringify(pkg) }), "R3", /node:sqlite.*22\.13\.0/);
});

// ---------------------------------------------------------------------------------------------------------------- R4
test("R4: a lockfile entry with a git source fails", () => {
  const lock = structuredClone(GOOD_LOCK);
  lock.packages["node_modules/tool"].resolved = "git+https://github.com/a/tool.git#abc";
  failsWith(repo({ "package-lock.json": JSON.stringify(lock) }), "R4", /node_modules\/tool.*git/);
});

test("R4: a foreign registry host fails", () => {
  const lock = structuredClone(GOOD_LOCK);
  lock.packages["node_modules/tool"].resolved = "https://evil.example.org/tool-1.2.3.tgz";
  failsWith(repo({ "package-lock.json": JSON.stringify(lock) }), "R4", /evil\.example\.org/);
});

test("R4: a missing integrity fails and a missing lockfile fails", () => {
  const lock = structuredClone(GOOD_LOCK);
  delete lock.packages["node_modules/tool"].integrity;
  failsWith(repo({ "package-lock.json": JSON.stringify(lock) }), "R4", /integrity/);
  failsWith(repo({ "package-lock.json": null }), "R4", /package-lock\.json is missing/);
});

test("R4: workspace links in the lockfile are not registry entries", () => {
  const lock = structuredClone(GOOD_LOCK);
  Object.assign(lock.packages, {
    "node_modules/core": { resolved: "packages/core", link: true },
    "packages/core": { name: "core", version: "1.0.0" },
  });
  assert.equal(run(repo({ "package-lock.json": JSON.stringify(lock) }), "R4").exit, 0);
});

test("R4: online, a lockfile that npm would rewrite fails (drift)", () => {
  const dir = repo();
  const drift = (
    /** @type {string} */ _cmd,
    /** @type {string[]} */ args,
    /** @type {{ cwd?: string } | undefined} */ o,
  ) => {
    if (args.includes("--package-lock-only") && o?.cwd) {
      fs.writeFileSync(path.join(o.cwd, "package-lock.json"), "{}");
      return { status: 0, stdout: "", stderr: "" };
    }
    return noRun();
  };
  failsWith(dir, "R4", /drift/i, { run: drift });
  const same = () => ({ status: 0, stdout: "", stderr: "" });
  assert.equal(run(dir, "R4", { run: same }).exit, 0);
});

test("R4: online, an unreachable registry is a missing prerequisite (exit 2), never a pass", () => {
  const down = () => ({ status: 1, stdout: "", stderr: "npm error code ENOTFOUND registry.npmjs.org" });
  const r = run(repo(), "R4", { run: down });
  assert.equal(r.exit, 2);
  assert.ok(has(r, "prereq").length > 0);
});

// ---------------------------------------------------------------------------------------------------------------- R5
for (const [setting, line] of [
  ["ignore-scripts", "ignore-scripts=true"],
  ["save-exact", "save-exact=true"],
  ["engine-strict", "engine-strict=true"],
]) {
  test(`R5: .npmrc without ${setting} fails`, () => {
    const npmrc = (goodFiles()[".npmrc"] ?? "").replace(`${line}\n`, "");
    failsWith(repo({ ".npmrc": npmrc }), "R5", new RegExp(setting));
  });
}

test("R5: .npmrc with ignore-scripts=false fails; a missing .npmrc fails", () => {
  failsWith(repo({ ".npmrc": "ignore-scripts=false\nsave-exact=true\nengine-strict=true\n" }), "R5", /ignore-scripts/);
  failsWith(repo({ ".npmrc": null }), "R5", /\.npmrc is missing/);
});

test("R5: a package with an install script fails unless allowlisted with a reason", () => {
  const lock = structuredClone(GOOD_LOCK);
  Object.assign(lock.packages["node_modules/tool"], { hasInstallScript: true });
  const bad = repo({ "package-lock.json": JSON.stringify(lock) });
  failsWith(bad, "R5", /tool@1\.2\.3.*install script/);
  const ok = repo({
    "package-lock.json": JSON.stringify(lock),
    "deps-policy.json": JSON.stringify({
      waivers: [],
      installScriptAllowlist: [{ package: "tool", reason: "ships a native binary", owner: "me" }],
    }),
  });
  assert.equal(run(ok, "R5").exit, 0);
  const noReason = repo({
    "package-lock.json": JSON.stringify(lock),
    "deps-policy.json": JSON.stringify({ waivers: [], installScriptAllowlist: [{ package: "tool" }] }),
  });
  failsWith(noReason, "R5", /reason/);
});

// ---------------------------------------------------------------------------------------------------------------- R6
test("R6: min-release-age below 7 or absent fails; Dependabot without cooldown fails", () => {
  const base = goodFiles()[".npmrc"] ?? "";
  failsWith(repo({ ".npmrc": base.replace("min-release-age=7\n", "") }), "R6", /min-release-age/);
  failsWith(repo({ ".npmrc": base.replace("min-release-age=7", "min-release-age=1") }), "R6", /min-release-age/);
  const dep = (goodFiles()[".github/dependabot.yml"] ?? "").replaceAll(/ {4}cooldown:\n {6}default-days: 7\n/g, "");
  failsWith(repo({ ".github/dependabot.yml": dep }), "R6", /cooldown/);
});

test("R6: online, a lockfile entry published under 7 days ago fails", () => {
  const view = (/** @type {string} */ _c, /** @type {string[]} */ args) => {
    assert.equal(args[0], "view");
    return { status: 0, stdout: JSON.stringify({ "1.2.3": "2026-12-01T00:00:00Z" }), stderr: "" };
  };
  failsWith(repo(), "R6", /tool@1\.2\.3.*published/, { run: view });
  const old = () => ({ status: 0, stdout: JSON.stringify({ "1.2.3": "2026-01-01T00:00:00Z" }), stderr: "" });
  assert.equal(run(repo(), "R6", { run: old }).exit, 0);
});

// ---------------------------------------------------------------------------------------------------------------- R7
test("R7: a waiver without an expiry, an expired waiver, or one without owner or reason fails", () => {
  const w = { rule: "R7", id: "GHSA-aaaa", owner: "me", reason: "no fix yet", expires: "2026-12-01" };
  const pol = (/** @type {object} */ x) => repo({ "deps-policy.json": JSON.stringify({ waivers: [x] }) });
  failsWith(pol(w), "R7", /expired on 2026-12-01/);
  failsWith(pol({ ...w, expires: undefined }), "R7", /expires/);
  failsWith(pol({ ...w, expires: "2027-01-01", owner: "" }), "R7", /owner/);
  failsWith(pol({ ...w, expires: "2027-01-01", reason: "" }), "R7", /reason/);
  assert.equal(run(pol({ ...w, expires: "2027-01-01" }), "R7").exit, 0);
});

test("R7: .npmrc without audit-level fails", () => {
  const npmrc = (goodFiles()[".npmrc"] ?? "").replace("audit-level=moderate\n", "");
  failsWith(repo({ ".npmrc": npmrc }), "R7", /audit-level/);
});

/** @param {Record<string, unknown>} vulns */
const auditJson = (vulns) => ({
  status: Object.keys(vulns).length ? 1 : 0,
  stdout: JSON.stringify({ vulnerabilities: vulns }),
  stderr: "",
});
const VULN_LOW = {
  tool: {
    name: "tool",
    severity: "low",
    via: [{ source: 1, name: "tool", url: "https://github.com/advisories/GHSA-low1", severity: "low" }],
  },
};

test("R7: online, a production finding of any severity fails; a dev finding below high passes", () => {
  const prodAudit = (/** @type {string} */ _c, /** @type {string[]} */ args) =>
    args.includes("--omit=dev") ? auditJson(VULN_LOW) : auditJson({});
  failsWith(repo(), "R7", /GHSA-low1/, { run: prodAudit });
  const devOnly = (/** @type {string} */ _c, /** @type {string[]} */ args) =>
    args.includes("--omit=dev") ? auditJson({}) : auditJson(VULN_LOW);
  assert.equal(run(repo(), "R7", { run: devOnly }).exit, 0);
  const devHigh = (/** @type {string} */ _c, /** @type {string[]} */ args) =>
    args.includes("--omit=dev")
      ? auditJson({})
      : auditJson({
          tool: {
            name: "tool",
            severity: "high",
            via: [{ source: 2, url: "https://github.com/advisories/GHSA-high", severity: "high" }],
          },
        });
  failsWith(repo(), "R7", /GHSA-high/, { run: devHigh });
});

test("R7: online, a waived advisory passes", () => {
  const audit = (/** @type {string} */ _c, /** @type {string[]} */ args) =>
    args.includes("--omit=dev") ? auditJson(VULN_LOW) : auditJson({});
  const dir = repo({
    "deps-policy.json": JSON.stringify({
      waivers: [{ rule: "R7", id: "GHSA-low1", owner: "me", reason: "not reachable", expires: "2027-01-01" }],
    }),
  });
  const r = run(dir, "R7", { run: audit });
  assert.equal(r.exit, 0, JSON.stringify(r.results));
  assert.equal(has(r, "waived").length, 1);
});

test("R7: online without network is exit 2 with the reason", () => {
  const down = () => ({ status: 1, stdout: "", stderr: "npm error code EAI_AGAIN\nnpm error audit endpoint" });
  const r = run(repo(), "R7", { run: down });
  assert.equal(r.exit, 2);
  assert.match(has(r, "prereq")[0]?.message ?? "", /network|registry|EAI_AGAIN/i);
});

// ---------------------------------------------------------------------------------------------------------------- R8
test("R8: online, a failing npm audit signatures fails; a network error is exit 2", () => {
  const bad = () => ({ status: 1, stdout: "", stderr: "1 package has an invalid registry signature: tool 1.2.3" });
  failsWith(repo(), "R8", /invalid registry signature/, { run: bad });
  const ok = () => ({
    status: 0,
    stdout: "audited 1 package\n1 package has a verified registry signature\n",
    stderr: "",
  });
  assert.equal(run(repo(), "R8", { run: ok }).exit, 0);
  const down = () => ({ status: 1, stdout: "", stderr: "npm error code ENOTFOUND" });
  assert.equal(run(repo(), "R8", { run: down }).exit, 2);
});

test("R8: the CI workflow must run npm audit signatures (checked offline against the workflow text)", () => {
  const ok = runChecks({ root: repo(), rules: ["R8"], local: true, now: NOW, env: {}, run: noRun });
  assert.equal(ok.exit, 0, JSON.stringify(ok.results));
  const ci = GOOD_WORKFLOW.replace("      - run: npm audit signatures\n", "");
  const r = runChecks({
    root: repo({ ".github/workflows/ci.yml": ci }),
    rules: ["R8"],
    local: true,
    now: NOW,
    env: {},
    run: noRun,
  });
  assert.equal(r.exit, 1);
  assert.match(r.results.find((x) => x.status === "fail")?.message ?? "", /npm audit signatures/);
});

test("R7: the CI workflow must run both npm audit gates and the supply-chain check; R4: only npm ci installs", () => {
  const noProd = GOOD_WORKFLOW.replace("      - run: npm audit --omit=dev --audit-level=low\n", "");
  const r = runChecks({
    root: repo({ ".github/workflows/ci.yml": noProd }),
    rules: ["R7"],
    local: true,
    now: NOW,
    env: {},
    run: noRun,
  });
  assert.equal(r.exit, 1);
  assert.match(r.results.find((x) => x.status === "fail")?.message ?? "", /omit=dev/);
  const noSelf = GOOD_WORKFLOW.replace("      - run: node scripts/check-supply-chain.mjs --check all\n", "");
  failsWith(repo({ ".github/workflows/ci.yml": noSelf }), "R7", /check-supply-chain/);
  failsWith(
    repo({ ".github/workflows/ci.yml": GOOD_WORKFLOW.replace("- run: npm ci", "- run: npm install") }),
    "R4",
    /npm ci/,
    { local: true },
  );
});

// ---------------------------------------------------------------------------------------------------------------- R9
test("R9: a tag-pinned or branch-pinned uses fails, with the file and line", () => {
  const tag = GOOD_WORKFLOW.replace(`actions/setup-node@${SHA} # v5.0.0`, "actions/setup-node@v5");
  const r = failsWith(repo({ ".github/workflows/ci.yml": tag }), "R9", /setup-node@v5.*40-character/);
  const f = has(r, "fail")[0];
  assert.equal(f?.file, ".github/workflows/ci.yml");
  assert.equal(f?.line, 18);
  failsWith(repo({ ".github/workflows/ci.yml": tag.replace("@v5", "@main") }), "R9", /@main/);
});

test("R9: a SHA with no tag comment fails", () => {
  const nocomment = GOOD_WORKFLOW.replace(" # v5.0.0", "");
  failsWith(repo({ ".github/workflows/ci.yml": nocomment }), "R9", /tag comment/);
});

test("R9: a SHA shorter than 40 characters fails", () => {
  failsWith(repo({ ".github/workflows/ci.yml": GOOD_WORKFLOW.replace(SHA, "abc123") }), "R9", /40-character/);
});

test("R9: no top-level permissions fails; permissions: write-all fails", () => {
  failsWith(
    repo({ ".github/workflows/ci.yml": GOOD_WORKFLOW.replace("permissions:\n  contents: read\n", "") }),
    "R9",
    /permissions/,
  );
  failsWith(
    repo({
      ".github/workflows/ci.yml": GOOD_WORKFLOW.replace("permissions:\n  contents: read", "permissions: write-all"),
    }),
    "R9",
    /permissions/,
  );
});

test("R9: pull_request_target fails", () => {
  failsWith(
    repo({ ".github/workflows/ci.yml": GOOD_WORKFLOW.replace("  pull_request:", "  pull_request_target:") }),
    "R9",
    /pull_request_target/,
  );
});

test("R9: an untrusted expression inside run fails; the same in with: does not", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not a template
  const inline = GOOD_WORKFLOW.replace("- run: npm ci", "- run: echo ${{ github.event.pull_request.title }}");
  failsWith(repo({ ".github/workflows/ci.yml": inline }), "R9", /github\.event/);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not a template
  const block = GOOD_WORKFLOW.replace("- run: npm ci", "- run: |\n          echo ${{ github.head_ref }}");
  failsWith(repo({ ".github/workflows/ci.yml": block }), "R9", /github\.head_ref/);
  assert.equal(run(repo(), "R9").exit, 0);
});

test("R9: checkout without persist-credentials: false fails", () => {
  const bad = GOOD_WORKFLOW.replace("        with:\n          persist-credentials: false\n", "");
  failsWith(repo({ ".github/workflows/ci.yml": bad }), "R9", /persist-credentials/);
});

test("R9: a local action or reusable workflow (./) needs no SHA", () => {
  const local = GOOD_WORKFLOW.replace("- run: npm ci", "- uses: ./.github/actions/x\n      - run: npm ci");
  assert.equal(run(repo({ ".github/workflows/ci.yml": local }), "R9").exit, 0);
});

// --------------------------------------------------------------------------------------------------------------- R10
test("R10: no dependabot.yml, a missing ecosystem or a daily interval fails", () => {
  failsWith(repo({ ".github/dependabot.yml": null }), "R10", /dependabot\.yml is missing/);
  const d = goodFiles()[".github/dependabot.yml"] ?? "";
  failsWith(repo({ ".github/dependabot.yml": d.replaceAll("github-actions", "pip") }), "R10", /github-actions/);
  failsWith(repo({ ".github/dependabot.yml": d.replaceAll("weekly", "daily") }), "R10", /weekly/);
});

test("R10: a Node line in the CI matrix fails once its end of life minus 90 days has passed", () => {
  const wf = GOOD_WORKFLOW.replace('["24.x"]', '["22.x", "24.x"]');
  const dir = repo({ ".github/workflows/ci.yml": wf });
  assert.equal(run(dir, "R10").exit, 0);
  const late = new Date("2027-02-01T00:00:00Z");
  failsWith(dir, "R10", /Node 22.*end of life 2027-04-30/, { now: late });
});

// --------------------------------------------------------------------------------------------------------------- R11
test("R11: with no publish workflow the rule is not applicable and passes", () => {
  const r = run(repo(), "R11");
  assert.equal(r.exit, 0);
  assert.match(r.results[0]?.message ?? "", /not applicable/);
});

test("R11: a publish workflow needs id-token: write, an environment and no stored npm token", () => {
  const pub = `name: release
on:
  push:
    tags: ["v*"]
permissions:
  contents: read
jobs:
  publish:
    runs-on: ubuntu-latest
    environment: release
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@${SHA} # v5.1.0
        with:
          persist-credentials: false
      - run: npm publish --provenance
`;
  assert.equal(run(repo({ ".github/workflows/release.yml": pub }), "R11").exit, 0);
  failsWith(repo({ ".github/workflows/release.yml": pub.replace("      id-token: write\n", "") }), "R11", /id-token/);
  failsWith(
    repo({ ".github/workflows/release.yml": pub.replace("    environment: release\n", "") }),
    "R11",
    /environment/,
  );
  failsWith(
    repo({
      ".github/workflows/release.yml": pub.replace(
        "npm publish",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not a template
        "npm publish\n        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}",
      ),
    }),
    "R11",
    /NPM_TOKEN/,
  );
});

// --------------------------------------------------------------------------------------------------------------- R12
test("R12: no SBOM job fails; the component count must match the lockfile when the runner can produce it", () => {
  failsWith(repo({ ".github/workflows/ci.yml": GOOD_WORKFLOW.replace(/ {2}sbom:[\s\S]*$/, "") }), "R12", /sbom/i);
  const sbom = (/** @type {number} */ k) => () => ({
    status: 0,
    stdout: JSON.stringify({
      bomFormat: "CycloneDX",
      components: Array.from({ length: k }, (_, i) => ({ name: `c${i}` })),
    }),
    stderr: "",
  });
  assert.equal(run(repo(), "R12", { run: sbom(1) }).exit, 0);
  failsWith(repo(), "R12", /component count/, { run: sbom(3) });
  const notCdx = () => ({ status: 0, stdout: JSON.stringify({ bomFormat: "SPDX" }), stderr: "" });
  failsWith(repo(), "R12", /CycloneDX/, { run: notCdx });
});

test("R12: workspace members are not third-party components (npm sbom lists them, the lockfile count does not)", () => {
  const lock = structuredClone(GOOD_LOCK);
  Object.assign(lock.packages, {
    "node_modules/@demo/contracts": { resolved: "packages/contracts", link: true },
    "packages/contracts": { name: "@demo/contracts", version: "0.1.0" },
  });
  const withMember = (/** @type {object[]} */ extra) => () => ({
    status: 0,
    stdout: JSON.stringify({ bomFormat: "CycloneDX", components: [{ name: "tool", version: "1.2.3" }, ...extra] }),
    stderr: "",
  });
  // The shape npm 11 prints for a scoped workspace member: no group, the scope only in purl and bom-ref. The ids are
  // built at run time so the leak guard does not read "name@version" as an e-mail address.
  const at = (/** @type {string} */ name) => [name, "0.1.0"].join("@");
  const member = {
    name: "contracts",
    version: "0.1.0",
    "bom-ref": at("@demo/contracts"),
    purl: at("pkg:npm/%40demo/contracts"),
  };
  const fixture = repo({ "package-lock.json": JSON.stringify(lock) });
  assert.equal(run(fixture, "R12", { run: withMember([member]) }).exit, 0);
  failsWith(fixture, "R12", /component count 2 differs from the 1/, {
    run: withMember([{ ...member, name: "other", "bom-ref": at("other"), purl: at("pkg:npm/other") }]),
  });
});

// --------------------------------------------------------------------------------------------------------------- R13
test("R13: an OSV job with a SHA-pinned action passes; neither a job nor a recorded TODO fails; the TODO passes", () => {
  assert.equal(run(repo(), "R13").exit, 0);
  const none = repo({ ".github/workflows/osv.yml": null });
  failsWith(none, "R13", /OSV-Scanner/);
  const todo = repo({
    ".github/workflows/osv.yml": null,
    "docs/dependencies.md": `${goodFiles()["docs/dependencies.md"]}\nOSV-Scanner TODO: not adopted because the action could not be pinned.\n`,
  });
  assert.equal(run(todo, "R13").exit, 0);
});

// --------------------------------------------------------------------------------------------------------------- R14
test("R14: Install-Module with no exact version, a trusted PSGallery, or no signature check fails", () => {
  failsWith(
    repo({ ".github/workflows/ci.yml": GOOD_WORKFLOW.replace("-RequiredVersion 1.25.0 ", "") }),
    "R14",
    /RequiredVersion/,
  );
  failsWith(
    repo({
      ".github/workflows/ci.yml": GOOD_WORKFLOW.replace(
        "Install-Module",
        "Set-PSRepository -Name PSGallery -InstallationPolicy Trusted\n          Install-Module",
      ),
    }),
    "R14",
    /Trusted/,
  );
  failsWith(
    repo({ ".github/workflows/ci.yml": GOOD_WORKFLOW.replace("Get-AuthenticodeSignature", "Get-Item") }),
    "R14",
    /Get-AuthenticodeSignature/,
  );
  failsWith(repo({ ".github/workflows/ci.yml": GOOD_WORKFLOW.replace("'Valid'", "'x'") }), "R14", /Valid/);
  assert.equal(run(repo(), "R14").exit, 0);
});

// --------------------------------------------------------------------------------------------------------------- R15
test("R15: createReadStream with no error handler fails; with one passes", () => {
  const bad = 'import fs from "node:fs";\nexport const s = (p, r) => {\n  fs.createReadStream(p).pipe(r);\n};\n';
  const r = failsWith(repo({ "src/s.mjs": bad }), "R15", /createReadStream.*error/);
  assert.equal(has(r, "fail")[0]?.file, "src/s.mjs");
  assert.equal(has(r, "fail")[0]?.line, 3);
  const ok =
    'import fs from "node:fs";\nexport const s = (p, r) => {\n  const st = fs.createReadStream(p);\n  st.on("error", () => r.destroy());\n  st.pipe(r);\n};\n';
  assert.equal(run(repo({ "src/s.mjs": ok }), "R15").exit, 0);
});

test("R15: a bare executable name in spawn, execFile or execFileSync fails; an absolute path or a variable passes", () => {
  for (const call of ['spawn("git", ["x"])', "execFile('powershell.exe', [])", 'execFileSync("explorer.exe", [])']) {
    const src = `import { spawn, execFile, execFileSync } from "node:child_process";\nexport const f = () => ${call};\n`;
    failsWith(repo({ "src/b.mjs": src }), "R15", /bare executable name/);
  }
  const ok = `import { spawn } from "node:child_process";\nexport const f = (exe) => [spawn(exe, []), spawn("C:/Windows/explorer.exe", []), spawn(process.execPath, [])];\n`;
  assert.equal(run(repo({ "src/b.mjs": ok }), "R15").exit, 0);
});

test("R15: exec( and shell: true fail; a regex .exec and db.exec do not", () => {
  const exec = 'import { exec } from "node:child_process";\nexport const f = () => exec("dir");\n';
  failsWith(repo({ "src/e.mjs": exec }), "R15", /exec\(/);
  failsWith(repo({ "src/e.mjs": "export const o = { shell: true };\n" }), "R15", /shell: true/);
  const fine = 'export const a = /x/.exec("x");\nexport const b = (db) => db.exec("select 1");\n';
  assert.equal(run(repo({ "src/e.mjs": fine }), "R15").exit, 0);
});

test("R15: a waiver with the finding id passes; the web front end is not scanned", () => {
  const src = 'import { spawn } from "node:child_process";\nexport const f = () => spawn("git", []);\n';
  const dir = repo({
    "src/b.mjs": src,
    "src/web/js/x.js": 'spawn("git", []);\n',
    "deps-policy.json": JSON.stringify({
      waivers: [
        {
          rule: "R15",
          id: "src/b.mjs:git",
          owner: "me",
          reason: "resolved in the automation track",
          expires: "2027-03-31",
        },
      ],
    }),
  });
  const r = run(dir, "R15");
  assert.equal(r.exit, 0, JSON.stringify(r.results));
  assert.equal(has(r, "waived").length, 1);
});

test("R15: a server with no uncaughtException handler fails", () => {
  const main = 'import http from "node:http";\nhttp.createServer(() => {}).listen(0);\n';
  failsWith(repo({ "src/server/main.mjs": main }), "R15", /uncaughtException/);
  assert.equal(
    run(repo({ "src/server/main.mjs": `${main}process.on("uncaughtException", () => {});\n` }), "R15").exit,
    0,
  );
});

test("R15: a server module imported by a module that registers uncaughtException passes; one nobody covers fails", () => {
  // The handler is process-wide: a second server started by the entry (the LAN server of main.mjs) is covered by it.
  const lan = 'import http from "node:http";\nexport const open = () => http.createServer(() => {}).listen(0);\n';
  const entry = 'import { open } from "./lan.mjs";\nprocess.on("uncaughtException", () => {});\nopen();\n';
  assert.equal(run(repo({ "src/server/main.mjs": entry, "src/server/lan.mjs": lan }), "R15").exit, 0);
  const lonely = 'import { open } from "./lan.mjs";\nopen();\n';
  failsWith(repo({ "src/server/main.mjs": lonely, "src/server/lan.mjs": lan }), "R15", /lan\.mjs.*uncaughtException/);
});

// --------------------------------------------------------------------------------------------------------------- R16
test("R16: a missing SECURITY.md or a CODEOWNERS that skips a required path fails", () => {
  failsWith(repo({ "SECURITY.md": null }), "R16", /SECURITY\.md is missing/);
  failsWith(repo({ CODEOWNERS: null }), "R16", /CODEOWNERS is missing/);
  failsWith(repo({ CODEOWNERS: "/package.json @o\n/.github/ @o\n/.npmrc @o\n" }), "R16", /package-lock\.json/);
  failsWith(repo({ CODEOWNERS: "# only a comment\n" }), "R16", /package\.json/);
});

test("R16: branch protection is skipped without GITHUB_TOKEN and read through gh when set", () => {
  const r = run(repo(), "R16");
  assert.equal(r.exit, 0);
  assert.ok(r.results.some((x) => x.status === "skip" && /needs GITHUB_TOKEN/.test(x.message)));
  const env = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" };
  const unprotected = (/** @type {string} */ _c, /** @type {string[]} */ args) => {
    assert.ok(args.join(" ").includes("repos/o/r/branches/main/protection"));
    return { status: 1, stdout: "", stderr: "gh: Branch not protected (HTTP 404)" };
  };
  failsWith(repo(), "R16", /branch protection/i, { env, run: unprotected });
  const protectedOk = () => ({
    status: 0,
    stdout: JSON.stringify({
      required_status_checks: { contexts: ["test"] },
      required_pull_request_reviews: { required_approving_review_count: 1 },
    }),
    stderr: "",
  });
  assert.equal(run(repo(), "R16", { env, run: protectedOk }).exit, 0);
});

// ------------------------------------------------------------------------------------------------------------------ CLI
test("CLI: exit 0 on a good repository, 1 on a failing rule, 2 on an unknown rule; --json prints parseable results", () => {
  const good = repo();
  const call = (/** @type {string[]} */ ...a) =>
    spawnSync(process.execPath, [SCRIPT, "--root", good, "--local", ...a], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_TOKEN: "" },
    });
  const ok = call("--check", "all");
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const json = JSON.parse(call("--check", "R3", "--json").stdout);
  assert.equal(json.exit, 0);
  assert.ok(Array.isArray(json.results));
  const bad = spawnSync(
    process.execPath,
    [SCRIPT, "--root", repo({ SECURITY: null, "SECURITY.md": null }), "--local", "--check", "R16"],
    { encoding: "utf8", env: { ...process.env, GITHUB_TOKEN: "" } },
  );
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /R16.*SECURITY\.md/);
  assert.equal(call("--check", "R99").status, 2);
});

test("an expired waiver in deps-policy.json fails whatever rule it names, as a policy error", () => {
  const dir = repo({
    "deps-policy.json": JSON.stringify({
      waivers: [{ rule: "R2", id: "x", owner: "me", reason: "r", expires: "2026-11-01" }],
    }),
  });
  const r = runChecks({ root: dir, rules: ["all"], local: true, now: NOW, env: {}, run: noRun });
  assert.equal(r.exit, 1);
  assert.ok(r.results.some((x) => x.status === "fail" && /expired/.test(x.message)));
});
