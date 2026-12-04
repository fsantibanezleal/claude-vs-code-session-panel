# Dependencies and supply-chain policy

The panel server, the CLI and the scripts have **no runtime dependencies**: they use Node built-ins only
(`node:sqlite`, `node:http`, `node:child_process`...). The one runtime dependency of the suite is `zod`, used only by
`packages/contracts` (the schemas of the API). The development tools below are installed from `package-lock.json` only. Sixteen
rules (R1 to R16) keep it that way; `scripts/check-supply-chain.mjs` enforces every one that can run locally or in CI
(`npm run check:supply` offline, `node scripts/check-supply-chain.mjs --check all` in CI), and the CI workflow
(`.github/workflows/ci.yml`, `osv.yml`) runs the rest. Rules in the table are the policy; the script and its tests
(`test/scripts/check-supply-chain.test.mjs`) are the proof that each one bites.

## Inventory (rule R1)

A runtime dependency needs an entry here before it is merged: what it replaces, size, maintainers, licence, install
scripts, provenance, advisory history. Today there is one (`zod`, in `packages/contracts`). Every package in `dependencies` must appear below in
backticks or `scripts/check-supply-chain.mjs` fails (R1).

### Runtime dependencies (exact versions, `dependencies` of a workspace package)

| Package | Version | Where                | What it replaces                                                                                                                                                                                       | Unpacked size                                                                                                                     | Maintainers    | Licence | Install scripts                                                                                                                   | Provenance (checked 2026-12-03)                                                                                | Advisories                                               |
| ------- | ------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `zod`   | 4.6.7   | `packages/contracts` | A hand-rolled validator and the JSDoc typedefs duplicated between server and front end: one schema gives the runtime check, the inferred TypeScript type and the JSON Schema export (`z.toJSONSchema`) | 6.1 MB on disk (the published package ships CJS, ESM and type files; the contracts load a small part), no dependencies of its own | 1 (colinhacks) | MIT     | none (`npm view` lists only `test`, `build`, `clean`, `postbuild`, `prepublishOnly`; no `preinstall`, `install` or `postinstall`) | npm provenance attestation present; `npm audit signatures` verified the registry signature and the attestation | none (`npm audit` reports 0 vulnerabilities, 2026-12-03) |

Zod 4.6.7 was published 2026-10-12, 52 days before it was added, well past the 7 day cooldown (R6). It adds one lockfile
entry (`node_modules/zod`) and no transitive package.

### Development dependencies (exact versions, `devDependencies`)

| Package          | Version | Why                                                                                              | Unpacked size                                                                                                                        | Licence           | Install scripts | Provenance (checked 2026-12-02)                                                       |
| ---------------- | ------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | --------------- | ------------------------------------------------------------------------------------- |
| `@biomejs/biome` | 2.6.9   | Lint and format (`npm run lint`, `npm run format`)                                               | 1.1 MB, plus the platform binary `@biomejs/cli-win32-x64` (120.8 MB, optional dependency, Linux and macOS binaries are optional too) | MIT OR Apache-2.0 | none            | npm provenance attestation present (SLSA v1) on the package and on the Windows binary |
| `@types/node`    | 22.20.7 | Node types, on the lowest supported engine line (22), for the JSDoc type check                   | 2.4 MB                                                                                                                               | MIT               | none            | none published; registry signature verified                                           |
| `typescript`     | 7.0.2   | `tsc` type check of the JavaScript (checkJs, `strict`) and of the web code (`npm run typecheck`) | 2.5 MB, plus the platform package `@typescript/typescript-<platform>` (optional dependency)                                          | Apache-2.0        | none            | none found for the wrapper package; registry signature verified                       |

The lockfile has 34 third-party entries (the three packages, their optional platform binaries, `undici-types`); all
are from `https://registry.npmjs.org/` with an integrity hash, none has an install script, every licence is MIT,
Apache-2.0 or a dual of them. `npm audit signatures` verified the registry signatures of the 6 packages installed on
Windows and 2 attestations.

Non-npm tool: **PSScriptAnalyzer 1.25.0** (PowerShell Gallery), development only, for `npm run lint:ps`. The gallery has
no lockfile: CI installs the exact version without trusting the gallery globally and verifies the Authenticode
signature of every DLL (R14).

## The rules

| Rule                         | Policy                                                                                                                                                                                                                                                    | Enforced by                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| R1 Zero-dependency default   | Built-ins first; a runtime dependency is justified in this file                                                                                                                                                                                           | script: `dependencies` keys against the backticked names here                                      |
| R2 Add-a-dependency gate     | Licence in MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC (an `OR` expression passes when one side does); no install script unless allowlisted; `npm audit` clean; provenance or a waiver; maintainers and transitive count recorded in the table above | script: lockfile licences; R5 for scripts; R7, R8                                                  |
| R3 Exact pins                | Exact versions in every manifest (no `^`, `~`, `*`, `latest`, URL, git or file spec); `engines.node` floor at the first version where each built-in is usable (22.13.0 for `node:sqlite`)                                                                 | script: all manifests, the built-in floor table                                                    |
| R4 Lockfile integrity        | `package-lock.json` committed; every entry has `integrity` and a `resolved` URL on `https://registry.npmjs.org/`; CI installs with `npm ci` only                                                                                                          | script: lockfile walk, workflow text, and (online) drift against `npm install --package-lock-only` |
| R5 No install-time code      | `.npmrc` `ignore-scripts=true`, `save-exact=true`, `engine-strict=true`; a package that needs an install script goes in `installScriptAllowlist` of `deps-policy.json` with a reason                                                                      | script                                                                                             |
| R6 Cooldown                  | `.npmrc` `min-release-age=7` (npm 11.12.1 turns it into `before` = now minus 7 days) and Dependabot `cooldown.default-days: 7`                                                                                                                            | script; online: the publish time of every locked release                                           |
| R7 Audit gate                | `npm audit --omit=dev --audit-level=low` and `npm audit --audit-level=high` in CI; a waiver needs an advisory id, an owner, a reason and an expiry date                                                                                                   | CI; script: waivers valid, workflow steps present, online audit                                    |
| R8 Signatures and provenance | `npm audit signatures` on the Linux and Windows runners; every runtime dependency carries provenance or a waiver                                                                                                                                          | CI; script (online)                                                                                |
| R9 Actions and tokens        | Every `uses:` is a full commit SHA with the tag in a comment; top-level `permissions: contents: read`; `persist-credentials: false`; no `pull_request_target`; no `github.event.*`, `github.head_ref` or `inputs.*` inside `run:`                         | script: workflow parser                                                                            |
| R10 Update cadence           | Dependabot weekly for npm and github-actions; drop a Node line 90 days before its end of life, add a new LTS line within 60 days                                                                                                                          | script: dependabot.yml and the Node schedule table (read 2026-12-02)                               |
| R11 Release pipeline         | Publishing only from CI with trusted publishing (`id-token: write`), a protected `environment:` and no stored npm token                                                                                                                                   | script (not applicable until a publish workflow exists)                                            |
| R12 SBOM                     | A CycloneDX SBOM per tag from `npm sbom --sbom-format cyclonedx --sbom-type application --package-lock-only`, uploaded as an artifact, component count equal to the lockfile                                                                              | CI `sbom` job; script                                                                              |
| R13 Vulnerability scan       | OSV-Scanner over `package-lock.json` on pull requests and weekly                                                                                                                                                                                          | `.github/workflows/osv.yml`                                                                        |
| R14 Non-npm tools            | Exact version, no globally trusted gallery, Authenticode `Valid` (the module's own DLLs signed by Microsoft Corporation)                                                                                                                                  | CI step; script checks the step                                                                    |
| R15 Executables and server   | No shell except an opt-in setting, no bare executable name, an `error` handler on every `createReadStream`, an `uncaughtException` handler in a server, a CSP with frame protection, Host, Origin and `Sec-Fetch-Site` checks                             | script: source scan; `test/server/http-security.test.mjs`                                          |
| R16 Repository hygiene       | `SECURITY.md`, `CODEOWNERS` covering `package.json`, `package-lock.json`, `.github/` and `.npmrc`, branch protection with CI checks and one review                                                                                                        | script; branch protection read through the GitHub API when `GITHUB_TOKEN` is set                   |

R13 note: OSV-Scanner supports `package-lock.json` (its "supported lockfiles" page, read 2026-12-02) and publishes
reusable workflows pinned in `osv.yml` to the commit of tag v2.7.0, so it is adopted; no TODO is recorded.

## deps-policy.json

```json
{
  "waivers": [{ "rule": "R15", "id": "src/x.mjs:git", "owner": "...", "reason": "...", "expires": "2027-03-31" }],
  "installScriptAllowlist": [{ "package": "name", "reason": "...", "owner": "..." }]
}
```

A waiver turns one failure (identified by `rule` and `id`) into "waived" until its `expires` date; an expired,
incomplete or ownerless waiver fails R7 and waives nothing. Ids: an advisory id (`GHSA-...`) for R7, `name@version`
for R2, R6 and R8, `file:literal` (the executable name, `exec`, `shell`, `createReadStream`, `uncaughtException`) for
R15. Current waivers are the bare Windows executable names (`powershell.exe`, `explorer.exe`, `git`) that the
automation code starts, and the opt-in shell of the escalation command; each carries its reason and expiry.

## Adding a dependency

1. Look for a Node built-in first. If none, add a row to the table above (what it replaces, size, maintainers,
   licence, install scripts, provenance, advisories) in the same pull request.
2. `npm install --save-exact <name>@<version>` (the `.npmrc` refuses scripts, saves exact versions and refuses a
   release younger than 7 days).
3. `npm run check:supply` offline, then CI runs the full policy. A needed install script goes in the allowlist with a
   reason.
