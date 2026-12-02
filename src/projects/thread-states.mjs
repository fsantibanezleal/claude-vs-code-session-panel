/**
 * State of each thread of a project, in the style of the Overview view of Claude Code Projects
 * (Waiting on you / Working / Ready for review / Landing / Idle / Resolved), computed from what the panel already
 * knows: the state of the thread's chats, the pull requests those chats cite (integrations/git.mjs, read only) and
 * the manual marks of proyecto.json ("hilos": { <hilo>: { resuelto, reabierto } }).
 *
 * Priority (the first rule that applies wins):
 *   1. resolved by hand (unless a chat of the thread had activity afterwards)
 *   2. te_espera     a live chat needs your input (a permission) or ended with a question
 *   3. trabajando    a live chat is working
 *   4. aterrizando   a PR of the thread is approved (it only needs completing)
 *   5. revision      a PR of the thread is open (in review, draft, waiting for the author or rejected)
 *   6. resuelto      automatic: all its PRs completed, the card table says closed, or RESOLVE_DAYS without activity
 *                    (unless you reopened it afterwards)
 *   7. quieto        none of the above
 * Pure functions (no disk): tested in test/projects/thread-states.test.mjs. The state names, the "overview" fields
 * and their texts are part of the GET /api/flujos payload and stay in Spanish.
 */

/** @typedef {import("../sessions/transcript.mjs").CitedPr} CitedPr */
/** @typedef {"te_espera" | "trabajando" | "revision" | "aterrizando" | "quieto" | "resuelto"} ThreadStateName */
/** @typedef {{ resuelto: string | null, reabierto: string | null }} ManualMark The manual marks of a thread (proyecto.json), as ISO times. */
/** @typedef {{ key: string, label?: string, detail?: string }} PrStateRef The readable state of a PR (git.mjs prState). */
/** @typedef {{ state?: PrStateRef | null, title?: string }} PrKnown What the PR cache knows about a PR. */
/** @typedef {CitedPr & { key: string, state: PrStateRef | null, title: string | null }} ThreadPr A PR cited by a thread's chats with its known state. */
/** @typedef {{ estado: ThreadStateName, motivo: string, prs: ThreadPr[] }} ThreadOverview Added to each thread as `overview`. */
/** @typedef {{ conteo: Record<ThreadStateName, number>, te_espera: number }} ProjectOverview Added to each project as `overview`. */
/** @typedef {Pick<import("./model.mjs").ProjectChat, "alive" | "state" | "last_activity"> & { asks_question?: boolean, prs?: CitedPr[] }} StateChat The fields of a chat the rules read. */
/** @typedef {{ estado?: string, mtime?: string | null, chats?: StateChat[] }} StateThread The fields of a thread the rules read. */
/** @typedef {StateThread & { name: string, overview?: ThreadOverview }} StatedThread A thread that annotateStates marks. */
/** @typedef {{ hilos?: StatedThread[], hilos_meta?: Record<string, Partial<ManualMark>>, chats?: StateChat[], overview?: ProjectOverview }} StatedProject A project that annotateStates marks. */

export const RESOLVE_DAYS = 7;
/** @type {ThreadStateName[]} */
export const THREAD_STATES = ["te_espera", "trabajando", "revision", "aterrizando", "quieto", "resuelto"];
/** @type {Record<ThreadStateName, string>} */
export const STATE_LABEL = {
  te_espera: "Te espera",
  trabajando: "Trabajando",
  revision: "Listo para revisión",
  aterrizando: "Aterrizando",
  quieto: "Quieto",
  resuelto: "Resuelto",
};

/** @param {string | null | undefined} iso */
const ms = (iso) => Date.parse(iso ?? "") || 0;
const OPEN_PR = new Set(["revision", "esperando", "borrador", "rechazado"]);
/** @param {CitedPr} p */
const prKey = (p) => `${p.repo}#${p.id}`;

/**
 * The distinct PRs the chats of a thread cite, with their known state.
 * @param {StateChat[] | undefined} chats
 * @param {Record<string, PrKnown>} [prs] "repo#id" -> what the cache knows
 * @returns {ThreadPr[]}
 */
export function threadPrs(chats, prs = {}) {
  /** @type {Map<string, ThreadPr>} */
  const out = new Map();
  for (const c of chats ?? [])
    for (const p of c.prs ?? []) {
      const k = prKey(p);
      if (!out.has(k)) out.set(k, { ...p, key: k, state: prs[k]?.state ?? null, title: prs[k]?.title ?? null });
    }
  return [...out.values()];
}

/**
 * The state of a thread.
 * @param {StateThread | undefined} h the thread: the card table's state text, its file time and its chats
 * @param {{ prs?: Record<string, PrKnown>, manual?: Partial<ManualMark> | null, now?: number }} [opts]
 * @returns {ThreadOverview}
 */
export function threadState(h, { prs = {}, manual = null, now = Date.now() } = {}) {
  const chats = h?.chats ?? [];
  const live = chats.filter((c) => c.alive);
  const lastActivity = Math.max(ms(h?.mtime), ...chats.map((c) => ms(c.last_activity)), 0);
  const list = threadPrs(chats, prs);
  /**
   * @param {ThreadStateName} estado
   * @param {string} motivo
   * @returns {ThreadOverview}
   */
  const res = (estado, motivo) => ({ estado, motivo, prs: list });

  if (manual?.resuelto && !(ms(manual.reabierto) > ms(manual.resuelto))) {
    const activityAfter = chats.some((c) => ms(c.last_activity) > ms(manual.resuelto) + 60_000);
    if (!activityAfter) return res("resuelto", "marcado como resuelto por ti");
  }
  const waiting =
    live.find((c) => c.state === "necesita_input") ??
    live.find((c) => (c.state === "esperando" || c.state === "en_pausa") && c.asks_question);
  if (waiting)
    return res(
      "te_espera",
      waiting.state === "necesita_input" ? "un chat espera tu permiso o respuesta" : "un chat terminó con una pregunta",
    );
  if (live.some((c) => c.state === "trabajando")) return res("trabajando", "un chat está trabajando");

  const keys = list.map((p) => p.state?.key).filter((k) => k !== undefined);
  if (keys.includes("aprobado")) return res("aterrizando", "PR aprobado: falta completarlo");
  if (keys.some((k) => OPEN_PR.has(k))) return res("revision", "PR abierto esperando revisión");

  const reopened = ms(manual?.reabierto) > ms(manual?.resuelto);
  if (!reopened) {
    // With a chat still open, a completed PR does not close the thread (another PR may come).
    if (
      !live.length &&
      list.length &&
      keys.length === list.length &&
      keys.every((k) => k === "completado" || k === "abandonado")
    )
      return res("resuelto", "sus PR se completaron");
    if (/^cerrad/i.test(String(h?.estado ?? "").trim())) return res("resuelto", "la ficha lo marca cerrado");
  }
  const since = Math.max(lastActivity, reopened ? ms(manual?.reabierto) : 0);
  if (since && now - since > RESOLVE_DAYS * 864e5) return res("resuelto", `${RESOLVE_DAYS} días sin actividad`);
  return res("quieto", live.length ? "chat abierto sin trabajo pendiente" : "sin chats trabajando");
}

/**
 * Adds `overview` to each thread and `overview` = { count per state, te_espera } to each project. Mutates and returns data.
 * @param {{ projects?: StatedProject[] }} data
 * @param {Record<string, PrKnown>} [prs]
 * @param {{ now?: number }} [opts]
 * @returns {{ projects?: StatedProject[] }}
 */
export function annotateStates(data, prs = {}, { now = Date.now() } = {}) {
  for (const p of data.projects ?? []) {
    const count = /** @type {Record<ThreadStateName, number>} */ (Object.fromEntries(THREAD_STATES.map((k) => [k, 0])));
    for (const h of p.hilos ?? []) {
      h.overview = threadState(h, { prs, manual: p.hilos_meta?.[h.name] ?? null, now });
      count[h.overview.estado]++;
    }
    p.overview = { conteo: count, te_espera: count.te_espera };
  }
  return data;
}

/**
 * Every PR cited by the chats of the projects (to ask git.mjs for their state at once).
 * @param {{ projects?: { chats?: StateChat[] }[] }} data
 * @returns {CitedPr[]}
 */
export function citedPrs(data) {
  /** @type {Map<string, CitedPr>} */
  const out = new Map();
  for (const p of data.projects ?? []) for (const c of p.chats ?? []) for (const x of c.prs ?? []) out.set(prKey(x), x);
  return [...out.values()];
}
