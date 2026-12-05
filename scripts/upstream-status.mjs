#!/usr/bin/env node
/**
 * What upstream has that this branch has not taken yet.
 *
 *   node scripts/upstream-status.mjs [--remote <name>] [--into <ref>] [--no-fetch] [--json]
 *
 * The upstream remote is the one whose URL is the `repository.url` of package.json (override with --remote). The
 * script fetches it (unless --no-fetch), then lists, for every branch of that remote, the commits that are not
 * ancestors of --into (default HEAD), newest first, with the files each one touches. A ported commit stops being listed
 * once the port records upstream as merged (`git merge -s ours <remote>/<branch>` after the hand port).
 *
 * Exit codes: 0 nothing new, 1 upstream has commits to review, 2 usage or git error.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveExecutable } from "../src/panel-cli/escalation.mjs";

/**
 * @typedef {{ sha: string, date: string, author: string, subject: string, files: string[] }} UpstreamCommit
 * @typedef {{ branch: string, head: string, commits: UpstreamCommit[] }} UpstreamBranch
 * @typedef {{ remote: string, url: string, into: string, intoHead: string, branches: UpstreamBranch[] }} UpstreamStatus
 */

/** @param {string} url */
const normUrl = (url) =>
  url
    .trim()
    .replace(/^git\+/, "")
    .replace(/\.git$/, "")
    .replace(/^git@github\.com:/, "https://github.com/")
    .toLowerCase();

/**
 * @param {string} cwd
 * @returns {(args: string[]) => string}
 */
function gitIn(cwd) {
  const r = resolveExecutable("git", [], cwd, process.env);
  if (!r.ok) throw new Error(r.reason);
  const exe = r.exe;
  return (args) =>
    execFileSync(exe, args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).trimEnd();
}

/**
 * The remote whose fetch URL matches package.json's repository URL.
 * @param {(args: string[]) => string} git
 * @param {string} cwd
 * @returns {string | null}
 */
export function upstreamRemote(git, cwd) {
  let want = "";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8"));
    const repo = pkg?.repository;
    want = normUrl(typeof repo === "string" ? repo : String(repo?.url ?? ""));
  } catch {
    return null;
  }
  if (!want) return null;
  for (const name of git(["remote"]).split("\n").filter(Boolean)) {
    const url = git(["remote", "get-url", name]);
    if (normUrl(url) === want) return name;
  }
  return null;
}

/**
 * @param {{ cwd: string, remote?: string, into?: string, fetch?: boolean }} o
 * @returns {UpstreamStatus}
 */
export function upstreamStatus(o) {
  const git = gitIn(o.cwd);
  const remote = o.remote ?? upstreamRemote(git, o.cwd);
  if (!remote) throw new Error("no upstream remote: none matches package.json repository.url (pass --remote)");
  const url = git(["remote", "get-url", remote]);
  if (o.fetch !== false) git(["fetch", "--prune", "--quiet", remote]);
  const into = o.into ?? "HEAD";
  const intoHead = git(["rev-parse", "--verify", `${into}^{commit}`]);
  const refs = git(["for-each-ref", "--format=%(refname:short) %(objectname)", `refs/remotes/${remote}/`])
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split(" "))
    .filter(([name]) => name !== `${remote}/HEAD` && name !== remote);
  /** @type {UpstreamBranch[]} */
  const branches = [];
  for (const [name = "", head = ""] of refs) {
    // The separator opens each record: --name-only prints the files after the formatted line.
    const log = git(["log", "--format=%x1e%H%x1f%cI%x1f%an%x1f%s", "--name-only", `${intoHead}..${head}`]);
    const commits = log
      .split("\x1e")
      .map((chunk) => chunk.trim())
      .filter(Boolean)
      .map((chunk) => {
        const [meta = "", ...rest] = chunk.split("\n");
        const [sha = "", date = "", author = "", subject = ""] = meta.split("\x1f");
        return { sha, date, author, subject, files: rest.map((f) => f.trim()).filter(Boolean) };
      });
    branches.push({ branch: name.slice(remote.length + 1), head, commits });
  }
  branches.sort((a, b) => a.branch.localeCompare(b.branch));
  return { remote, url, into, intoHead, branches };
}

/** @param {UpstreamStatus} s */
export function formatStatus(s) {
  const out = [`upstream ${s.remote} (${s.url}) against ${s.into} ${s.intoHead.slice(0, 7)}`];
  for (const b of s.branches) {
    out.push(`  ${b.branch} ${b.head.slice(0, 7)}: ${b.commits.length ? `${b.commits.length} to review` : "taken"}`);
    for (const c of b.commits) {
      out.push(`    ${c.sha.slice(0, 7)} ${c.date.slice(0, 10)} ${c.subject}`);
      for (const f of c.files) out.push(`        ${f}`);
    }
  }
  return out.join("\n");
}

/** @param {string[]} argv */
function main(argv) {
  /** @type {{ cwd: string, remote?: string, into?: string, fetch?: boolean }} */
  const o = { cwd: process.cwd() };
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--remote") o.remote = argv[++i];
    else if (a === "--into") o.into = argv[++i];
    else if (a === "--no-fetch") o.fetch = false;
    else if (a === "--json") json = true;
    else {
      console.error(`upstream-status: unknown argument ${a}`);
      return 2;
    }
  }
  try {
    const s = upstreamStatus(o);
    console.log(json ? JSON.stringify(s, null, 2) : formatStatus(s));
    return s.branches.some((b) => b.commits.length) ? 1 : 0;
  } catch (e) {
    console.error(`upstream-status: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
