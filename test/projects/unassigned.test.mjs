// Tests of the "sueltos" index (chats without a project) and of how incognito chats stay out of the projects
// (upstream 4cac045, 1dab2d1; test/sueltos.test.mjs there). They run on temporary folders: never the real projects
// folder nor the real ~/.claude.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "unassigned-test-"));
const HOME = path.join(DIR, "claude");
process.env.PANEL_PROJECTS_DIR = path.join(DIR, "projects");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DATA_DIR = path.join(DIR, "data");
process.env.PANEL_PROJECTS_GIT = "0";
process.env.PANEL_SCRIBE = "0";
process.env.CLAUDE_CONFIG_DIR = HOME;
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(process.env.PANEL_PROJECTS_DIR, { recursive: true });
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const PROJECTS = process.env.PANEL_PROJECTS_DIR;
const { listProjects, UNASSIGNED } = await import("../../src/projects/model.mjs");
const C = await import("../../src/projects/changes.mjs");
const { suggestAssignments } = await import("../../src/projects/suggest.mjs");
const S = await import("../../src/projects/unassigned.mjs");

/** @typedef {import("../../src/projects/model.mjs").SessionRow} SessionRow */

/**
 * Session stubs with only the fields these tests need, as the rows the project code reads.
 * @param {object[]} stubs
 * @returns {SessionRow[]}
 */
const asRows = (stubs) => /** @type {SessionRow[]} */ (/** @type {unknown} */ (stubs));
/** Ids built at run time (eight equal characters, so the first eight stay distinct in the index). @param {string | number} n */
const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
/** @param {string | number} n @param {Record<string, unknown>} [o] */
const ses = (n, o = {}) => ({
  session_id: id(n),
  title: `chat ${n}`,
  state: "cerrada",
  pid: null,
  last_activity: "2026-11-30T10:00:00Z",
  first_prompt: "",
  ...o,
});
/** @param {string} slug */
const unassignedOf = (slug, stubs = /** @type {object[]} */ ([])) => {
  const p = listProjects(asRows(stubs)).projects.find((x) => x.slug === slug);
  assert.ok(p, `project ${slug} is listed`);
  return p;
};
/** @param {string} rel */
const readProject = (rel) => fs.readFileSync(path.join(PROJECTS, ...rel.split("/")), "utf8");

test("listProjects: sueltos takes what no project took; an incognito chat enters none", () => {
  assert.equal(C.createProject("proy_x", "Proyecto X").ok, true);
  assert.equal(S.ensureUnassigned(), true);
  assert.equal(S.ensureUnassigned(), false);
  const stubs = [
    ses(1, { first_prompt: "Proyecto proy_x: revisar" }),
    ses(2, { first_prompt: "pregunta suelta" }),
    ses(3, { first_prompt: "[incognito] algo privado que nombra proy_x", incognito: true }),
    ses(4, { first_prompt: "[Incógnito] sin la marca calculada" }),
  ];
  const sessions = asRows(stubs);
  const fl = listProjects(sessions);
  const px = fl.projects.find((p) => p.slug === "proy_x");
  const sp = fl.projects.find((p) => p.slug === UNASSIGNED);
  assert.ok(px && sp);
  assert.deepEqual(
    px.chats.map((c) => c.session_id),
    [id(1)],
  );
  assert.deepEqual(
    sp.chats.map((c) => c.session_id),
    [id(2)],
  );
  assert.equal(sp.chats[0]?.via, "suelto");
  assert.equal(sp.sueltos, true);
  const a = suggestAssignments(sessions, fl);
  assert.equal(a[id(1)]?.project, "proy_x");
  assert.equal(a[id(2)]?.project, null, "sueltos is not an owner: the suggestions go on");
  assert.deepEqual(a[id(3)], { project: null, incognito: true, sugerencias: [] });
  assert.deepEqual(a[id(4)], { project: null, incognito: true, sugerencias: [] });
  // Assigned to another project: it leaves sueltos.
  assert.equal(C.assignSession("proy_x", id(2)).ok, true);
  assert.equal(unassignedOf(UNASSIGNED, stubs).chats.length, 0);
  C.unassignSession(id(2));
});

test("an incognito chat cannot be assigned to a project by hand (POST /api/flujos/asignar)", async () => {
  const { createRouter, send } = await import("../../src/server/http.mjs");
  const projectRoutes = await import("../../src/server/routes/projects.mjs");
  const { isIncognito } = await import("../../src/sessions/index.mjs");
  assert.equal(isIncognito({ first_prompt: "  [INCOGNITO] x" }), true);
  assert.equal(isIncognito({ first_prompt: "incognito" }), false);
  assert.equal(isIncognito({ incognito: true }), true);
  assert.equal(isIncognito(null), false);
  const tdir = path.join(HOME, "projects", "c--repo3");
  fs.mkdirSync(tdir, { recursive: true });
  const secret = id(8);
  const normal = id(9);
  for (const [sid, text] of [
    [secret, "[incognito] algo privado"],
    [normal, "una pregunta normal"],
  ]) {
    fs.writeFileSync(
      path.join(tdir, `${sid}.jsonl`),
      `${JSON.stringify({ type: "user", message: { content: text } })}
`,
    );
  }
  const router = createRouter({ token: { check: () => true } });
  projectRoutes.register(router);
  const server = http.createServer(async (req, res) => {
    if (!(await router.handle(req, res, new URL(req.url ?? "/", "http://127.0.0.1"))))
      send(res, 404, "text/plain", "no");
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(undefined)));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const post = async (/** @type {string} */ session) => {
      const res = await fetch(`http://127.0.0.1:${address.port}/api/flujos/asignar`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session, project: "proy_x" }),
      });
      return /** @type {{ ok?: boolean, reason?: string }} */ (await res.json());
    };
    assert.deepEqual(await post(secret), { ok: false, reason: "incognito" });
    assert.equal((await post(normal)).ok, true);
    assert.equal(
      listProjects([]).projects.some((p) => p.asignadas.some((a) => a.id === secret)),
      false,
    );
    C.unassignSession(normal);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(tdir, { recursive: true, force: true }); // later tests seed from every transcript of the home
  }
});

test("building: ordered index, card with thread table, complete map and by-repo fallback", () => {
  const items = {
    [id("a")]: { fecha: "2026-11-01T12:00:00Z", repo: "repo1", tema: "Permisos UC", resumen: "pidió | MANAGE" },
    [id("b")]: { fecha: "2026-11-20T12:00:00Z", repo: "repo1", titulo: "sin resumir aún" },
    [id("c")]: { fecha: "2026-10-02T12:00:00Z", repo: null, tema: "VIGO", resumen: "recomendador" },
  };
  const ind = S.buildIndex(items, "2026-11-30 10:00");
  const rows = ind.split("\n").filter((l) => /^\| 20/.test(l));
  assert.equal(rows.length, 3);
  assert.match(rows[0] ?? "", /bbbbbbbb.*\(sin resumir\).*sin resumir aún/);
  assert.match(rows[1] ?? "", /pidió \/ MANAGE/, "the | are escaped");
  const map = S.completeMap(
    "## Mapa por tema\n- **Permisos** (1): x — `aaaaaaaa`\n\n## Posibles proyectos\n- (ninguno)",
    items,
  );
  assert.match(map, /Sin agrupar\*\* \(2\): `bbbbbbbb`, `cccccccc`\n\n## Posibles proyectos/);
  const card = S.buildCard(items, map, "2026-11-30 10:00");
  assert.match(card, /\*\*3 chats sueltos\*\* entre 2026-10-02 y 2026-11-20\. 1 por resumir\./);
  assert.match(card, /\| indice \| — \| 3 chats, uno por fila \| \[hilos\/indice\.md\]\(hilos\/indice\.md\) \|/);
  assert.match(S.mapByRepo(items), /\*\*repo1\*\* \(2\): Permisos UC — `aaaaaaaa`, `bbbbbbbb`/);
});

test("pruneMap: drops the chats that are gone and the groups left empty", () => {
  const items = { [id("a")]: {}, [id("c")]: {} };
  const m =
    "## Mapa por tema\n- **Uno** (2): x — `aaaaaaaa`, `bbbbbbbb`\n- **Dos** (1): y — `dddddddd`\n- **Tres** (1): z — `cccccccc`\n\n## Posibles proyectos\n- (ninguno)";
  assert.equal(
    S.pruneMap(m, items),
    "## Mapa por tema\n- **Uno** (1): x — `aaaaaaaa`\n- **Tres** (1): z — `cccccccc`\n\n## Posibles proyectos\n- (ninguno)",
  );
});

test("readLine and ready", () => {
  assert.deepEqual(S.readLine('ok {"tema": "Wiki ADO", "resumen": "leyó la página"}'), {
    tema: "Wiki ADO",
    resumen: "leyó la página",
  });
  assert.equal(S.readLine("SIN_CAMBIOS"), "SIN_CAMBIOS");
  assert.equal(S.readLine("no sé"), null);
  assert.equal(S.readLine('{"tema": ""}'), null);
  const now = Date.parse("2026-11-30T12:00:00Z");
  const xs = S.ready(
    {
      a: { size: 1000, offset: 0, alive: false, last_activity: "2026-11-30T09:00:00Z" },
      b: { size: 1000, offset: 900, alive: false }, // little new
      c: { size: 1000, offset: 0, alive: true, state: "esperando", last_activity: "2026-11-30T11:59:00Z" }, // too recent
      d: { size: 1000, offset: 0, alive: true, state: "esperando", last_activity: "2026-11-30T11:00:00Z" },
      e: { size: 1000, offset: 0, alive: false, retry_at: now + 1000 },
    },
    now,
  );
  assert.deepEqual(
    xs.map(([k]) => k),
    ["d", "a"],
  );
});

test("unassignedStep: summarizes a chat, writes the index, then the map into the card", async () => {
  const tdir = path.join(HOME, "projects", "c--repo1");
  fs.mkdirSync(tdir, { recursive: true });
  const tp = path.join(tdir, `${id(2)}.jsonl`);
  fs.writeFileSync(tp, `${JSON.stringify({ type: "user", message: { content: "pregunta suelta ".repeat(40) } })}\n`);
  const stubs = [ses(2, { first_prompt: "pregunta suelta", transcript_path: tp, workspace: "repo1" })];
  const sessions = asRows(stubs);
  /** @type {string[]} */
  const calls = [];
  /** @type {import("../../src/projects/unassigned.mjs").UnassignedDeps} */
  const deps = {
    readDelta: (f, off) => {
      const t = fs.readFileSync(f, "utf8");
      return { text: t.slice(off), next: Buffer.byteLength(t) };
    },
    runClaude: async (prompt) => {
      calls.push(prompt);
      return prompt.startsWith("Indice de")
        ? {
            ok: true,
            cost: 0.001,
            text: "## Mapa por tema\n- **Preguntas** (1): dudas — `22222222`\n\n## Posibles proyectos\n- (ninguno)",
          }
        : { ok: true, cost: 0.001, text: '{"tema": "Pregunta suelta", "resumen": "respondió la duda"}' };
    },
    setRunning: () => {},
  };
  assert.equal(await S.unassignedStep(sessions, listProjects(sessions), deps), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0] ?? "", /<primer_mensaje>\npregunta suelta/);
  const ind = readProject(`${UNASSIGNED}/hilos/indice.md`);
  assert.match(ind, /`22222222` \| repo1 \| Pregunta suelta \| respondió la duda \|/);
  // The card is brought up to date with the index (a by-repo map until the topic map arrives).
  assert.match(readProject(`${UNASSIGNED}/ficha.md`), /\*\*1 chats sueltos\*\*[\s\S]*\*\*repo1\*\* \(1\)/);
  // The view shows the chats of the index even when they are out of the 7-day window.
  assert.deepEqual(
    S.unassignedChats([]).map((c) => [c.session_id, c.tema]),
    [[id(2), "Pregunta suelta"]],
  );
  // The next pass has nothing to summarize: the map.
  await S.unassignedStep(sessions, listProjects(sessions), deps);
  assert.equal(calls.length, 2);
  assert.match(readProject(`${UNASSIGNED}/ficha.md`), /\*\*Preguntas\*\* \(1\)/);
  assert.equal(S.unassignedStatus().chats, 1);
  // No change: no new call.
  await S.unassignedStep(sessions, listProjects(sessions), deps);
  assert.equal(calls.length, 2);
  // Assigned to a project: it leaves the index.
  C.assignSession("proy_x", id(2));
  await S.unassignedStep(sessions, listProjects(sessions), deps);
  assert.equal(S.unassignedStatus().chats, 0);
  assert.doesNotMatch(readProject(`${UNASSIGNED}/hilos/indice.md`), /22222222/);
});

test("unassignedStep never indexes an incognito chat", async () => {
  const tdir = path.join(HOME, "projects", "c--repo2");
  fs.mkdirSync(tdir, { recursive: true });
  const tp = path.join(tdir, `${id(7)}.jsonl`);
  fs.writeFileSync(
    tp,
    `${JSON.stringify({ type: "user", message: { content: "[incognito] privado ".repeat(40) } })}\n`,
  );
  const stubs = [ses(7, { first_prompt: "[incognito] privado", transcript_path: tp, workspace: "repo2" })];
  const sessions = asRows(stubs);
  let called = false;
  /** @type {import("../../src/projects/unassigned.mjs").UnassignedDeps} */
  const deps = {
    readDelta: () => ({ text: "", next: 0 }),
    runClaude: async () => {
      called = true;
      return { ok: false, error: "must not run" };
    },
    setRunning: () => {},
  };
  await S.unassignedStep(sessions, listProjects(sessions), deps);
  assert.equal(called, false);
  assert.equal(S.unassignedStatus().chats, 0);
  assert.doesNotMatch(readProject(`${UNASSIGNED}/hilos/indice.md`), /77777777/);
  assert.equal(
    S.unassignedChats([]).some((c) => c.session_id === id(7)),
    false,
  );
});

test("the card of sueltos and the index are written in one commit (writeFilesByScribe)", () => {
  const r = C.writeFilesByScribe(
    UNASSIGNED,
    [
      { rel: "ficha.md", text: "# Ficha · Chats sueltos\n" },
      { rel: "hilos/indice.md", text: "# Hilo: indice\n" },
      { rel: "../evil.md", text: "no" },
      { rel: "hilos/sub/x.md", text: "no" },
    ],
    "resumen_escriba",
    "test",
  );
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.paths.length, 2);
  assert.equal(fs.existsSync(path.join(PROJECTS, "evil.md")), false);
  assert.equal(C.writeFilesByScribe("../x", [], "a").ok, false);
  assert.equal(C.writeFilesByScribe(".hidden", [], "a").ok, false);
});
