/**
 * Rutas de pseudoproyectos (ficha + hilos), escribano, historial y apertura de chats.
 *   GET  /api/flujos                              proyectos (sin el texto de fichas e hilos), choques, etiquetas
 *   GET  /api/flujos/texto?project=&file=         texto de la ficha (file vacio) o de hilos/<file>
 *   POST /api/flujos/proyecto                     { slug, title, objetivo, semillas, etiquetas }
 *   POST /api/flujos/hilo                         { project, name, objetivo }
 *   POST /api/flujos/hilo/guardar                 { project, file, markdown, mtime }
 *   POST /api/flujos/hilo/mover                   { project, file, destino }
 *   POST /api/flujos/hilo/sacar                   { project, file }
 *   POST /api/flujos/liberar                      { project, line }
 *   POST /api/flujos/etiquetas                    { project, etiquetas[] }   proyecto.json
 *   POST /api/flujos/historia                     { project, id }   vincula un work item (lo lee de ADO, solo lectura)
 *   POST /api/flujos/historia/lote                { project, ids[] } varias en un commit
 *   POST /api/flujos/historia/quitar              { project, id }
 *   POST /api/flujos/historia/refrescar           { project }       vuelve a leer de ADO sus historias
 *   GET  /api/flujos/sesiones                     { sid: { project, hilo, via } | { sugerencias[] } } de las sesiones de 7 dias
 *   POST /api/flujos/asignar                      { session, project, hilo, nuevo_hilo, objetivo, reciente }   (un chat incógnito: { ok: false, reason: "incognito" })
 *   POST /api/flujos/desasignar                   { session }
 *   GET  /api/flujos/sesion/<id>                  estado del escribano para esa sesion
 *   POST /api/flujos/sesion/guardar               { session }  fuerza su pasada del escribano
 *   POST /api/flujos/sesion/terminar              { session, cerrar? }  hilo → ficha → cierra la pestaña (projects/finish.mjs)
 *   GET  /api/flujos/sesion/<id>/terminar         progreso de ese cierre (paso, detalle, error)
 *   POST /api/escriba/ahora                       { project, hilo }
 *   GET  /api/flujos/historial?project=&file=&limit=   commits (actor, accion, archivos); file = ruta relativa a flujos/
 *   GET  /api/flujos/historial/diff?hash=&file=        diff de un commit
 *   POST /api/flujos/restaurar                    { hash, file }  ficha, hilo o proyecto.json a su version en ese commit
 *   POST /api/abrir                               { url, send }   chat de Claude Code en VS Code (automation/open-chat.mjs)
 *   POST /api/flujos/hilo/estado                  { project, hilo, resuelto }   marks a thread resolved / reopens it (projects/thread-states.mjs)
 *   POST /api/flujos/ajustes                      { project, archivado?, avisos?, perfil? }   proyecto.json
 *   POST /api/flujos/instrucciones                { project, markdown, mtime }  instrucciones.md (the fixed rules)
 *   POST /api/flujos/instrucciones/proponer       { project }  a draft by the scribe (saves nothing)
 *   GET  /api/flujos/costos?mes=AAAA-MM           cost equivalent to the API per project and thread (activity/costs.mjs + chat assignment)
 *   GET  /api/flujos/avisos                       { sid: "turnos" | "solo_input" | "silencio" } for the browser alerts
 *   POST /api/herencia                            { parent, project, hilo }  "Seguir desde la ficha": the new session inherits (projects/inheritance.mjs)
 *   GET  /api/herencia                            { child: parent } of the last inheritances applied
 */
import path from "node:path";
import { detectClashes } from "../../activity/clashes.mjs";
import { analyzeMonth } from "../../activity/costs.mjs";
import { openInVsCode } from "../../automation/open-chat.mjs";
import { fetchWorkItem, workItemInfo } from "../../integrations/ado.mjs";
import { prInfo } from "../../integrations/git.mjs";
import {
  archiveThread,
  assignSession,
  createProject,
  createThread,
  linkStories,
  linkStory,
  moveThread,
  parseWorkItemId,
  releaseReservation,
  restoreVersion,
  saveInstructions,
  saveThread,
  setSettings,
  setTags,
  setThreadResolved,
  unassignSession,
  unlinkStory,
} from "../../projects/changes.mjs";
import { finishSession, finishStatus } from "../../projects/finish.mjs";
import { diffCommit, historyStatus, listHistory } from "../../projects/history.mjs";
import { inheritances, registerInheritance } from "../../projects/inheritance.mjs";
import { INSTRUCTIONS_FILE, listProjects, PROJECTS_DIR, read, SLUG } from "../../projects/model.mjs";
import {
  annotate,
  forceSession,
  forceThread,
  proposeInstructions,
  seedSession,
  sessionScribeStatus,
} from "../../projects/scribe.mjs";
import { suggestAssignments } from "../../projects/suggest.mjs";
import { annotateStates, citedPrs } from "../../projects/thread-states.mjs";
import { collectSessions, isIncognito } from "../../sessions/index.mjs";
import { setCapped } from "../../sessions/text.mjs";

/** @typedef {import("../http.mjs").Router} Router */
/** @typedef {import("../../integrations/ado.mjs").WorkItem} WorkItem */
/** @typedef {import("../../projects/model.mjs").Thread} Thread */
/** @typedef {import("../../projects/model.mjs").Project} Project */
/** @typedef {import("../../projects/model.mjs").StoryLink} StoryLink */
/** @typedef {import("../../activity/clashes.mjs").Clash} Clash */
/** @typedef {Omit<Thread, "markdown">} ThreadSummary A thread without its text (asked for apart, GET /api/flujos/texto). */
/** @typedef {Omit<Project, "markdown" | "hilos" | "historias" | "us_detectadas" | "instrucciones"> & { hilos: ThreadSummary[], historias: (WorkItem & StoryLink)[], us_detectadas: WorkItem[], instrucciones: Omit<import("../../projects/model.mjs").ProjectInstructions, "markdown"> }} ProjectSummary One project of GET /api/flujos: no text (card, threads, instructions), linked stories with their ADO info. */
/** @typedef {Omit<import("../../projects/model.mjs").ProjectsList, "projects"> & { projects: ProjectSummary[], historial: ReturnType<typeof historyStatus>, etiquetas: string[], choques: Clash[] }} ProjectsPayload GET /api/flujos. */

/** @typedef {import("../../activity/costs.mjs").MonthAnalysis} MonthAnalysis */
/** @typedef {import("../../projects/model.mjs").AlertMode} AlertMode */
/** @typedef {{ usd: number, mensajes: number, sesiones: number, usd_por_mensaje: number | null }} ThreadCost The month's cost of one thread. */
/** @typedef {{ usd: number, mensajes: number, recache_usd: number, sesiones: number, por_hilo: Record<string, ThreadCost>, sin_hilo_usd: number, usd_por_mensaje: number | null }} ProjectCost The month's cost of one project. */
/** @typedef {{ ok: true, mes: string, generado: string, total_usd: number, fuera_de_proyectos_usd: number, proyectos: Record<string, ProjectCost> }} ProjectCosts GET /api/flujos/costos. */

/** @returns {import("../../projects/model.mjs").SessionRow[]} */
const sesiones7d = () => collectSessions({ hours: 168, includeArchived: true }).sessions;
const SIDP = /^\/api\/flujos\/sesion\/([0-9a-f-]{36})$/i;
const SIDT = /^\/api\/flujos\/sesion\/([0-9a-f-]{36})\/terminar$/i;

/**
 * Quita el texto completo (se pide aparte con /api/flujos/texto): de ~330 KB a ~30 KB por consulta. Historias:
 * lo vinculado + titulo/tipo/estado desde la cache de ADO (lo vencido se refresca en segundo plano).
 * @param {Project} p
 * @returns {ProjectSummary}
 */
function aligerar(p) {
  const { markdown, instrucciones, ...card } = p;
  const { markdown: instructionsText, ...instructions } = instrucciones;
  const info = workItemInfo(p.historias.map((h) => h.id));
  return {
    ...card,
    instrucciones: instructions,
    hilos: p.hilos.map(({ markdown: text, ...h }) => h),
    historias: p.historias.map((h, i) => ({ ...info[i], ...h })),
    us_detectadas: workItemInfo(p.us_detectadas),
  };
}

/** @param {Router} router */
export function register(router) {
  router.get("/api/flujos", (c) => {
    const sessions = sesiones7d();
    const data = annotate(listProjects(sessions));
    annotateStates(data, prInfo(citedPrs(data)));
    const projects = data.projects.map(aligerar);
    /** @type {ProjectsPayload} */
    const payload = {
      ...data,
      projects,
      historial: historyStatus(),
      etiquetas: [...new Set(projects.flatMap((p) => p.etiquetas))].sort(),
      choques: detectClashes(sessions),
    };
    c.json(200, payload);
  });
  router.get("/api/flujos/texto", (c) => {
    const project = c.query.get("project") ?? "",
      file = c.query.get("file") ?? "";
    if (
      !SLUG.test(project) ||
      project.startsWith(".") ||
      (file && file !== "@instrucciones" && !/^[\w.-]+\.md$/.test(file))
    )
      return c.json(400, { ok: false, reason: "parametros" });
    // "@instrucciones" is no file name (it cannot be one: "@" is outside the thread name alphabet): it reads instrucciones.md.
    const p =
      file === "@instrucciones"
        ? path.join(PROJECTS_DIR, project, INSTRUCTIONS_FILE)
        : file
          ? path.join(PROJECTS_DIR, project, "hilos", file)
          : path.join(PROJECTS_DIR, project, "ficha.md");
    const text = read(p);
    c.json(200, text === null ? { ok: false, reason: "no_existe" } : { ok: true, text });
  });

  router.post("/api/flujos/proyecto", (c) =>
    c.json(
      200,
      createProject(c.body.slug, c.body.title, c.body.objetivo, c.body.semillas, { etiquetas: c.body.etiquetas }),
    ),
  );
  router.post("/api/flujos/hilo", (c) => c.json(200, createThread(c.body.project, c.body.name, c.body.objetivo)));
  router.post(
    "/api/flujos/hilo/guardar",
    (c) => c.json(200, saveThread(c.body.project, c.body.file, c.body.markdown, c.body.mtime)),
    { limit: 200_000 },
  );
  router.post("/api/flujos/hilo/mover", (c) => c.json(200, moveThread(c.body.project, c.body.file, c.body.destino)));
  router.post("/api/flujos/hilo/sacar", (c) => c.json(200, archiveThread(c.body.project, c.body.file)));
  router.post("/api/flujos/liberar", (c) => c.json(200, releaseReservation(c.body.project, c.body.line)));

  router.post("/api/flujos/etiquetas", (c) => c.json(200, setTags(c.body.project, c.body.etiquetas)));
  router.post("/api/flujos/historia", async (c) => {
    const id = parseWorkItemId(c.body.id);
    if (!id) return c.json(200, { ok: false, reason: "id_invalido" });
    const info = await fetchWorkItem(id);
    const r = linkStory(c.body.project, id, info);
    c.json(200, r.ok ? { ...r, info } : r);
  });
  router.post(
    "/api/flujos/historia/lote",
    async (c) => {
      // filter(Boolean) drops the nulls (and the id 0); the cast tells the checker so.
      const ids = /** @type {number[]} */ (
        (Array.isArray(c.body.ids) ? c.body.ids : []).map(parseWorkItemId).filter(Boolean)
      ).slice(0, 40);
      if (!ids.length) return c.json(200, { ok: false, reason: "sin_ids" });
      const infos = Object.fromEntries(workItemInfo(ids).map((x) => [String(x.id), x]));
      for (const id of ids) if (!infos[id]?.title) infos[id] = await fetchWorkItem(id); // lo que no estaba en cache
      c.json(200, linkStories(c.body.project, ids, infos));
    },
    { limit: 16 * 1024 },
  );
  router.post("/api/flujos/historia/quitar", (c) => c.json(200, unlinkStory(c.body.project, c.body.id)));
  router.post(
    "/api/flujos/historia/refrescar",
    async (c) => {
      const p = listProjects([]).projects.find((x) => x.slug === c.body.project);
      if (!p) return c.json(200, { ok: false, reason: "no_existe" });
      for (const h of p.historias) await fetchWorkItem(h.id);
      c.json(200, { ok: true, n: p.historias.length });
    },
    { limit: 4096 },
  );

  // ---------- sesiones <-> proyectos ----------
  router.get("/api/flujos/sesiones", (c) => {
    const sessions = sesiones7d();
    const flujos = listProjects(sessions);
    c.json(200, {
      asignaciones: suggestAssignments(sessions, flujos),
      proyectos: flujos.projects.map((p) => ({
        slug: p.slug,
        title: p.title,
        etiquetas: p.etiquetas,
        hilos: p.hilos.map((h) => h.name),
      })),
    });
  });
  router.post("/api/flujos/asignar", (c) => {
    const sid = String(c.body.session ?? "").toLowerCase();
    const s = sesiones7d().find((x) => x.session_id === sid);
    if (isIncognito(s)) return c.json(200, { ok: false, reason: "incognito" }); // leaves no trace: it enters no project
    /** @type {string | null} */
    let hilo = c.body.hilo ? String(c.body.hilo) : null;
    if (c.body.nuevo_hilo) {
      const r = createThread(c.body.project, c.body.nuevo_hilo, c.body.objetivo ?? "");
      if (!r.ok) return c.json(200, { ...r, paso: "crear_hilo" });
      hilo = String(c.body.nuevo_hilo).trim();
    }
    const r = assignSession(c.body.project, sid, hilo, { titulo: s?.title ?? "" });
    if (r.ok && hilo && s?.transcript_path && typeof c.body.project === "string")
      return c.json(200, {
        ...r,
        escriba: seedSession(sid, {
          project: c.body.project,
          hilo,
          transcript: s.transcript_path,
          reciente: !!c.body.reciente,
        }),
      });
    c.json(200, r);
  });
  router.post("/api/flujos/desasignar", (c) => c.json(200, unassignSession(c.body.session)));
  router.get(SIDP, (c) => c.json(200, sessionScribeStatus(c.params[0].toLowerCase())));
  router.post("/api/flujos/sesion/guardar", (c) =>
    c.json(200, forceSession(String(c.body.session ?? "").toLowerCase())),
  );
  router.post("/api/flujos/sesion/terminar", (c) =>
    c.json(200, finishSession(c.body.session, { cerrar: c.body.cerrar !== false })),
  );
  router.get(SIDT, (c) => c.json(200, finishStatus(c.params[0])));

  router.post("/api/escriba/ahora", (c) => c.json(200, forceThread(c.body.project, c.body.hilo)));

  router.get("/api/flujos/historial", async (c) => {
    const project = c.query.get("project"),
      file = c.query.get("file");
    c.json(
      200,
      await listHistory({
        proyecto: /^[\w-]+$/.test(project ?? "") ? project : null,
        archivo: /^[\w.-]+\/(ficha\.md|proyecto\.json|instrucciones\.md|hilos\/[\w.-]+\.md)$/.test(file ?? "")
          ? file
          : null,
        limit: c.query.get("limit"),
      }),
    );
  });
  router.get("/api/flujos/historial/diff", async (c) =>
    c.json(200, await diffCommit(c.query.get("hash"), c.query.get("file") || null)),
  );
  router.post("/api/flujos/restaurar", async (c) => c.json(200, await restoreVersion(c.body.hash, c.body.file)));

  router.post("/api/abrir", async (c) => c.json(200, await openInVsCode(c.body.url, { send: !!c.body.send })), {
    limit: 64 * 1024,
  });

  // ---------- Projects v2: thread state, settings, instructions, costs and alerts ----------
  router.post("/api/flujos/hilo/estado", (c) =>
    c.json(200, setThreadResolved(c.body.project, c.body.hilo, !!c.body.resuelto)),
  );
  router.post("/api/flujos/ajustes", (c) => {
    const changes = Object.fromEntries(
      ["archivado", "avisos", "perfil"].filter((k) => k in c.body).map((k) => [k, c.body[k]]),
    );
    c.json(200, setSettings(c.body.project, changes));
  });
  router.post(
    "/api/flujos/instrucciones",
    (c) => c.json(200, saveInstructions(c.body.project, c.body.markdown, c.body.mtime ?? null)),
    { limit: 80_000 },
  );
  // A draft of instrucciones.md from the card, the threads and the current text; the editor saves it only on "Guardar".
  router.post("/api/flujos/instrucciones/proponer", async (c) => {
    const project = String(c.body.project ?? "");
    if (!SLUG.test(project) || project.startsWith(".")) return c.json(400, { ok: false, reason: "parametros" });
    c.json(200, await proposeInstructions(project));
  });
  router.get("/api/flujos/costos", (c) => {
    const month = c.query.get("mes") || new Date().toISOString().slice(0, 7);
    // The same text analyzeMonth throws for a bad month: the answer never carries an exception message.
    if (!/^\d{4}-\d{2}$/.test(month)) return c.json(400, { ok: false, reason: "mes inválido" });
    c.json(200, projectCosts(month));
  });
  router.get("/api/flujos/avisos", (c) => c.json(200, alertModes()));

  // "Seguir desde la ficha": the new session inherits note, pinned, auto-accept, title and project/thread
  // (projects/inheritance.mjs).
  router.post("/api/herencia", (c) =>
    c.json(
      200,
      registerInheritance({
        parent: c.body.parent,
        project: c.body.project || null,
        hilo: c.body.hilo || null,
      }),
    ),
  );
  router.get("/api/herencia", (c) => c.json(200, inheritances()));
}

/**
 * Puts the child session in the project and thread of its parent and, with a thread, seeds it in the scribe (from its
 * start). The assign function of the inheritance tick (main.mjs).
 * @param {string} project
 * @param {import("../../projects/model.mjs").SessionRow} child
 * @param {string | null} hilo
 */
export function assignChild(project, child, hilo) {
  const r = assignSession(project, child.session_id, hilo || null, { titulo: child.title ?? "" });
  if (r.ok && hilo && child.transcript_path)
    return {
      ...r,
      escriba: seedSession(child.session_id, { project, hilo, transcript: child.transcript_path, reciente: false }),
    };
  return r;
}

/**
 * Session -> { slug, hilo } of the projects (with the sessions of the last `hours`).
 * @param {number} hours
 * @returns {Map<string, { slug: string, hilo: string | null }>}
 */
function sessionOwners(hours) {
  const sessions = collectSessions({ hours, includeArchived: true }).sessions;
  /** @type {Map<string, { slug: string, hilo: string | null }>} */
  const owners = new Map();
  for (const p of listProjects(sessions).projects)
    for (const ch of p.chats ?? [])
      if (!owners.has(ch.session_id)) owners.set(ch.session_id, { slug: p.slug, hilo: ch.hilo });
  return owners;
}

/** @param {number} v */
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * Groups the month's sessions by project and thread. The sessions no project owns add up to `fuera_de_proyectos_usd`.
 * @param {string} month
 * @param {Pick<MonthAnalysis, "total_usd" | "por_sesion">} analysis
 * @param {Map<string, { slug: string, hilo: string | null }>} owners
 * @returns {ProjectCosts}
 */
export function groupCostsByProject(month, analysis, owners) {
  /** @type {Record<string, ProjectCost>} */
  const projects = {};
  let outside = 0;
  for (const [sid, x] of Object.entries(analysis.por_sesion ?? {})) {
    const owner = owners.get(sid);
    if (!owner) {
      outside += x.usd;
      continue;
    }
    let t = projects[owner.slug];
    if (!t) {
      t = { usd: 0, mensajes: 0, recache_usd: 0, sesiones: 0, por_hilo: {}, sin_hilo_usd: 0, usd_por_mensaje: null };
      projects[owner.slug] = t;
    }
    t.usd += x.usd;
    t.mensajes += x.mensajes;
    t.recache_usd += x.recache_usd;
    t.sesiones++;
    if (owner.hilo) {
      let h = t.por_hilo[owner.hilo];
      if (!h) {
        h = { usd: 0, mensajes: 0, sesiones: 0, usd_por_mensaje: null };
        t.por_hilo[owner.hilo] = h;
      }
      h.usd += x.usd;
      h.mensajes += x.mensajes;
      h.sesiones++;
    } else t.sin_hilo_usd += x.usd;
  }
  for (const t of Object.values(projects)) {
    t.usd = r2(t.usd);
    t.recache_usd = r2(t.recache_usd);
    t.sin_hilo_usd = r2(t.sin_hilo_usd);
    t.usd_por_mensaje = t.mensajes ? r2(t.usd / t.mensajes) : null;
    for (const h of Object.values(t.por_hilo)) {
      h.usd = r2(h.usd);
      h.usd_por_mensaje = h.mensajes ? r2(h.usd / h.mensajes) : null;
    }
  }
  return {
    ok: true,
    mes: month,
    generado: new Date().toISOString(),
    total_usd: analysis.total_usd,
    fuera_de_proyectos_usd: r2(outside),
    proyectos: projects,
  };
}

/** @type {Map<string, { at: number, data: ProjectCosts }>} month -> its answer (capped: the month comes from the request) */
const costsCache = new Map();
/**
 * The month's equivalent cost per project and thread. Recomputed at most every 2 minutes.
 * @param {string} month
 * @returns {ProjectCosts}
 */
function projectCosts(month) {
  const prev = costsCache.get(month);
  if (prev && Date.now() - prev.at < 120_000) return prev.data;
  const analysis = analyzeMonth(month);
  const since = Date.parse(`${month}-01T00:00:00Z`);
  const hours = Math.max(24, Math.ceil((Date.now() - since) / 36e5) + 24);
  const data = groupCostsByProject(month, analysis, sessionOwners(hours));
  setCapped(costsCache, month, { at: Date.now(), data }, 24);
  return data;
}

/**
 * Per session of the projects whose alerts are not "normal" (archived projects stay silent).
 * @param {{ archivado: string | null, avisos: AlertMode, chats?: { session_id: string }[] }[]} projects
 * @returns {Record<string, AlertMode | "silencio">}
 */
export function alertsBySession(projects) {
  /** @type {Record<string, AlertMode | "silencio">} */
  const data = {};
  for (const p of projects) {
    const mode = p.archivado ? "silencio" : p.avisos;
    if (!mode || mode === "normal") continue;
    for (const ch of p.chats ?? []) data[ch.session_id] = mode;
  }
  return data;
}

let alertsCache = { at: 0, data: /** @type {Record<string, AlertMode | "silencio">} */ ({}) };
/** The alerts per session (alertsBySession) of the projects with the sessions of 7 days. Cache of 30 s. */
function alertModes() {
  if (Date.now() - alertsCache.at < 30_000) return alertsCache.data;
  alertsCache = { at: Date.now(), data: alertsBySession(listProjects(sesiones7d()).projects) };
  return alertsCache.data;
}
