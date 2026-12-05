// scripts/upstream-status.mjs on throwaway repositories: an "upstream" repository, a clone of it, new upstream commits
// on two branches, then the hand port recorded with `git merge -s ours`, after which nothing is listed any more.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatStatus, upstreamRemote, upstreamStatus } from "../../scripts/upstream-status.mjs";
import { resolveExecutable } from "../../src/panel-cli/escalation.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/upstream-status.mjs", import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "upstream-status-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const found = resolveExecutable("git", [], TMP, process.env);
if (!found.ok) throw new Error(found.reason);
const GIT = found.exe;
const who = ["t", "example.invalid"].join("@");
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: who,
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: who,
  GIT_CONFIG_NOSYSTEM: "1",
};
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync(GIT, args, { cwd, encoding: "utf8", env: ENV, windowsHide: true }).trim();
/** @param {string} repo @param {string} file @param {string} msg */
function commit(repo, file, msg) {
  fs.writeFileSync(path.join(repo, file), `${msg}\n`);
  git(repo, "add", "--", file);
  git(repo, "commit", "-q", "-m", msg);
  return git(repo, "rev-parse", "HEAD");
}
/** @param {string} cwd @param {string[]} args */
const cli = (cwd, ...args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: ENV, windowsHide: true });

test("the upstream remote is the one whose URL is package.json's repository.url", () => {
  const repo = path.join(TMP, "detect");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(
    path.join(repo, "package.json"),
    JSON.stringify({ repository: { type: "git", url: "git+https://github.com/Demo/Panel.git" } }),
  );
  git(repo, "remote", "add", "fork", "https://github.com/someone/panel.git");
  git(repo, "remote", "add", "up", "https://github.com/demo/panel");
  assert.equal(
    upstreamRemote((args) => git(repo, ...args), repo),
    "up",
  );
  git(repo, "remote", "remove", "up");
  assert.equal(
    upstreamRemote((args) => git(repo, ...args), repo),
    null,
  );
});

test("new upstream commits are listed per branch with their files until the port records them as merged", () => {
  const up = path.join(TMP, "up");
  fs.mkdirSync(up);
  git(up, "init", "-q", "-b", "main");
  const c1 = commit(up, "a.txt", "first");
  const mine = path.join(TMP, "mine");
  git(TMP, "clone", "-q", up, mine);
  commit(mine, "ours.txt", "our own change");

  const c2 = commit(up, "b.txt", "second on main");
  git(up, "switch", "-q", "-c", "feat", c1);
  const c3 = commit(up, "c.txt", "a feature");
  git(up, "switch", "-q", "main");

  const s = upstreamStatus({ cwd: mine, remote: "origin" });
  assert.equal(s.remote, "origin");
  assert.deepEqual(
    s.branches.map((b) => [b.branch, b.commits.map((c) => [c.sha, c.subject, c.files])]),
    [
      ["feat", [[c3, "a feature", ["c.txt"]]]],
      ["main", [[c2, "second on main", ["b.txt"]]]],
    ],
  );
  assert.match(formatStatus(s), /main [0-9a-f]{7}: 1 to review/);
  const before = cli(mine, "--remote", "origin", "--no-fetch");
  assert.equal(before.status, 1, before.stderr);
  assert.match(before.stdout, /second on main/);

  git(mine, "merge", "-q", "-s", "ours", "--no-edit", "origin/main", "origin/feat");
  const s2 = upstreamStatus({ cwd: mine, remote: "origin", fetch: false });
  assert.deepEqual(
    s2.branches.map((b) => [b.branch, b.commits.length]),
    [
      ["feat", 0],
      ["main", 0],
    ],
  );
  assert.match(formatStatus(s2), /main [0-9a-f]{7}: taken/);
  const json = cli(mine, "--remote", "origin", "--no-fetch", "--json");
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).branches.length, 2);
});

test("an unknown argument or a missing remote is exit 2 with the reason", () => {
  const bad = cli(TMP, "--frobnicate");
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown argument --frobnicate/);
  const repo = path.join(TMP, "noremote");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ repository: "https://github.com/demo/panel" }));
  const none = cli(repo, "--no-fetch");
  assert.equal(none.status, 2);
  assert.match(none.stderr, /no upstream remote/);
});
