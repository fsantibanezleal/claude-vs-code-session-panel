# Security policy

## Reporting a vulnerability

Report it privately through GitHub security advisories of this repository
(Security tab, "Report a vulnerability"): <https://github.com/JosephFloresA/claude-vs-code-session-panel/security/advisories/new>.
Do not open a public issue for it. Include the version (`package.json`), what you did, what happened and what you expected.
A report is acknowledged within 7 days; a fix or a written decision follows as soon as it is understood.

## Supported versions

Only the latest release and the `main` branch receive fixes. The project is pre-1.0 (`0.x`): there is no long-term
support line.

## What is in scope

- The local server (`src/server`): it listens on `127.0.0.1` only. In scope: the Host, Origin and `Sec-Fetch-Site`
  checks, the write token, the content security policy and frame headers of the pages, file serving of generated
  files, request size limits, and anything that lets a web page or another local user act through the panel.
- The command-line interface (`src/cli`, `claude-sessions`) and the panel-owned sessions (`src/panel-cli`), including
  the escalation verification command (it runs without a shell unless `escalation.shellCommands` is switched on).
- The MCP server, when the suite ships it (it is not part of this tree yet).

## What is out of scope

- A process running as the same Windows user as the panel can already read the user's files and start `claude`:
  that is not a vulnerability of the panel. A different local user on the same machine reaching the panel is in scope.
- Vulnerabilities of Claude Code, VS Code, Node.js or a dependency: report them upstream (a dependency advisory that
  the panel does not mitigate is welcome here too).
- Denial of service that needs write access to the user's own Claude data folder.

## Supply chain

The dependency policy (exact pins, no install scripts, 7-day cooldown, audit and signature gates, actions pinned by
commit SHA) is in [docs/dependencies.md](docs/dependencies.md) and enforced by `scripts/check-supply-chain.mjs` in CI.
