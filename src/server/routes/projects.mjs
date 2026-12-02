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
 *   POST /api/flujos/sesion/terminar              { session, cerrar? }  hilo → ficha → cierra la pestaña (flujos/terminar.mjs)
 *   GET  /api/flujos/sesion/<id>/terminar         progreso de ese cierre (paso, detalle, error)
 *   POST /api/escriba/ahora                       { project, hilo }
 *   GET  /api/flujos/historial?project=&file=&limit=   commits (actor, accion, archivos); file = ruta relativa a flujos/
 *   GET  /api/flujos/historial/diff?hash=&file=        diff de un commit
 *   POST /api/flujos/restaurar                    { hash, file }  ficha, hilo o proyecto.json a su version en ese commit
 *   POST /api/abrir                               { url, send }   chat de Claude Code en VS Code (flujos/abrir.mjs)
 */
import path from "node:path";
import { detectClashes } from "../../activity/clashes.mjs";
import { openInVsCode } from "../../automation/open-chat.mjs";
import { fetchWorkItem, workItemInfo } from "../../integrations/ado.mjs";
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
  saveThread,
  setTags,
  unassignSession,
  unlinkStory,
} from "../../projects/changes.mjs";
import { finishSession, finishStatus } from "../../projects/finish.mjs";
import { diffCommit, historyStatus, listHistory } from "../../projects/history.mjs";
import { listProjects, PROJECTS_DIR, read, SLUG } from "../../projects/model.mjs";
import { annotate, forceSession, forceThread, seedSession, sessionScribeStatus } from "../../projects/scribe.mjs";
import { suggestAssignments } from "../../projects/suggest.mjs";
import { collectSessions, isIncognito } from "../../sessions/index.mjs";

/** @typedef {import("../http.mjs").Router} Router */
/** @typedef {import("../../integrations/ado.mjs").WorkItem} WorkItem */
/** @typedef {import("../../projects/model.mjs").Thread} Thread */
/** @typedef {import("../../projects/model.mjs").Project} Project */
/** @typedef {import("../../projects/model.mjs").StoryLink} StoryLink */
/** @typedef {import("../../activity/clashes.mjs").Clash} Clash */
/** @typedef {Omit<Thread, "markdown">} ThreadSummary A thread without its text (asked for apart, GET /api/flujos/texto). */
/** @typedef {Omit<Project, "markdown" | "hilos" | "historias" | "us_detectadas"> & { hilos: ThreadSummary[], historias: (WorkItem & StoryLink)[], us_detectadas: WorkItem[] }} ProjectSummary One project of GET /api/flujos: no text, linked stories with their ADO info. */
/** @typedef {Omit<import("../../projects/model.mjs").ProjectsList, "projects"> & { projects: ProjectSummary[], historial: ReturnType<typeof historyStatus>, etiquetas: string[], choques: Clash[] }} ProjectsPayload GET /api/flujos. */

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
  const { markdown, ...card } = p;
  const info = workItemInfo(p.historias.map((h) => h.id));
  return {
    ...card,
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
    if (!SLUG.test(project) || project.startsWith(".") || (file && !/^[\w.-]+\.md$/.test(file)))
      return c.json(400, { ok: false, reason: "parametros" });
    const p = file ? path.join(PROJECTS_DIR, project, "hilos", file) : path.join(PROJECTS_DIR, project, "ficha.md");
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
        archivo: /^[\w.-]+\/(ficha\.md|proyecto\.json|hilos\/[\w.-]+\.md)$/.test(file ?? "") ? file : null,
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
}
