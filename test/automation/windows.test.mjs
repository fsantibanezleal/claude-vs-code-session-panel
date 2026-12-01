// Window resolution from VS Code's own state (src/automation/windows.mjs): pure functions, no UI.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import {
  fileUriToPath,
  ownerWindowFor,
  parseJsonc,
  titleCore,
  titleMatchesLabel,
  windowsFromState,
} from "../../src/automation/windows.mjs";

test("parseJsonc: comments, trailing commas, and comment markers inside strings", () => {
  const j = /** @type {{ folders: { path: string, name?: string }[], settings: { url: string } }} */ (
    parseJsonc(`\uFEFF{
    // line comment
    "folders": [ { "path": "../a" }, /* block */ { "path": "b//c", "name": "x /* not a comment */" }, ],
    "settings": { "url": "https://example.test/x", },
  }`)
  );
  assert.equal(j.folders.length, 2);
  assert.equal(j.folders[1].path, "b//c");
  assert.equal(j.folders[1].name, "x /* not a comment */");
  assert.equal(j.settings.url, "https://example.test/x");
  assert.throws(() => parseJsonc("{ nope }"));
});

test("fileUriToPath: encoded drive letters and spaces, non-file URIs refused", () => {
  assert.equal(
    fileUriToPath("file:///d%3A/work/my%20ws/team.code-workspace"),
    path.resolve("d:/work/my ws/team.code-workspace"),
  );
  assert.equal(fileUriToPath("vscode-remote://ssh/x"), null);
  assert.equal(fileUriToPath(undefined), null);
});

const STATE = {
  windowsState: {
    lastActiveWindow: {
      workspaceIdentifier: { id: "1", configURIPath: "file:///d%3A/work/manage/team.code-workspace" },
    },
    openedWindows: [
      { workspaceIdentifier: { id: "1", configURIPath: "file:///d%3A/work/manage/team.code-workspace" } },
      { folder: "file:///d%3A/work/solo-repo" },
      { workspaceIdentifier: { id: "3", configURIPath: "file:///d%3A/work/manage/broken.code-workspace" } },
      { backupPath: "empty window" },
    ],
  },
};
const FILES = {
  [path.resolve("d:/work/manage/team.code-workspace")]:
    `{ "folders": [ { "path": "../api" }, { "path": "../web", }, { "uri": "file:///d%3A/other/lib" } ] }`,
};
/** @param {string} f */
const readText = (f) => {
  if (!(f in FILES)) throw new Error("ENOENT");
  return FILES[f];
};

test("windowsFromState: workspace and folder windows, relative and URI folders, duplicates and unreadable files", () => {
  const w = windowsFromState(STATE, readText);
  assert.deepEqual(
    w.map((x) => x.label),
    ["team (Workspace)", "solo-repo", "broken (Workspace)"],
  );
  assert.deepEqual(w[0].folders, [
    path.resolve("d:/work/api"),
    path.resolve("d:/work/web"),
    path.resolve("d:/other/lib"),
  ]);
  assert.deepEqual(w[1].folders, [path.resolve("d:/work/solo-repo")]);
  assert.deepEqual(w[2].folders, [], "an unreadable workspace file still names its window");
  assert.deepEqual(windowsFromState({}, readText), []);
});

test("ownerWindowFor: the window holding the cwd, deepest folder wins, ties and misses give null", () => {
  const w = windowsFromState(STATE, readText);
  assert.equal(ownerWindowFor("d:/work/api/src", w)?.label, "team (Workspace)");
  assert.equal(ownerWindowFor("D:\\WORK\\API", w)?.label, "team (Workspace)", "case and slash style do not matter");
  assert.equal(ownerWindowFor("d:/work/solo-repo", w)?.label, "solo-repo");
  assert.equal(ownerWindowFor("d:/work/apis", w), null, "a sibling folder with a longer name is not inside");
  assert.equal(ownerWindowFor("d:/elsewhere", w), null);
  assert.equal(ownerWindowFor(null, w), null);
  const tie = [
    { label: "a", folders: [path.resolve("d:/x")] },
    { label: "b", folders: [path.resolve("d:/x")] },
  ];
  assert.equal(ownerWindowFor("d:/x/y", tie), null, "two windows with the same folder: never guess");
  const nested = [
    { label: "outer", folders: [path.resolve("d:/x")] },
    { label: "inner", folders: [path.resolve("d:/x/y")] },
  ];
  assert.equal(ownerWindowFor("d:/x/y/z", nested)?.label, "inner");
});

test("titleMatchesLabel and titleCore: default title, profile name, Insiders, administrator suffix", () => {
  assert.equal(
    titleCore("Sample Project - alpha (Workspace) - Visual Studio Code"),
    "Sample Project - alpha (Workspace)",
  );
  assert.equal(titleCore("x - y - Visual Studio Code - Insiders [Administrator]"), "x - y");
  assert.ok(titleMatchesLabel("Sample Project - alpha (Workspace) - Visual Studio Code", "alpha (Workspace)"));
  assert.ok(
    titleMatchesLabel("A - b - c - team (Workspace) - Work - Visual Studio Code", "team (Workspace)"),
    "with a profile name after it",
  );
  assert.ok(titleMatchesLabel("team (Workspace) - Visual Studio Code", "team (Workspace)"), "no editor open");
  assert.ok(!titleMatchesLabel("Sample Project - alpha (Workspace) - Visual Studio Code", "beta (Workspace)"));
  assert.ok(!titleMatchesLabel("anything", null));
});
