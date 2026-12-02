/**
 * Escribano: mantiene hilos/<hilo>.md al dia sin gastar contexto en los chats.
 *
 * Cada TICK_MS mira los chats asociados a cada hilo (ver flujos.mjs). Cuando un chat termino su turno y lleva
 * IDLE_S sin actividad (o se cerro/archivo), lee SOLO lo nuevo de su transcripcion (desde el offset guardado),
 * lo resume con `claude -p --model haiku` (sin herramientas, sin MCP, sin CLAUDE.md, sin guardar sesion) y
 * reescribe el hilo. Uno a la vez. Si el chat se cerro, hace la ultima pasada y libera las reservas del hilo
 * cuando ya no queda ningun chat vivo en el.
 *
 * Estado: <flujos>/.escriba.json  ·  Copias previas: <flujos>/<proyecto>/.escriba/<hilo>/<fecha>.md (ultimas 10)
 * Cada escritura queda ademas en el historial git de flujos/ con actor "escriba" (changes.writeThreadByScribe).
 * With less priority than the threads, it reads the chats of each project for their learnings (learnings.mjs): errors
 * of the main session go to "No repetir" in the card, rules the user said go to "Reglas aprendidas" in
 * instrucciones.md. When none of that is left it keeps the index of the chats without a project (unassigned.mjs).
 * Configuracion: config.SCRIBE (PANEL_SCRIBE=0 o scribe.enabled=false lo apaga; scribe.model, scribe.claudeExe, scribe.cwd).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SCRIBE } from "../config.mjs";
import { errorMessage } from "../errors.mjs";
import { collectSessions, isIncognito } from "../sessions/index.mjs";
import { localDay, localMinute } from "../sessions/text.mjs";
import { releaseReservation, writeCardByScribe, writeFilesByScribe, writeThreadByScribe } from "./changes.mjs";
import {
  applyDontRepeat,
  applyRules,
  buildLearningsPrompt,
  buildProposalPrompt,
  bullets,
  cleanProposal,
  LEARNINGS_SYSTEM,
  PROPOSAL_SYSTEM,
  parseLearnings,
  RULES_SECTION,
} from "./learnings.mjs";
import { INSTRUCTIONS_FILE, LIMITS, listProjects, PROJECTS_DIR, UNASSIGNED } from "./model.mjs";
import { unassignedChats, unassignedStatus, unassignedStep } from "./unassigned.mjs";

/** @typedef {import("./model.mjs").SessionRow} SessionRow */
/** @typedef {import("./model.mjs").ProjectsList} ProjectsList */
/** @typedef {import("./model.mjs").ScribeRunning} ScribeRunning */
/**
 * What the scribe remembers of one session assigned to a thread (.escriba.json).
 * @typedef {{ project?: string, hilo?: string, offset: number, size: number, status: string, error?: string | null,
 *   retry_at?: number | null, last_try?: string, cost_usd?: number, passes?: number, last_tokens?: number,
 *   result?: string, last_run?: string, chars?: number, alive?: boolean, title?: string | null, was_alive?: boolean,
 *   released?: number, closed_at?: string, seeded?: string }} ScribeItem
 */
/**
 * What the scribe remembers of one project chat for its learnings (.escriba.json, `aprend`).
 * @typedef {{ project: string, hilo?: string | null, offset: number, size?: number, status?: string, error?: string | null,
 *   retry_at?: number | null, last_try?: string, cost_usd?: number, last_run?: string, result?: string, ultimo?: string | null }} LearnItem
 */
/** @typedef {{ created_at: string, last_error?: string, items: Record<string, ScribeItem>, fichas?: Record<string, number>, aprend?: Record<string, LearnItem>, aprend_desde?: string }} ScribeState fichas: per session, the transcript offset up to which the card integrated the main conversation; aprend: per project chat, how far its learnings were read (aprend_desde: when that began). */
/** @typedef {{ ok: true, result: string, no_repetir?: number, reglas?: number, cost?: number } | { ok: false, reason: string, error?: string }} LearnResult What one learnings pass answered. */
/** @typedef {{ ok: true, markdown: string, chars: number, cost: number } | { ok: false, reason: string, error?: string }} ProposalResult proposeInstructions()'s outcome (POST /api/flujos/instrucciones/proponer). */
/**
 * One session to summarize into one thread.
 * @typedef {{ sid: string, s: SessionRow, project: string, hilo: string, hiloFile: string, transcript: string,
 *   reservas: import("./model.mjs").Reservation[], hiloObj: import("./model.mjs").Thread }} ScribeJob
 */
/** @typedef {{ ok: true, text: string, cost: number, usage: { input_tokens?: number, cache_read_input_tokens?: number, cache_creation_input_tokens?: number } } | { ok: false, error: string }} RunResult The outcome of one `claude -p` call. */
/** @typedef {{ ok: true, result: string, chars?: number, over?: boolean, cost?: number } | { ok: false, reason: string, error?: string, falta?: string[], chars?: number }} CardResult consolidateCard()'s outcome. */
/** @typedef {{ on: boolean, conocida: false } | { on: boolean, conocida: true, project?: string, hilo?: string, pendiente_kb: number, al_dia: boolean, corriendo: boolean, en_cola: boolean, status: string, error: string | null, last_run: string | null, result: string | null }} SessionScribeStatus GET /api/flujos/sesion/<id>. */
/** @typedef {{ timestamp?: string, type?: string, isSidechain?: boolean, isMeta?: boolean, message?: { content?: unknown } }} TranscriptEvent The fields of a transcript line that the scribe reads. */

export const SCRIBE_ON = SCRIBE.on;
const MODEL = SCRIBE.model;
const CLAUDE = SCRIBE.claude;
const CWD = SCRIBE.cwd; // carpeta vacia: no hay CLAUDE.md de proyecto
const STATE_FILE = path.join(PROJECTS_DIR, ".escriba.json");
const TICK_MS = 20_000,
  IDLE_S = 60,
  MIN_BYTES = 400,
  MAX_DELTA = 60_000,
  BACKOFF_MS = 5 * 60_000,
  KEEP = 10;
// Learnings: one pass for about every APR_MIN_BYTES of transcript (or when the chat closes), not on every turn.
const APR_MIN_BYTES = 40_000;
const BUSY_STATES = new Set(["trabajando", "necesita_input"]);

/** @type {ScribeState} */
const state = loadState();
/** @type {{ sid: string, project: string, hilo: string, since: string } | null} */
let running = null; // { sid, project, hilo, since }
const forced = new Set(); // sesiones con "Guardar ahora" pendiente

/** @returns {ScribeState} */
function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (s?.items) return s;
  } catch {}
  return { created_at: new Date().toISOString(), items: {} };
}
function saveState() {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), "utf8");
  fs.renameSync(tmp, STATE_FILE);
}

// ---------- transcripcion -> texto compacto ----------
/**
 * @param {unknown} v
 * @param {number} n
 */
const clip = (v, n) => {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
/** @param {unknown} s */
const stripTags = (s) =>
  String(s ?? "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "")
    .trim();
/** @param {string | number} ts */
const hhmm = (ts) => {
  const d = new Date(ts);
  return Number.isNaN(d.getTime())
    ? ""
    : `${String(d.getDate()).padStart(2, "0")}-${d.toLocaleString("es", { month: "short" }).replace(".", "")} ${d.toTimeString().slice(0, 5)}`;
};

/** @param {{ name?: string, input?: Record<string, unknown> }} t */
function toolSummary(t) {
  const i = t.input ?? {};
  const main = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.prompt ?? "";
  return `[${t.name}] ${clip(main, 220)}`;
}
/** @param {unknown} c */
function resultText(c) {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((x) => (x?.type === "text" ? x.text : "")).join(" ");
  return "";
}

/**
 * Una linea JSONL -> 0..n lineas de texto para el escribano.
 * @param {string} raw
 * @returns {string[]}
 */
function renderLine(raw) {
  /** @type {TranscriptEvent} */
  let o;
  try {
    o = JSON.parse(raw);
  } catch {
    return [];
  }
  if (o.isSidechain || o.isMeta) return [];
  const ts = o.timestamp ? hhmm(o.timestamp) : "";
  const c = o.message?.content;
  /** @type {string[]} */
  const out = [];
  if (o.type === "user") {
    if (typeof c === "string") {
      const t = stripTags(c);
      if (t && !t.startsWith("<command-")) out.push(`\n[${ts}] USUARIO: ${clip(t, 3000)}`);
    } else if (Array.isArray(c))
      for (const x of c) {
        if (x.type === "text") {
          const t = stripTags(x.text);
          if (t) out.push(`\n[${ts}] USUARIO: ${clip(t, 3000)}`);
        } else if (x.type === "tool_result") {
          const t = clip(stripTags(resultText(x.content)), 350);
          if (t) out.push(`   ↳ ${x.is_error ? "ERROR " : ""}${t}`);
        }
      }
  } else if (o.type === "assistant" && Array.isArray(c)) {
    for (const x of c) {
      if (x.type === "text" && x.text?.trim()) out.push(`\n[${ts}] CLAUDE: ${clip(x.text, 2500)}`);
      else if (x.type === "tool_use") out.push(`   ${toolSummary(x)}`);
    }
  }
  return out;
}

/**
 * Lee desde offset hasta el ultimo salto de linea completo. Corta en MAX_DELTA caracteres de texto.
 * @param {string} file
 * @param {number} offset
 * @returns {{ text: string, next: number, size: number, first: string | null, last: string | null, more: boolean }}
 */
function readDelta(file, offset) {
  const size = fs.statSync(file).size;
  if (size <= offset) return { text: "", next: offset, size, first: null, last: null, more: false };
  const fd = fs.openSync(file, "r");
  try {
    const len = Math.min(size - offset, 64 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, offset);
    let pos = 0,
      next = offset,
      text = "",
      more = false;
    /** @type {string | null} */
    let first = null;
    /** @type {string | null} */
    let last = null;
    while (pos < len) {
      const nl = buf.indexOf(10, pos);
      if (nl < 0) break; // linea incompleta: se lee en la proxima pasada
      const line = buf.toString("utf8", pos, nl);
      const parts = renderLine(line);
      const add = parts.join("\n");
      if (text && text.length + add.length > MAX_DELTA) {
        more = true;
        break;
      }
      if (add) {
        text += (text ? "\n" : "") + add;
        try {
          const ts = JSON.parse(line).timestamp;
          if (ts) {
            first ??= ts;
            last = ts;
          }
        } catch {}
      }
      pos = nl + 1;
      next = offset + pos;
    }
    return { text: text.slice(0, MAX_DELTA + 4000), next, size, first, last, more };
  } finally {
    fs.closeSync(fd);
  }
}

// ---------- llamada a Haiku ----------
/** @type {((prompt: string, system: string, timeoutMs: number) => Promise<RunResult>) | null} */
let modelOverride = null;
/**
 * Test seam: answers every model call of the scribe with `fn` (null puts the real `claude -p` back), so the tests
 * never start the real CLI.
 * @param {((prompt: string, system: string, timeoutMs: number) => Promise<RunResult>) | null} fn
 */
export function setModelForTests(fn) {
  modelOverride = fn;
}

const SYSTEM = `Eres el escribano de un pseudoproyecto de trabajo. Mantienes al dia la bitacora de UN hilo a partir de lo nuevo de una conversacion entre el usuario y Claude Code. Escribes en espanol, conciso, con datos literales. Nunca inventas ni deduces.`;

/** @param {{ project: string, hilo: string, sid: string, transcript: string, current: string, delta: string }} args */
export function buildPrompt({ project, hilo, sid, transcript, current, delta }) {
  return `Proyecto: ${project} · Hilo: ${hilo} · Chat: ${sid.slice(0, 8)} · Transcripcion: ${transcript}

REGLAS
1. Responde SOLO con el markdown completo del hilo actualizado. Sin explicaciones ni bloque de codigo.
2. Si lo nuevo no cambia nada que valga la pena guardar (charla, pasos intermedios), responde exactamente: SIN_CAMBIOS. Los errores y los intentos fallidos SI valen: van a "Errores y lo que se probo".
3. Reescribe, no agregues al final: integra lo nuevo en su seccion y quita lo que quedo superado. Maximo ${LIMITS.hilo} caracteres en total. Si te pasas, fusiona lo antiguo y deja la fecha y el tema en "Donde buscar detalle exacto".
4. Copia literal: IDs, commits, ramas, rutas, tablas, cifras, fechas, jobs, clusters, nombres de archivos. Solo lo que dice la conversacion; lo que quedo sin confirmar marcalo "(no confirmado)".
5. Decisiones: quien decidio (usuario o Claude) y por que. Hallazgos: solo verificados, con su dato.
6. Conserva este formato y estas secciones (crea las que falten):
# Hilo: ${hilo}
- **Sesiones:** <ids de 8 caracteres y titulo> · **Rango de fechas:** <inicio> → <ultima>
- **Estado del hilo:** <activo | en pausa | cerrado> (<una frase>)
## Objetivo del hilo
## Estado al cierre
## Decisiones tomadas
## Hallazgos y datos clave
## Pendientes y bloqueos
## Errores y lo que se probo (no repetir)
## Que toca este hilo
## Donde buscar detalle exacto
7. En "Donde buscar detalle exacto" anota fecha-hora y tema de lo importante de esta conversacion (chat ${sid.slice(0, 8)}).
8. "Errores y lo que se probo (no repetir)": una linea por problema, para que otra sesion no repita lo que ya fallo:
   - [AAAA-MM-DD] <error o sintoma, con el mensaje literal corto> · probado: <que se intento> → <resultado: funciono | no funciono, y por que> · ahora: <lo que hay que hacer o evitar>
   Incluye errores de comandos, pruebas que fallaron, enfoques descartados y correcciones del usuario ("no, eso no"). No borres una linea porque el problema se resolvio: actualiza su resultado. Fusiona las del mismo problema. Maximo 10 lineas; al condensar el hilo, esta seccion se recorta al final.

<hilo_actual>
${current?.trim() || "(vacio: crealo)"}
</hilo_actual>

<conversacion_nueva>
${delta}
</conversacion_nueva>`;
}

/**
 * @param {string} prompt
 * @param {string} [system]
 * @param {number} [timeoutMs]
 * @returns {Promise<RunResult>}
 */
function runClaude(prompt, system = SYSTEM, timeoutMs = 180_000) {
  if (modelOverride) return modelOverride(prompt, system, timeoutMs);
  return new Promise((resolve) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k]) => !/^(VSCODE_|ELECTRON_|CHROME_CRASHPAD|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)/i.test(k),
      ),
    );
    const args = [
      "-p",
      "--model",
      MODEL,
      "--tools",
      "",
      "--system-prompt",
      system,
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--output-format",
      "json",
    ];
    let out = "",
      err = "";
    const ch = spawn(CLAUDE, args, { cwd: CWD, env, windowsHide: true });
    const timer = setTimeout(() => ch.kill(), timeoutMs);
    ch.stdout.on("data", (d) => (out += d));
    ch.stderr.on("data", (d) => (err += d));
    ch.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: String(e.message) });
    });
    ch.on("close", (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.is_error) return resolve({ ok: false, error: clip(j.result ?? "error", 300) });
        resolve({ ok: true, text: String(j.result ?? ""), cost: j.total_cost_usd ?? 0, usage: j.usage ?? {} });
      } catch {
        resolve({ ok: false, error: clip(err || out || `salida ${code}`, 300) });
      }
    });
    ch.stdin.end(prompt, "utf8");
  });
}

/**
 * A one-off query to the scribe's model (same isolation as the scribe: no tools, no MCP, no CLAUDE.md), for example the
 * "Jefe" router (router.mjs). { ok: false, error: "escriba_apagado" } while the scribe is switched off.
 * @param {string} prompt
 * @param {string} system
 * @param {number} [timeoutMs]
 * @returns {Promise<RunResult>}
 */
export function queryModel(prompt, system, timeoutMs = 90_000) {
  if (!SCRIBE_ON) return Promise.resolve({ ok: false, error: "escriba_apagado" });
  return runClaude(prompt, system, timeoutMs);
}

// ---------- escritura del hilo ----------
/**
 * @param {string} project
 * @param {string} hiloFile
 * @param {string} text
 */
function backup(project, hiloFile, text) {
  const dir = path.join(PROJECTS_DIR, project, ".escriba", hiloFile.replace(/\.md$/, ""));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.md`), text, "utf8");
  const old = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort();
  for (const f of old.slice(0, Math.max(0, old.length - KEEP))) fs.rmSync(path.join(dir, f), { force: true });
}

/** @param {string} t */
function cleanOutput(t) {
  let s = t
    .trim()
    .replace(/^```(?:markdown|md)?\s*\n/, "")
    .replace(/\n```\s*$/, "")
    .trim();
  const i = s.indexOf("# Hilo");
  if (i > 0) s = s.slice(i);
  return s;
}

/** @param {ScribeJob} job */
async function processOne(job) {
  const { sid, project, hilo, hiloFile, transcript } = job;
  const it = state.items[sid];
  const hiloPath = path.join(PROJECTS_DIR, project, "hilos", hiloFile);
  running = { sid, project, hilo, since: new Date().toISOString() };
  try {
    const d = readDelta(transcript, it.offset);
    if (!d.text.trim()) {
      Object.assign(it, { offset: d.next, size: d.size });
      return;
    }
    let current = "";
    let mtime0 = 0;
    try {
      current = fs.readFileSync(hiloPath, "utf8").replace(/\r/g, "");
      mtime0 = fs.statSync(hiloPath).mtimeMs;
    } catch {}
    const r = await runClaude(buildPrompt({ project, hilo, sid, transcript, current, delta: d.text }));
    it.last_try = new Date().toISOString();
    if (!r.ok) {
      Object.assign(it, { status: "error", error: r.error, retry_at: Date.now() + BACKOFF_MS });
      return;
    }
    it.cost_usd = Math.round(((it.cost_usd ?? 0) + r.cost) * 1e6) / 1e6;
    it.passes = (it.passes ?? 0) + 1;
    it.last_tokens =
      (r.usage.input_tokens ?? 0) + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0);
    const out = r.text.trim();
    if (out === "SIN_CAMBIOS") {
      Object.assign(it, {
        offset: d.next,
        size: d.size,
        status: "ok",
        result: "sin_cambios",
        error: null,
        last_run: new Date().toISOString(),
      });
      return;
    }
    const md = cleanOutput(out);
    if (!md.startsWith("# Hilo") || md.length < 200) {
      Object.assign(it, {
        status: "error",
        error: `respuesta no valida: ${clip(out, 160)}`,
        retry_at: Date.now() + BACKOFF_MS,
      });
      return;
    }
    let mtime1 = 0;
    try {
      mtime1 = fs.statSync(hiloPath).mtimeMs;
    } catch {}
    if (mtime1 !== mtime0) {
      it.status = "reintento";
      it.error = "el hilo cambio mientras se resumia";
      return;
    } // otro escritor: se rehace
    if (current) backup(project, hiloFile, current);
    writeThreadByScribe(
      project,
      hiloFile,
      `${md}\n`,
      `chat ${sid.slice(0, 8)} · ${md.length} caracteres · US$ ${r.cost.toFixed(4)}`,
    );
    Object.assign(it, {
      offset: d.next,
      size: d.size,
      status: "ok",
      result: md.length > LIMITS.hilo ? "escrito_largo" : "escrito",
      error: null,
      retry_at: null,
      last_run: new Date().toISOString(),
      chars: md.length,
    });
  } finally {
    running = null;
    saveState();
  }
}

// ---------- ciclo ----------
/**
 * @param {ProjectsList} flujos
 * @param {SessionRow[]} sessions
 * @returns {ScribeJob[]}
 */
function jobsFrom(flujos, sessions) {
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  /** @type {ScribeJob[]} */
  const jobs = [];
  for (const p of flujos.projects)
    for (const h of p.hilos) {
      const ids = new Set((h.chats ?? []).map((c) => c.session_id));
      if (h.session_info?.session_id) ids.add(h.session_info.session_id);
      for (const sid of ids) {
        const s = byId.get(sid);
        if (!s?.transcript_path) continue;
        jobs.push({
          sid,
          s,
          project: p.slug,
          hilo: h.name,
          hiloFile: h.file,
          transcript: s.transcript_path,
          reservas: p.reservas,
          hiloObj: h,
        });
      }
    }
  return jobs;
}

let ticking = false;
export async function tick() {
  if (!SCRIBE_ON || ticking || running) return;
  ticking = true;
  try {
    const sessions = collectSessions({ hours: 168, includeArchived: true }).sessions;
    const flujos = listProjects(sessions);
    const jobs = jobsFrom(flujos, sessions);
    const createdMs = Date.parse(state.created_at);
    let changed = false;
    /** @type {ScribeJob | null} */
    let next = null;
    for (const j of jobs) {
      let size = 0;
      try {
        size = fs.statSync(j.transcript).size;
      } catch {
        continue;
      }
      let it = state.items[j.sid];
      if (!it) {
        // Sesiones que ya existian al encender el escribano: se parte desde el final (su historia ya esta en el hilo).
        const started = Date.parse(j.s.started_at ?? j.s.last_activity ?? "0");
        it = state.items[j.sid] = {
          project: j.project,
          hilo: j.hilo,
          offset: started && started >= createdMs ? 0 : size,
          size,
          status: "nuevo",
        };
        changed = true;
      }
      Object.assign(it, { project: j.project, hilo: j.hilo, size, alive: !!j.s.pid, title: j.s.title ?? null });
      const pending = size - it.offset;
      const idle = (Date.now() - Date.parse(j.s.last_activity ?? "0")) / 1000;
      const ready =
        pending >= MIN_BYTES &&
        (!it.retry_at || Date.now() > it.retry_at || forced.has(j.sid)) &&
        (forced.has(j.sid) || !j.s.pid || (!BUSY_STATES.has(j.s.state) && idle >= IDLE_S));
      if (ready && (!next || Date.parse(j.s.last_activity ?? "0") < Date.parse(next.s.last_activity ?? "0"))) next = j;
      // Cierre: el chat estaba vivo, ya no, y no queda nada por leer -> liberar reservas del hilo si nadie mas sigue en el.
      if (it.was_alive && !j.s.pid && pending < MIN_BYTES) {
        const otherAlive = jobs.some((o) => o.project === j.project && o.hilo === j.hilo && o.sid !== j.sid && o.s.pid);
        if (!otherAlive) {
          const mine = j.reservas.filter((r) => r.hilo === j.hilo);
          for (const r of mine) releaseReservation(j.project, r.raw, { actor: "escriba" });
          it.released = mine.length;
          it.closed_at = new Date().toISOString();
        }
        it.was_alive = false;
        changed = true;
      } else if (j.s.pid && !it.was_alive) {
        it.was_alive = true;
        changed = true;
      }
    }
    if (changed) saveState();
    if (next) {
      forced.delete(next.sid);
      await processOne(next);
    }
    // No thread to summarize: one learnings pass, else the index of the chats without a project (unassigned.mjs).
    else if (!(await learningStep(flujos, sessions)))
      await unassignedStep(sessions, flujos, {
        runClaude,
        readDelta,
        setRunning: (r) => {
          running = r;
        },
      });
  } catch (e) {
    state.last_error = errorMessage(e);
    saveState();
  } finally {
    ticking = false;
  }
}

export function startScribe() {
  if (!SCRIBE_ON) return;
  fs.mkdirSync(CWD, { recursive: true });
  setInterval(() => {
    tick();
  }, TICK_MS).unref?.();
  setTimeout(() => tick(), 3000);
}

/**
 * "Guardar ahora": fuerza la pasada de todas las sesiones de un hilo (sin esperar los 60 s).
 * @param {unknown} project
 * @param {unknown} hilo
 */
export function forceThread(project, hilo) {
  let n = 0;
  for (const [sid, it] of Object.entries(state.items))
    if (it.project === project && it.hilo === hilo) {
      forced.add(sid);
      n++;
    }
  setTimeout(() => tick(), 200);
  return { ok: true, sessions: n };
}

/** Bytes de transcripcion que se resumen al asignar una sesion con «incluir lo reciente» (~2 a 4 pasadas). */
export const RECENT_SPAN_BYTES = 1_500_000;

/**
 * Prepara una sesion recien asignada a un hilo. reciente=false: solo lo que venga desde ahora.
 * reciente=true: tambien el ultimo tramo de lo ya conversado (RECENT_SPAN_BYTES bytes). Si ya estaba en el estado,
 * se conserva lo avanzado (no se resume dos veces).
 */
/** @param {string} sid @param {{ project?: string, hilo?: string, transcript?: string, reciente?: boolean }} [opts] */
export function seedSession(sid, { project, hilo, transcript, reciente = false } = {}) {
  if (!sid || !transcript || state.items[sid]) return { ok: true, ya: !!state.items[sid] };
  let size = 0;
  try {
    size = fs.statSync(transcript).size;
  } catch {
    return { ok: false, reason: "sin_transcripcion" };
  }
  state.items[sid] = {
    project,
    hilo,
    offset: reciente ? Math.max(0, size - RECENT_SPAN_BYTES) : size,
    size,
    status: "nuevo",
    seeded: reciente ? "reciente" : "desde_ahora",
  };
  saveState();
  return { ok: true, pendiente_kb: Math.round((size - state.items[sid].offset) / 1024) };
}

/**
 * Fuerza la pasada de una sola sesion (boton «Guardar y cerrar» / «Terminar»).
 * @param {string} sid
 */
export function forceSession(sid) {
  const it = state.items[sid];
  if (!it) return { ok: false, reason: "sin_hilo" };
  // Con menos de MIN_BYTES pendientes el tick nunca la procesa: no dejarla «en cola» para siempre.
  if (Math.max(0, (it.size ?? 0) - (it.offset ?? 0)) < MIN_BYTES) return { ok: true, nada: true };
  forced.add(sid);
  setTimeout(() => tick(), 200);
  return { ok: true };
}

/**
 * Estado del escribano para una sesion: cuanto falta y si esta corriendo.
 * @param {string} sid
 * @returns {SessionScribeStatus}
 */
export function sessionScribeStatus(sid) {
  const it = state.items[sid];
  if (!it) return { on: SCRIBE_ON, conocida: false };
  const pend = Math.max(0, (it.size ?? 0) - (it.offset ?? 0));
  return {
    on: SCRIBE_ON,
    conocida: true,
    project: it.project,
    hilo: it.hilo,
    pendiente_kb: Math.round(pend / 1024),
    al_dia: pend < MIN_BYTES,
    corriendo: running?.sid === sid,
    en_cola: forced.has(sid),
    status: it.status,
    error: it.error ?? null,
    last_run: it.last_run ?? null,
    result: it.result ?? null,
  };
}

/** Relee los tamaños de las transcripciones (para «Terminar»: lo ultimo que se dijo debe entrar en la pasada). */
export async function refresh() {
  await tick();
}

// ---------- consolidacion de la ficha («Terminar sesion») ----------
const FICHA_SYSTEM = `Eres el escribano de un pseudoproyecto de trabajo. Mantienes al dia la FICHA del proyecto (su estado vivo) a partir de la bitacora de un hilo recien actualizada o de lo ultimo de la conversacion principal del proyecto. Escribes en espanol, conciso, con datos literales. Nunca inventas ni deduces.`;

/**
 * Where a card update comes from: a thread log, or the recent conversation of a main session (no thread).
 * @typedef {{ tipo: "hilo" | "conversacion", nombre: string, texto: string }} CardSource
 */

/** @param {{ project: string, fuente: CardSource, ficha: string, fecha: string }} args */
export function buildFichaPrompt({ project, fuente, ficha, fecha }) {
  const esHilo = fuente.tipo === "hilo";
  const de = esHilo ? `el hilo ${fuente.nombre}` : `la conversacion principal (chat ${fuente.nombre})`;
  return `Proyecto: ${project} · Fuente: ${de} · Fecha: ${fecha}

REGLAS
1. Responde SOLO con el markdown completo de la ficha actualizada. Sin explicaciones ni bloque de codigo.
2. Si ${esHilo ? "el hilo" : "la conversacion"} no aporta nada que cambie la ficha, responde exactamente: SIN_CAMBIOS
3. Reescribe, no agregues al final. LIMITE DURO: ${LIMITS.ficha - 300} caracteres en total (la ficha actual tiene ${ficha.length}). La ficha es el ESTADO del proyecto, no la bitacora: no copies el relato, causas raiz ni listas de archivos (eso vive en hilos y transcripciones); deja una linea por tema con el dato clave. Si te pasas, condensa lo mas antiguo.
4. Conserva el titulo, las secciones y su orden. Las lineas de cita del encabezado (las que empiezan con ">") se copian EXACTAS, salvo la de "Actualizada:". No borres lo que se refiere a otros hilos ni a otros temas que la fuente no menciona: solo integra lo nuevo y quita lo que la fuente deja superado (bloqueos resueltos, pasos ya hechos).${esHilo ? "" : " La conversacion puede incluir charla, pruebas y pasos intermedios: quedate solo con decisiones, resultados verificados, cambios hechos (archivos, commits, IDs) y pendientes."}
5. Actualiza: la linea "Actualizada:" (fecha ${fecha}, "consolidada por el escribano desde ${de}"), el estado actual, decisiones, bloqueos y proximos pasos.${esHilo ? ` Tambien la fila de "${fuente.nombre}" en la tabla de Hilos (columna Estado, una frase).` : " La tabla de Hilos se copia igual (puedes cambiar solo la columna Estado si la conversacion lo dice)."}
6. La seccion "En curso / reservas" se copia EXACTA, linea por linea.
7. Copia literal IDs, commits, ramas, rutas, tablas, cifras y fechas. Lo no confirmado, marcalo "(no confirmado)".
8. Seccion "## No repetir" (creala antes de "## Hilos" si no existe): errores e intentos fallidos que ${esHilo ? 'el hilo registra en "Errores y lo que se probo"' : "aparecen en la conversacion"} y que sirven a cualquier sesion del proyecto. Una linea cada uno: "<que evitar o hacer> (por que; [AAAA-MM-DD])". Maximo 6 lineas: las propias de un hilo se quedan en el hilo. No la borres al condensar.

<ficha_actual>
${ficha.trim()}
</ficha_actual>

<${esHilo ? `hilo_actualizado nombre="${fuente.nombre}"` : "conversacion_reciente"}>
${fuente.texto.trim()}
</${esHilo ? "hilo_actualizado" : "conversacion_reciente"}>`;
}

/**
 * Sesion principal sin hilo: texto de la conversacion que la ficha todavia no integro. Parte de donde quedo la ultima
 * consolidacion de esa sesion (state.fichas[sid]) o del ultimo RECENT_SPAN_BYTES de la transcripcion; se queda con los
 * ultimos MAX_DELTA caracteres (lo mas reciente define el estado).
 * @param {string} sid
 * @param {string} transcript
 * @returns {{ ok: true, texto: string, next: number, size: number } | { ok: false, reason: string }}
 */
export function recentConversation(sid, transcript) {
  let size = 0;
  try {
    size = fs.statSync(transcript).size;
  } catch {
    return { ok: false, reason: "sin_transcripcion" };
  }
  const r = readFrom(transcript, state.fichas?.[sid] ?? Math.max(0, size - RECENT_SPAN_BYTES));
  return r ? { ok: true, ...r } : { ok: false, reason: "sin_transcripcion" };
}

/**
 * Reads the transcript from `offset` to its end (the last MAX_DELTA characters when there is more), or null when it
 * cannot be read.
 * @param {string} transcript
 * @param {number} offset
 * @returns {{ texto: string, next: number, size: number } | null}
 */
function readFrom(transcript, offset) {
  let size = 0;
  try {
    size = fs.statSync(transcript).size;
  } catch {
    return null;
  }
  let off = offset;
  let texto = "";
  for (let i = 0; i < 200 && off < size; i++) {
    const d = readDelta(transcript, off);
    if (d.next <= off) break;
    texto = (texto ? `${texto}\n` : "") + d.text;
    if (texto.length > MAX_DELTA) texto = texto.slice(-MAX_DELTA);
    off = d.next;
  }
  return { texto, next: off, size };
}
/**
 * @param {string} sid
 * @param {number} next
 */
function markCard(sid, next) {
  state.fichas ??= {};
  state.fichas[sid] = next;
  saveState();
}

/**
 * Texto de una seccion "## <empieza por nombre>" hasta la siguiente "## " (o null).
 * @param {string} md
 * @param {string} nombre
 * @returns {{ i: number, j: number, text: string } | null}
 */
function seccion(md, nombre) {
  const lines = md.split("\n");
  const i = lines.findIndex(
    (l) =>
      /^##\s+/.test(l) &&
      l
        .replace(/^##\s+/, "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .startsWith(nombre),
  );
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !/^##\s+/.test(lines[j])) j++;
  return { i, j, text: lines.slice(i, j).join("\n") };
}
/**
 * @param {string} md
 * @param {string} nombre
 * @param {string | null | undefined} original
 */
function reponerSeccion(md, nombre, original) {
  const a = seccion(md, nombre);
  if (!a || original == null) return md;
  const lines = md.split("\n");
  lines.splice(a.i, a.j - a.i, ...original.split("\n"));
  return lines.join("\n");
}

const sleep = (/** @type {number} */ ms) => new Promise((ok) => setTimeout(ok, ms));

/**
 * Reescribe la ficha integrando el hilo indicado (Haiku, misma llamada aislada que los hilos). Salvaguardas: la
 * seccion de reservas se repone tal cual, la tabla de Hilos debe seguir teniendo todos sus hilos, no se pisa la
 * ficha si alguien la cambio mientras se resumia y se guarda copia en <proyecto>/.escriba/_ficha/.
 * Sin hiloFile y con { transcript }: la fuente es lo reciente de la conversacion (sesion principal sin hilo).
 * Devuelve { ok, result: "escrita" | "sin_cambios", chars?, cost? } o { ok:false, reason }.
 * @param {string} project
 * @param {string | null} hiloFile
 * @param {{ sid?: string, transcript?: string | null }} [opts]
 * @returns {Promise<CardResult>}
 */
export async function consolidateCard(project, hiloFile, { sid = "", transcript = null } = {}) {
  if (!SCRIBE_ON) return { ok: false, reason: "escriba_apagado" };
  const fichaPath = path.join(PROJECTS_DIR, project, "ficha.md");
  const t0 = Date.now();
  while ((running || ticking) && Date.now() - t0 < 240_000) await sleep(500);
  if (running || ticking) return { ok: false, reason: "escriba_ocupado" };
  const hilo = hiloFile ? hiloFile.replace(/\.md$/, "") : null;
  const etiqueta = hilo ? `hilo ${hilo}` : `conversación ${sid.slice(0, 8)}`;
  running = { sid: sid || "ficha", project, hilo: `${hilo ?? "(principal)"} → ficha`, since: new Date().toISOString() };
  try {
    /** @type {string} */
    let ficha;
    /** @type {number} */
    let mtime0;
    /** @type {CardSource} */
    let fuente;
    /** @type {ReturnType<typeof recentConversation> | null} */
    let conv = null;
    try {
      ficha = fs.readFileSync(fichaPath, "utf8").replace(/\r/g, "");
      mtime0 = fs.statSync(fichaPath).mtimeMs;
    } catch {
      return { ok: false, reason: "sin_ficha" };
    }
    if (hilo && hiloFile) {
      try {
        const texto = fs.readFileSync(path.join(PROJECTS_DIR, project, "hilos", hiloFile), "utf8").replace(/\r/g, "");
        fuente = { tipo: "hilo", nombre: hilo, texto };
      } catch {
        return { ok: false, reason: "sin_hilo" };
      }
    } else {
      if (!transcript) return { ok: false, reason: "sin_fuente" };
      conv = recentConversation(sid, transcript);
      if (!conv.ok) return { ok: false, reason: conv.reason };
      if (conv.texto.trim().length < 200) {
        markCard(sid, conv.next);
        return { ok: true, result: "sin_cambios", cost: 0 };
      }
      fuente = { tipo: "conversacion", nombre: sid.slice(0, 8), texto: conv.texto };
    }
    const fecha = localMinute(); // the machine's time zone, like every other date the panel writes
    const limpiar = (/** @type {string} */ t) => {
      const s = t
        .trim()
        .replace(/^```(?:markdown|md)?\s*\n/, "")
        .replace(/\n```\s*$/, "")
        .trim();
      const k = s.indexOf("# Ficha");
      return k > 0 ? s.slice(k) : s;
    };
    const r = await runClaude(buildFichaPrompt({ project, fuente, ficha, fecha }), FICHA_SYSTEM, 300_000);
    if (!r.ok) return { ok: false, reason: "modelo", error: r.error };
    const out = r.text.trim();
    if (out === "SIN_CAMBIOS") {
      if (conv?.ok) markCard(sid, conv.next);
      return { ok: true, result: "sin_cambios", cost: r.cost };
    }
    let md = limpiar(out);
    // Se paso del limite: una pasada de condensacion sobre su propia salida.
    if (md.length > LIMITS.ficha && md.startsWith("# ")) {
      const r2 = await runClaude(
        `La ficha siguiente tiene ${md.length} caracteres y el limite es ${LIMITS.ficha - 300}. Condensala sin perder datos clave (IDs, rutas, cifras, fechas, pendientes). Conserva titulo, secciones, su orden, la tabla de Hilos completa y la seccion "En curso / reservas" exacta. Responde SOLO con el markdown.\n\n${md}`,
        FICHA_SYSTEM,
        300_000,
      );
      if (r2.ok) {
        const md2 = limpiar(r2.text);
        if (md2.startsWith("# ") && md2.length >= 400 && md2.length < md.length) md = md2;
        r.cost += r2.cost;
      }
    }
    if (!md.startsWith("# ") || md.length < 400)
      return { ok: false, reason: "respuesta_no_valida", error: clip(out, 160) };
    if (md.length > LIMITS.ficha * 1.25) return { ok: false, reason: "demasiado_larga", chars: md.length };
    // Reservas: siempre las originales (las libera releaseReservation, no el modelo).
    const res0 = seccion(ficha, "en curso");
    if (res0) md = reponerSeccion(md, "en curso", res0.text);
    // Tabla de hilos: no puede perder filas.
    const tabla0 = seccion(ficha, "hilos"),
      tabla1 = seccion(md, "hilos");
    if (tabla0) {
      if (!tabla1) return { ok: false, reason: "perdio_tabla_hilos" };
      const nombres = [...tabla0.text.matchAll(/hilos\/([\w.-]+\.md)/g)].map((m) => m[1]);
      const falta = nombres.filter((n) => !tabla1.text.includes(n));
      if (falta.length) return { ok: false, reason: "perdio_hilos", falta };
    }
    let mtime1 = 0;
    try {
      mtime1 = fs.statSync(fichaPath).mtimeMs;
    } catch {}
    if (mtime1 !== mtime0) return { ok: false, reason: "ficha_cambio" };
    backup(project, "_ficha.md", ficha);
    writeCardByScribe(
      project,
      `${md}\n`,
      `desde ${etiqueta}${sid && hilo ? ` · chat ${sid.slice(0, 8)}` : ""} · ${md.length} caracteres · US$ ${r.cost.toFixed(4)}`,
    );
    if (conv?.ok) markCard(sid, conv.next);
    return { ok: true, result: "escrita", chars: md.length, over: md.length > LIMITS.ficha, cost: r.cost };
  } finally {
    running = null;
  }
}

// ---------- learnings: "No repetir" (main session) and "Reglas aprendidas" (every chat of the project) ----------
/**
 * @param {string} p
 * @returns {{ text: string | null, mtime: number }} the file's text (null when missing) and its modification time
 */
function readWithMtime(p) {
  try {
    return { text: fs.readFileSync(p, "utf8").replace(/\r/g, ""), mtime: fs.statSync(p).mtimeMs };
  } catch {
    return { text: null, mtime: 0 };
  }
}

/**
 * One learnings pass for a chat: reads what is new from state.aprend[sid], asks Haiku for the errors (main session
 * only) and the explicit rules, and writes the card and/or the instructions in one commit of the scribe. A malformed
 * answer writes nothing and the chat is tried again after BACKOFF_MS.
 * @param {{ sid: string, project: string, hilo: string | null, transcript: string }} chat
 * @returns {Promise<LearnResult>}
 */
async function learnChat({ sid, project, hilo, transcript }) {
  state.aprend ??= {};
  state.aprend[sid] ??= { project, offset: 0 };
  const it = state.aprend[sid];
  const d = readFrom(transcript, it.offset ?? 0);
  if (!d) return { ok: false, reason: "sin_transcripcion" };
  Object.assign(it, { project, hilo, size: d.size });
  if (d.texto.trim().length < 200) {
    it.offset = d.next;
    saveState();
    return { ok: true, result: "nada" };
  }
  const base = path.join(PROJECTS_DIR, project);
  const fichaPath = path.join(base, "ficha.md");
  const instrPath = path.join(base, INSTRUCTIONS_FILE);
  const f0 = readWithMtime(fichaPath);
  const i0 = readWithMtime(instrPath);
  if (f0.text == null) return { ok: false, reason: "sin_ficha" };
  const principal = !hilo;
  const fecha = localDay();
  const r = await runClaude(
    buildLearningsPrompt({
      project,
      sid,
      principal,
      noRepetir: bullets(f0.text, "No repetir"),
      reglas: bullets(i0.text ?? "", RULES_SECTION),
      texto: d.texto,
      fecha,
    }),
    LEARNINGS_SYSTEM,
    180_000,
  );
  it.last_try = new Date().toISOString();
  if (!r.ok) {
    Object.assign(it, { status: "error", error: r.error, retry_at: Date.now() + BACKOFF_MS });
    saveState();
    return { ok: false, reason: "modelo", error: r.error };
  }
  it.cost_usd = Math.round(((it.cost_usd ?? 0) + r.cost) * 1e6) / 1e6;
  const a = parseLearnings(r.text);
  if (!a.ok) {
    Object.assign(it, { status: "error", error: a.reason, retry_at: Date.now() + BACKOFF_MS });
    saveState();
    return { ok: false, reason: a.reason };
  }
  /** @type {{ rel: string, text: string }[]} */
  const files = [];
  /** @type {string[]} */
  const det = [];
  const ficha1 = principal ? applyDontRepeat(f0.text, a.no_repetir) : null;
  if (ficha1) {
    files.push({ rel: "ficha.md", text: ficha1.endsWith("\n") ? ficha1 : `${ficha1}\n` });
    det.push(`no repetir ${a.no_repetir?.length ?? 0}`);
  }
  const instr1 = a.reglas.length
    ? applyRules(i0.text, a.reglas, { project, fecha, sid, max: LIMITS.instrucciones })
    : null;
  if (instr1) {
    files.push({ rel: INSTRUCTIONS_FILE, text: instr1.text });
    det.push(`${instr1.added} regla(s)`);
  }
  if (files.length) {
    // Another writer changed the files while the model worked: it is redone next pass (the offset does not move).
    if (readWithMtime(fichaPath).mtime !== f0.mtime || readWithMtime(instrPath).mtime !== i0.mtime) {
      Object.assign(it, { status: "reintento", error: "cambio en disco" });
      saveState();
      return { ok: false, reason: "cambio_en_disco" };
    }
    if (ficha1) backup(project, "_ficha.md", f0.text);
    const w = writeFilesByScribe(
      project,
      files,
      "aprendizajes",
      `chat ${sid.slice(0, 8)} · ${det.join(" · ")} · US$ ${r.cost.toFixed(4)}`,
    );
    if (!w.ok) return { ok: false, reason: w.reason };
  }
  Object.assign(it, {
    offset: d.next,
    status: "ok",
    error: null,
    retry_at: null,
    last_run: new Date().toISOString(),
    result: files.length ? "escrito" : "sin_cambios",
    ultimo: det.join(" · ") || null,
  });
  saveState();
  return {
    ok: true,
    result: files.length ? "escrito" : "sin_cambios",
    no_repetir: ficha1 ? (a.no_repetir?.length ?? 0) : 0,
    reglas: instr1?.added ?? 0,
    cost: r.cost,
  };
}

/**
 * Picks the project chat with the most pending learnings and runs one pass over it. True when it processed one.
 * Incognito chats and archived projects are never read.
 * @param {ProjectsList} flujos
 * @param {SessionRow[]} sessions
 * @returns {Promise<boolean>}
 */
async function learningStep(flujos, sessions) {
  state.aprend ??= {};
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  state.aprend_desde ??= new Date().toISOString();
  const createdMs = Date.parse(state.aprend_desde);
  /** @type {{ sid: string, project: string, hilo: string | null, transcript: string, pending: number } | null} */
  let best = null;
  let changed = false;
  for (const p of flujos.projects) {
    if (p.slug === UNASSIGNED || p.archivado) continue;
    for (const c of p.chats ?? []) {
      const s = byId.get(c.session_id);
      if (!s?.transcript_path || isIncognito(s)) continue;
      let size = 0;
      try {
        size = fs.statSync(s.transcript_path).size;
      } catch {
        continue;
      }
      let it = state.aprend[c.session_id];
      if (!it) {
        // Chats that already existed when this was switched on start from their end ("Terminar" integrates the earlier part on request).
        const started = Date.parse(s.started_at ?? s.last_activity ?? "0");
        it = state.aprend[c.session_id] = { project: p.slug, offset: started && started >= createdMs ? 0 : size };
        changed = true;
      }
      const pending = size - (it.offset ?? 0);
      const idle = (Date.now() - Date.parse(s.last_activity ?? "0")) / 1000;
      const ready =
        (!it.retry_at || Date.now() > it.retry_at) &&
        (!s.pid ? pending >= MIN_BYTES * 5 : pending >= APR_MIN_BYTES && !BUSY_STATES.has(s.state) && idle >= IDLE_S);
      if (ready && (!best || pending > best.pending))
        best = {
          sid: c.session_id,
          project: p.slug,
          hilo: c.hilo ?? null,
          transcript: s.transcript_path,
          pending,
        };
    }
  }
  if (changed) saveState();
  if (!best) return false;
  running = {
    sid: best.sid,
    project: best.project,
    hilo: `${best.hilo ?? "(principal)"} → aprendizajes`,
    since: new Date().toISOString(),
  };
  try {
    await learnChat(best);
  } finally {
    running = null;
  }
  return true;
}

/**
 * "Terminar": a learnings pass of that session without waiting for the threshold (it waits for the scribe's turn).
 * @param {string} sid
 * @param {{ project?: string, hilo?: string | null, transcript?: string | null }} [opts]
 * @returns {Promise<LearnResult>}
 */
export async function learnSession(sid, { project, hilo = null, transcript } = {}) {
  if (!SCRIBE_ON) return { ok: false, reason: "escriba_apagado" };
  if (!sid || !project || !transcript) return { ok: false, reason: "parametros" };
  const t0 = Date.now();
  while ((running || ticking) && Date.now() - t0 < 240_000) await sleep(500);
  if (running || ticking) return { ok: false, reason: "escriba_ocupado" };
  state.aprend ??= {};
  // A session never seen: its last stretch is taken (the same the card consolidation looks at).
  if (!state.aprend[sid]) {
    let size = 0;
    try {
      size = fs.statSync(transcript).size;
    } catch {}
    state.aprend[sid] = { project, offset: Math.max(0, size - RECENT_SPAN_BYTES) };
  }
  running = { sid, project, hilo: `${hilo ?? "(principal)"} → aprendizajes`, since: new Date().toISOString() };
  try {
    return await learnChat({ sid, project, hilo, transcript });
  } finally {
    running = null;
  }
}

/**
 * "Proponer": a draft of instrucciones.md from the card, the threads and the current instructions. Saves nothing.
 * @param {string} project
 * @returns {Promise<ProposalResult>}
 */
export async function proposeInstructions(project) {
  if (!SCRIBE_ON) return { ok: false, reason: "escriba_apagado" };
  const base = path.join(PROJECTS_DIR, project);
  /** @type {string} */
  let ficha;
  try {
    ficha = fs.readFileSync(path.join(base, "ficha.md"), "utf8").replace(/\r/g, "");
  } catch {
    return { ok: false, reason: "sin_ficha" };
  }
  let actual = "";
  try {
    actual = fs.readFileSync(path.join(base, INSTRUCTIONS_FILE), "utf8").replace(/\r/g, "");
  } catch {}
  /** @type {{ nombre: string, texto: string, m: number }[]} */
  let hilos = [];
  try {
    hilos = fs
      .readdirSync(path.join(base, "hilos"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => {
        const p = path.join(base, "hilos", f);
        return {
          nombre: f.replace(/\.md$/, ""),
          texto: fs.readFileSync(p, "utf8").replace(/\r/g, ""),
          m: fs.statSync(p).mtimeMs,
        };
      })
      .sort((a, b) => b.m - a.m)
      .slice(0, 6);
  } catch {}
  const t0 = Date.now();
  while ((running || ticking) && Date.now() - t0 < 240_000) await sleep(500);
  if (running || ticking) return { ok: false, reason: "escriba_ocupado" };
  running = { sid: "instrucciones", project, hilo: "→ propuesta de instrucciones", since: new Date().toISOString() };
  try {
    const r = await runClaude(
      buildProposalPrompt({ project, ficha, hilos, actual, max: LIMITS.instrucciones }),
      PROPOSAL_SYSTEM,
      240_000,
    );
    if (!r.ok) return { ok: false, reason: "modelo", error: r.error };
    const markdown = cleanProposal(r.text, project);
    if (markdown.length < 80) return { ok: false, reason: "respuesta_no_valida" };
    return { ok: true, markdown, chars: markdown.length, cost: r.cost };
  } finally {
    running = null;
  }
}

/**
 * Agrega a cada hilo el estado del escribano (para la vista Proyectos).
 * @param {ProjectsList} flujos
 * @returns {ProjectsList}
 */
export function annotate(flujos) {
  for (const p of flujos.projects)
    for (const h of p.hilos) {
      const items = Object.entries(state.items)
        .filter(([, it]) => it.project === p.slug && it.hilo === h.name)
        .map(([sid, it]) => ({ sid, ...it }));
      const pending = items.reduce((a, it) => a + Math.max(0, (it.size ?? 0) - (it.offset ?? 0)), 0);
      const last =
        items
          .map((it) => it.last_run)
          .filter(Boolean)
          .sort()
          .at(-1) ?? null;
      const err = items.find((it) => it.status === "error");
      h.escriba = {
        on: SCRIBE_ON,
        last_run: last,
        pending_kb: Math.round(pending / 1024),
        sessions: items.length,
        running: running?.project === p.slug && running?.hilo === h.name,
        error: err?.error ?? null,
        cost_usd: Math.round(items.reduce((a, it) => a + (it.cost_usd ?? 0), 0) * 1e4) / 1e4,
        passes: items.reduce((a, it) => a + (it.passes ?? 0), 0),
        forced: items.some((it) => forced.has(it.sid)),
      };
    }
  // «sueltos»: every chat of the index, not only those of the last 7 days.
  for (const p of flujos.projects) if (p.sueltos) p.chats = unassignedChats(p.chats);
  flujos.escriba = { on: SCRIBE_ON, model: MODEL, running, sueltos: unassignedStatus() };
  return flujos;
}
