// prInfo: the state of a list of cited pull requests, read only (upstream 03d684c, src/git.mjs). Only invalid
// citations here, so no gh or az process starts.
import assert from "node:assert/strict";
import { test } from "node:test";

const G = await import("../../src/integrations/git.mjs");

test("prInfo ignores missing lists and citations that are not a pull request of a known provider", () => {
  assert.deepEqual(G.prInfo(undefined), {});
  assert.deepEqual(G.prInfo([]), {});
  const bad = [
    { provider: "github", repo: "a/b", id: "x1" },
    { provider: "github", repo: "ab", id: 1 },
    { provider: "ado", repo: "r", id: 1, org: "https://evil.example/x" },
    { provider: "ado", repo: "r/s", id: 1, org: "https://dev.azure.com/x" },
    null,
  ];
  assert.deepEqual(G.prInfo(/** @type {never} */ (bad)), {});
});

test("gitInfo keeps its answer shape and takes its pull request part from prInfo", () => {
  const out = G.gitInfo([{ prs: [{ provider: "github", repo: "nope", id: 1 }] }]);
  assert.deepEqual(out, { repos: {}, prs: {} });
});
