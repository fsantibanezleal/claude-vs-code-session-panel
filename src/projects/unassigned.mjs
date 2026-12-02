/**
 * «sueltos»: an index of the chats that belong to no project, to find them when they are many.
 *
 *   sueltos/hilos/indice.md   one row per chat (date, chat, repo, topic, summary). Built in code from the state; the
 *                             topic and the summary of each chat are written by Haiku (one call per chat with
 *                             something new, once it has been IDLE_S without activity or is closed).
 *   sueltos/ficha.md          the map: the chats grouped by topic and the groups that look like a project (Haiku,
 *                             from the index; at most every CARD_EVERY_MS). If it fails, it groups by repo.
 *
 * What is "suelto" is decided by model.listProjects (what no project took, except incognito chats). Assigning a chat to
 * a project from the panel takes it out of the index on the next pass. The first time, the old chats (outside the 7 day
 * window) that belong to no project are seeded too.
 *
 * Runs inside the scribe loop (scribe.mjs), only when there is no thread to summarize, with the scribe's own runner
 * (one call at a time, with its timeout). The texts of the index, the card and the prompts stay in Spanish.
 * State: <projects>/.sueltos.json (the keys are part of the file)
 */
import fs from "node:fs";
import path from "node:path";
import { CLAUDE_HOME, PROJECTS_DIR } from "../config.mjs";
import { collectSessions, openUrl } from "../sessions/index.mjs";
import { localMinute } from "../sessions/text.mjs";
import { writeFilesByScribe } from "./changes.mjs";
import { assignmentMap, listProjects, UNASSIGNED } from "./model.mjs";

/** @typedef {import("./model.mjs").SessionRow} SessionRow */
/** @typedef {import("./model.mjs").ProjectsList} ProjectsList */
/** @typedef {import("./model.mjs").ProjectChat} ProjectChat */
/**
 * What the index remembers of one chat (.sueltos.json, `items`).
 * @typedef {object} UnassignedItem
 * @property {string | null} [transcript]
 * @property {string | null} [fecha] ISO time of the last activity
 * @property {string | null} [repo]
 * @property {string} [titulo]
 * @property {string} [first_prompt]
 * @property {boolean} [alive]
 * @property {string} [state]
 * @property {string | null} [last_activity]
 * @property {number} [offset] how far the transcript was read
 * @property {number} [size]
 * @property {string} [tema] topic, from Haiku
 * @property {string} [resumen] summary, from Haiku
 * @property {number} [cost_usd]
 * @property {string | null} [error]
 * @property {number | null} [retry_at]
 * @property {string} [last_run]
 */
/**
 * The state file.
 * @typedef {object} UnassignedState
 * @property {Record<string, UnassignedItem>} items by session id
 * @property {{ at: string, sembrados: number } | null} antiguos the one-time seeding of old chats
 * @property {number} ficha_at
 * @property {string | null} ficha_firma
 * @property {string | null} indice_firma
 * @property {string} [mapa] the last topic map
 */
/**
 * What the step needs from the scribe: its runner, its transcript reader and a way to say what it is doing.
 * @typedef {object} UnassignedDeps
 * @property {(prompt: string, system: string, timeoutMs: number) => Promise<{ ok: true, text: string, cost: number } | { ok: false, error: string }>} runClaude
 * @property {(file: string, offset: number) => { text: string, next: number }} readDelta
 * @property {(running: import("./model.mjs").ScribeRunning | null) => void} setRunning
 */
/**
 * What GET /api/flujos shows of the index (escriba.sueltos).
 * @typedef {{ chats: number, por_resumir: number, sin_resumir: number, antiguos: UnassignedState["antiguos"], costo_usd: number }} UnassignedStatus
 */

const STATE_FILE = path.join(PROJECTS_DIR, ".sueltos.json");
const IDLE_S = 300,
  MIN_BYTES = 400,
  BACKOFF_MS = 10 * 60_000,
  MAX_CONV = 30_000,
  CARD_EVERY_MS = 10 * 60_000,
  MAP_MAX = 3200;
const BUSY = new Set(["trabajando", "necesita_input"]);
const UNSUMMARIZED = "(sin resumir)";
const EMPTY_MAP = "## Mapa por tema\n- (ninguno)\n\n## Posibles proyectos\n- (ninguno)";

/** @returns {UnassignedState} */
function load() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (s?.items) return s;
  } catch {
    /* new */
  }
  return { items: {}, antiguos: null, ficha_at: 0, ficha_firma: null, indice_firma: null };
}
/** @type {UnassignedState} */
const state = load();
function save() {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), "utf8");
  fs.renameSync(tmp, STATE_FILE);
}

/**
 * @param {unknown} s
 * @param {number} n
 */
const clip = (s, n) => {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
/** @param {unknown} s */
const cell = (s) => clip(s, 400).replace(/\|/g, "/");
/** @param {unknown} iso */
const day = (iso) => String(iso ?? "").slice(0, 10) || "—";
/** @param {string} s */
const signature = (s) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h);
};

// ---------- building (pure, tested in test/projects/unassigned.test.mjs) ----------

/**
 * The index rows, from the most recent to the oldest.
 * @param {Record<string, UnassignedItem>} items
 * @param {string} [date]
 */
export function buildIndex(items, date = localMinute()) {
  const rows = Object.entries(items).sort(([, a], [, b]) => String(b.fecha ?? "").localeCompare(String(a.fecha ?? "")));
  return `# Hilo: indice

- **Qué es:** un chat por fila, los que no son de ningún proyecto. Lo mantiene el escribano; no editar a mano.
- **Actualizado:** ${date} · **Chats:** ${rows.length}
- **Para sacar un chat de aquí:** asígnalo a un proyecto desde el panel.

| Fecha | Chat | Repo | Tema | Resumen |
|---|---|---|---|---|
${rows.map(([sid, it]) => `| ${day(it.fecha)} | \`${sid.slice(0, 8)}\` | ${cell(it.repo ?? "—")} | ${cell(it.tema ?? UNSUMMARIZED)} | ${cell(it.resumen ?? it.titulo ?? "")} |`).join("\n")}
`;
}

/**
 * The fallback map (no model): by repo.
 * @param {Record<string, UnassignedItem>} items
 */
export function mapByRepo(items) {
  /** @type {Map<string, [string, UnassignedItem][]>} */
  const groups = new Map();
  for (const [sid, it] of Object.entries(items)) {
    const k = it.repo || "(sin repo)";
    const group = groups.get(k) ?? [];
    group.push([sid, it]);
    groups.set(k, group);
  }
  const lines = [...groups]
    .sort((a, b) => b[1].length - a[1].length)
    .map(
      ([repo, xs]) =>
        `- **${repo}** (${xs.length}): ${clip([...new Set(xs.map(([, it]) => it.tema).filter((t) => t && t !== UNSUMMARIZED))].join(", ") || "sin resumir", 140)} — ${xs.map(([sid]) => `\`${sid.slice(0, 8)}\``).join(", ")}`,
    );
  return `## Mapa por tema\n${lines.join("\n") || "- (ninguno)"}\n\n## Posibles proyectos\n- (sin calcular: el mapa por tema no está disponible, va agrupado por repo)`;
}

/**
 * Makes sure every chat appears in the map (what the model left out goes to «Sin agrupar»).
 * @param {string} map
 * @param {Record<string, UnassignedItem>} items
 */
export function completeMap(map, items) {
  const missing = Object.keys(items)
    .map((s) => s.slice(0, 8))
    .filter((id) => !map.includes(id));
  if (!missing.length) return map;
  const i = map.indexOf("## Posibles proyectos");
  const line = `- **Sin agrupar** (${missing.length}): ${missing.map((x) => `\`${x}\``).join(", ")}\n`;
  return i < 0 ? `${map.trimEnd()}\n${line}` : `${map.slice(0, i).trimEnd()}\n${line}\n${map.slice(i)}`;
}

/**
 * Takes out of the map the chats that are no longer in the index (and the groups left empty).
 * @param {string} map
 * @param {Record<string, UnassignedItem>} items
 */
export function pruneMap(map, items) {
  const ids = new Set(Object.keys(items).map((s) => s.slice(0, 8)));
  /** @type {string[]} */
  const out = [];
  for (const l of map.split("\n")) {
    const has = [...l.matchAll(/`([0-9a-f]{8})`/g)].map((m) => m[1] ?? "");
    if (!has.length) {
      out.push(l);
      continue;
    }
    const kept = has.filter((x) => ids.has(x));
    if (!kept.length) continue;
    if (kept.length === has.length) out.push(l);
    else
      out.push(
        l
          .replace(/(`[0-9a-f]{8}`(, )?)+\s*$/, kept.map((x) => `\`${x}\``).join(", "))
          .replace(/\(\d+\)/, `(${kept.length})`),
      );
  }
  return out.join("\n");
}

/**
 * The card of sueltos.
 * @param {Record<string, UnassignedItem>} items
 * @param {string} map
 * @param {string} [date]
 */
export function buildCard(items, map, date = localMinute()) {
  const xs = Object.values(items);
  const dates = xs
    .map((it) => day(it.fecha))
    .filter((f) => f !== "—")
    .sort();
  const pending = xs.filter((it) => !it.tema || it.tema === UNSUMMARIZED).length;
  return `# Ficha · Chats sueltos

> Índice de los chats que no pertenecen a ningún proyecto, para encontrarlos. **Lo mantiene el escribano; no editar a mano.**
> Actualizada: ${date} (escribano de sueltos, ${xs.length} chats).

## Objetivo
Encontrar rápido cualquier chat sin proyecto. El detalle de cada uno está en [hilos/indice.md](hilos/indice.md). Para moverlo a un proyecto, asígnalo desde el panel: sale de aquí solo. Los chats incógnito no aparecen.

## Estado actual
**${xs.length} chats sueltos**${dates.length ? ` entre ${dates[0]} y ${dates.at(-1)}` : ""}.${pending ? ` ${pending} por resumir.` : ""}

${map.trim()}

## En curso / reservas
- (vacío) Este proyecto no lleva reservas.

## Hilos
| Hilo | Sesión | Estado | Bitácora |
|---|---|---|---|
| indice | — | ${xs.length} chats, uno por fila | [hilos/indice.md](hilos/indice.md) |
`;
}

/**
 * Haiku's answer for a chat: the topic and the summary, "SIN_CAMBIOS", or null when it is not usable.
 * @param {unknown} out
 * @returns {{ tema: string, resumen: string } | "SIN_CAMBIOS" | null}
 */
export function readLine(out) {
  const t = String(out ?? "").trim();
  if (t === "SIN_CAMBIOS") return t;
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const tema = clip(j.tema, 60),
      resumen = clip(j.resumen, 220);
    return tema && resumen ? { tema, resumen } : null;
  } catch {
    return null;
  }
}

/**
 * The chats with something new that are quiet (or closed), the most recent first.
 * @param {Record<string, UnassignedItem>} items
 * @param {number} [now]
 * @returns {[string, UnassignedItem][]}
 */
export function ready(items, now = Date.now()) {
  return Object.entries(items)
    .filter(([, it]) => {
      if ((it.size ?? 0) - (it.offset ?? 0) < MIN_BYTES || (it.retry_at && now < it.retry_at)) return false;
      if (!it.alive) return true;
      return !BUSY.has(it.state ?? "") && (now - (Date.parse(it.last_activity ?? "0") || 0)) / 1000 >= IDLE_S;
    })
    .sort(([, a], [, b]) => String(b.last_activity ?? "").localeCompare(String(a.last_activity ?? "")));
}

// ---------- prompts ----------
const SYSTEM_LINE =
  "Eres el escribano de un indice de chats de trabajo. Describes cada chat en una linea para poder encontrarlo despues. Espanol, datos literales, nunca inventas.";
const SYSTEM_MAP =
  "Eres el escribano de un indice de chats de trabajo. Agrupas los chats por tema para que una persona encuentre uno rapido. Espanol, datos literales, nunca inventas.";

/**
 * @param {string} sid
 * @param {UnassignedItem} it
 * @param {string} conv
 */
function linePrompt(sid, it, conv) {
  return `Chat ${sid.slice(0, 8)} · repo ${it.repo ?? "—"} · ${day(it.fecha)}
Tema y resumen actuales: ${it.tema && it.tema !== UNSUMMARIZED ? `${it.tema} — ${it.resumen}` : "(ninguno)"}

REGLAS
1. Responde SOLO una linea JSON: {"tema": "...", "resumen": "..."}
2. tema: de 2 a 6 palabras sobre lo que se trabajo (no "consulta" ni "chat"). resumen: maximo 200 caracteres: que se pidio y que se hizo o concluyo, con nombres literales (repos, archivos, IDs, URLs).
3. Si lo nuevo no cambia el tema ni el resumen actuales, responde exactamente: SIN_CAMBIOS

<primer_mensaje>
${clip(it.first_prompt, 1500)}
</primer_mensaje>

<conversacion>
${conv}
</conversacion>`;
}

/** @param {Record<string, UnassignedItem>} items */
function mapPrompt(items) {
  const rows = Object.entries(items).map(
    ([sid, it]) =>
      `${day(it.fecha)} | ${sid.slice(0, 8)} | ${it.repo ?? "—"} | ${it.tema ?? UNSUMMARIZED} | ${clip(it.resumen ?? it.titulo, 160)}`,
  );
  return `Indice de ${rows.length} chats sueltos (fecha | chat | repo | tema | resumen):
${rows.join("\n")}

REGLAS
1. Responde SOLO markdown con exactamente dos secciones, en este orden: "## Mapa por tema" y "## Posibles proyectos".
2. Mapa por tema: agrupa los chats por tema de trabajo (no por fecha ni por repo). Una linea por grupo: - **<Grupo>** (<n>): <de que trata, maximo 120 caracteres> — \`id8\`, \`id8\`. Cada chat va en un solo grupo; los que no encajan, en **Varios**. Los grupos con mas chats primero.
3. Posibles proyectos: grupos de 3 o mas chats que parecen una misma linea de trabajo, uno por linea: - <nombre-sugerido-en-kebab-case>: <por que, una frase>. Si no hay, - (ninguno)
4. Maximo ${MAP_MAX - 200} caracteres en total.`;
}

// ---------- the pass ----------
/** The ids of every transcript in ~/.claude/projects. @returns {string[]} */
function transcriptIds() {
  /** @type {string[]} */
  const out = [];
  const root = path.join(CLAUDE_HOME, "projects");
  /** @type {fs.Dirent[]} */
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return out;
  }
  for (const d of dirs) {
    /** @type {string[]} */
    let files = [];
    try {
      files = fs.readdirSync(path.join(root, d.name));
    } catch {
      continue;
    }
    for (const f of files) if (/^[0-9a-f-]{36}\.jsonl$/i.test(f)) out.push(f.slice(0, 36).toLowerCase());
  }
  return out;
}

/**
 * What the index keeps of a session.
 * @param {SessionRow} s
 * @returns {UnassignedItem}
 */
const dataOf = (s) => ({
  transcript: s.transcript_path ?? null,
  fecha: s.last_activity ?? null,
  repo: s.workspace ?? null,
  titulo: clip(s.title, 120),
  first_prompt: clip(s.first_prompt, 1500),
  alive: !!s.pid,
  state: s.state,
  last_activity: s.last_activity ?? null,
});
/** @param {string | null | undefined} f */
const sizeOf = (f) => {
  if (!f) return null;
  try {
    return fs.statSync(f).size;
  } catch {
    return null;
  }
};

/**
 * Creates sueltos when it is missing (an empty card and an empty index). The projects folder must exist.
 * @returns {boolean} whether it was created now
 */
export function ensureUnassigned() {
  if (fs.existsSync(path.join(PROJECTS_DIR, UNASSIGNED, "ficha.md"))) return false;
  writeFilesByScribe(
    UNASSIGNED,
    [
      { rel: "ficha.md", text: buildCard({}, EMPTY_MAP) },
      { rel: "hilos/indice.md", text: buildIndex({}) },
    ],
    "crear_proyecto",
    "chats sueltos (índice de los chats sin proyecto)",
  );
  return true;
}

/**
 * First time: seeds the old chats (outside the window) that belong to no project.
 * @param {SessionRow[]} recent
 */
function seedOld(recent) {
  const known = new Set(recent.map((s) => s.session_id));
  const ids = transcriptIds().filter((id) => !known.has(id));
  const rows = ids.length ? collectSessions({ only: ids, includeArchived: true }).sessions : [];
  const sp = listProjects(rows).projects.find((p) => p.slug === UNASSIGNED);
  const byId = new Map(rows.map((s) => [s.session_id, s]));
  let n = 0;
  for (const c of sp?.chats ?? []) {
    const s = byId.get(c.session_id);
    if (!s?.transcript_path || state.items[c.session_id]) continue;
    state.items[c.session_id] = { ...dataOf(s), offset: 0, size: sizeOf(s.transcript_path) ?? 0 };
    n++;
  }
  state.antiguos = { at: new Date().toISOString(), sembrados: n };
}

/**
 * Brings the state in step with what is "suelto" today.
 * @param {SessionRow[]} sessions
 * @param {ProjectsList} projects
 */
function sync(sessions, projects) {
  const sp = projects.projects.find((p) => p.slug === UNASSIGNED);
  if (!sp) return;
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  const loose = new Set(sp.chats.map((c) => c.session_id));
  for (const sid of loose) {
    const s = byId.get(sid);
    if (!s?.transcript_path) continue;
    const it = state.items[sid] ?? { offset: 0 };
    state.items[sid] = it;
    Object.assign(it, dataOf(s), { size: sizeOf(s.transcript_path) ?? it.size ?? 0 });
  }
  // Out: the recent ones that are no longer loose (assigned, naming a project, incognito), the old ones assigned to a
  // project and the ones whose transcript is gone (deleted).
  const assigned = assignmentMap();
  for (const [sid, it] of Object.entries(state.items)) {
    const a = assigned.get(sid);
    if ((byId.has(sid) && !loose.has(sid)) || (a && a.project !== UNASSIGNED) || sizeOf(it.transcript) === null)
      delete state.items[sid];
  }
}

/**
 * One pass, called by the scribe when it has no thread to summarize. Does nothing without a projects folder.
 * @param {SessionRow[]} sessions
 * @param {ProjectsList} projects listProjects(sessions)
 * @param {UnassignedDeps} deps
 * @returns {Promise<boolean>} true when it made a model call (the scribe makes no other in the same tick)
 */
export async function unassignedStep(sessions, projects, deps) {
  if (!fs.existsSync(PROJECTS_DIR)) return false;
  if (ensureUnassigned()) return false; // just created: listProjects sees it on the next tick
  if (!state.antiguos) seedOld(sessions);
  sync(sessions, projects);
  let called = false;
  const [next] = ready(state.items);
  if (next) {
    const [sid, it] = next;
    deps.setRunning({ sid, project: UNASSIGNED, hilo: "indice", since: new Date().toISOString() });
    try {
      let off = it.offset ?? 0,
        conv = "";
      const size = it.size ?? 0;
      for (let i = 0; i < 400 && off < size && it.transcript; i++) {
        const d = deps.readDelta(it.transcript, off);
        if (d.next <= off) break;
        conv = (conv ? `${conv}\n` : "") + d.text;
        if (conv.length > MAX_CONV) conv = conv.slice(-MAX_CONV);
        off = d.next;
      }
      if (conv.trim()) {
        called = true;
        const r = await deps.runClaude(linePrompt(sid, it, conv), SYSTEM_LINE, 120_000);
        const l = r.ok ? readLine(r.text) : null;
        it.cost_usd = Math.round(((it.cost_usd ?? 0) + (r.ok ? r.cost : 0)) * 1e6) / 1e6;
        if (!l) {
          Object.assign(it, {
            error: r.ok ? `respuesta no válida: ${clip(r.text, 120)}` : r.error,
            retry_at: Date.now() + BACKOFF_MS,
          });
          return called;
        }
        if (l !== "SIN_CAMBIOS") Object.assign(it, l);
      }
      Object.assign(it, { offset: off, error: null, retry_at: null, last_run: new Date().toISOString() });
    } finally {
      deps.setRunning(null);
      save();
    }
  }
  // Index: rewritten when what it shows changes.
  const index = buildIndex(state.items, "");
  const sig = signature(index);
  const count = Object.keys(state.items).length;
  if (sig !== state.indice_firma) {
    // The card is brought up to date in the same commit: the count and the last topic map (without the chats that left,
    // the new ones under «Sin agrupar») or, when there is none yet, the by-repo one. The new topic map comes later.
    const map = completeMap(state.mapa ? pruneMap(state.mapa, state.items) : mapByRepo(state.items), state.items);
    writeFilesByScribe(
      UNASSIGNED,
      [
        { rel: "hilos/indice.md", text: buildIndex(state.items) },
        { rel: "ficha.md", text: buildCard(state.items, map) },
      ],
      "resumen_escriba",
      `índice · ${count} chats`,
    );
    state.indice_firma = sig;
    save();
  }
  // Map: when the index changed, with no chats left to summarize, or every CARD_EVERY_MS at most.
  if (
    !called &&
    sig !== state.ficha_firma &&
    (!ready(state.items).length || Date.now() - state.ficha_at > CARD_EVERY_MS)
  ) {
    /** @type {string | null} */
    let map = null;
    let cost = 0;
    if (count) {
      deps.setRunning({ sid: "ficha", project: UNASSIGNED, hilo: "mapa → ficha", since: new Date().toISOString() });
      try {
        const r = await deps.runClaude(mapPrompt(state.items), SYSTEM_MAP, 180_000);
        cost = r.ok ? r.cost : 0;
        const t = r.ok
          ? r.text
              .trim()
              .replace(/^```(?:markdown|md)?\s*\n/, "")
              .replace(/\n```\s*$/, "")
          : "";
        const k = t.indexOf("## Mapa por tema");
        if (k >= 0 && t.includes("## Posibles proyectos") && t.length - k <= MAP_MAX) map = state.mapa = t.slice(k);
      } finally {
        deps.setRunning(null);
      }
      called = true;
    }
    map = completeMap(map ?? (count ? mapByRepo(state.items) : EMPTY_MAP), state.items);
    writeFilesByScribe(
      UNASSIGNED,
      [{ rel: "ficha.md", text: buildCard(state.items, map) }],
      "consolidar_ficha",
      `mapa de ${count} chats${cost ? ` · US$ ${cost.toFixed(4)}` : ""}`,
    );
    Object.assign(state, { ficha_firma: sig, ficha_at: Date.now() });
    save();
  }
  return called;
}

/**
 * The chats of «sueltos» for the Projects view: those of the last 7 days (with their live state) plus every chat of the
 * index, with its topic and summary.
 * @param {ProjectChat[]} [recent] the `chats` of the project in listProjects
 * @returns {ProjectChat[]}
 */
export function unassignedChats(recent = []) {
  const seen = new Set(recent.map((c) => c.session_id));
  /** @param {ProjectChat} c @returns {ProjectChat} */
  const withText = (c) => {
    const it = state.items[c.session_id];
    return it ? { ...c, tema: it.tema ?? null, resumen: it.resumen ?? null } : c;
  };
  /** @type {ProjectChat[]} */
  const old = Object.entries(state.items)
    .filter(([sid]) => !seen.has(sid))
    .map(([sid, it]) => ({
      session_id: sid,
      title: it.titulo || sid.slice(0, 8),
      state: "cerrada",
      alive: false,
      open_url: openUrl(sid),
      last_activity: it.fecha ?? null,
      hilo: null,
      first_prompt: clip(it.first_prompt, 160),
      asks_question: false,
      prs: [],
      note: null,
      note_kind: null,
      via: "suelto",
      via_us: null,
      tema: it.tema ?? null,
      resumen: it.resumen ?? null,
    }));
  return [...recent.map(withText), ...old].sort(
    (a, b) =>
      Number(b.alive) - Number(a.alive) || String(b.last_activity ?? "").localeCompare(String(a.last_activity ?? "")),
  );
}

/**
 * What the Projects view and the CLI show of the index.
 * @returns {UnassignedStatus}
 */
export function unassignedStatus() {
  const xs = Object.values(state.items);
  return {
    chats: xs.length,
    por_resumir: ready(state.items).length,
    sin_resumir: xs.filter((it) => !it.tema || it.tema === UNSUMMARIZED).length,
    antiguos: state.antiguos,
    costo_usd: Math.round(xs.reduce((a, it) => a + (it.cost_usd ?? 0), 0) * 1e4) / 1e4,
  };
}
