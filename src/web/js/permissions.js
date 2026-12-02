// Top bar of pending permission prompts.
// Prompts are DEDUCED from each session's transcript (GET /api/pendientes), not from the PermissionRequest hook (the
// allowManagedHooksOnly policy blocks it). Approve/Reject posts to /responder with the reviewed request id (expect): the
// server selects the session's tab in the window that holds it and presses the dialog's Yes/No through UI Automation,
// and refuses when the session moved on to another prompt. It never opens a vscode:// link from the browser (that link
// lands in the last active window, which answers with a new, empty chat). Chats with auto-accept on are approved by
// the server on its own (src/automation/auto-accept.mjs) and are marked as such here. A panel-owned session
// (row.motor "panel", src/panel-cli) is answered over the protocol, no tab involved; its row links to the inbox
// ("Responder aquí") instead of VS Code and its answer carries the same reviewed request id.

import { errorMessage } from "./errors.js";
import { icon } from "./icons.js";
import { actionWhy } from "./open.js";
import { $, esc, toast } from "./ui.js";

export const TOKEN =
  /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="monitor-token"]'))?.content ?? "";
/** @type {Record<string, string>} */
const KIND = { command: "Comando", edit: "Edición", plan: "Plan", choice: "Pregunta", tool: "Herramienta" };

/** @type {PendingItem[]} */
let pend = []; // pendientes actuales (del endpoint)
/** @type {Map<string, SessionRow>} */
let sessionsById = new Map();
const openDet = new Set(); // sesiones con el detalle desplegado
let collapsed = false; // barra plegada a mano

/** @param {string} url @param {unknown} body @returns {Promise<ActionResult>} */
async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-monitor-token": TOKEN },
    body: JSON.stringify(body),
  });
  return res.json().catch(() => ({ ok: false, reason: "red" }));
}

/** @param {SessionRow[]} [sessions] */
export async function loadPerms(sessions) {
  if (sessions) sessionsById = new Map(sessions.map((s) => [s.session_id, s]));
  try {
    /** @type {PendingPayload} */
    const payload = await (await fetch("/api/pendientes", { cache: "no-store" })).json();
    pend = payload.pendientes ?? [];
  } catch {
    return;
  }
  paint();
}

function paint() {
  const n = pend.length;
  const binary = pend.filter((r) => !r.manual);
  const btn = $("#btn-perm");
  if (btn) {
    btn.classList.toggle("on", n > 0);
    // With nothing pending only the icon (the top bar has no room for more; the title says it).
    btn.innerHTML = n
      ? `${icon("shieldCheck")}<span class="lbl">Aprobar aquí</span> <span class="perm-n">${n}</span>`
      : icon("shield");
    btn.classList.toggle("icon", !n);
    btn.title = n
      ? `${n} permiso(s) esperando tu decisión (deducidos del transcript). Clic para mostrar/ocultar.`
      : "No hay permisos pendientes.";
  }
  const bar = $("#permbar");
  if (!bar) return;
  if (!n || collapsed) {
    bar.innerHTML = "";
    return;
  }
  const safe = binary.filter((r) => !r.risky);
  bar.innerHTML = `<div class="permbar">
    <div class="ph">${icon("shield")}<b>${n} permiso${n > 1 ? "s" : ""} pendiente${n > 1 ? "s" : ""}</b>
      <span class="muted">revisa antes de aprobar · los riesgosos y las preguntas, uno por uno</span><span class="spacer"></span>
      ${safe.length ? `<button class="btn primary" data-perm-bulk="allow">${icon("checkAll")}Aprobar ${safe.length === binary.length ? "todos" : `${safe.length} seguros`}</button>` : ""}
      ${binary.length ? `<button class="btn danger" data-perm-bulk="deny">${icon("x")}Rechazar todos</button>` : ""}
    </div>
    <ul class="plist">${pend.map(item).join("")}</ul>
  </div>`;
}

/** @param {PendingItem} r */
function detailHtml(r) {
  const d = r.detail ?? {};
  if (r.kind === "edit")
    return `<div class="diff"><pre class="del">${esc(d.old || "—")}</pre><pre class="add">${esc(d.new || "—")}</pre></div>`;
  if (d.command) return `<pre class="cmd">${esc(d.command)}</pre>`;
  if (d.plan) return `<pre class="cmd">${esc(d.plan)}</pre>`;
  if (r.kind === "choice")
    return `<div class="pq">${(r.questions ?? []).map((q) => `<b>${esc(q.question)}</b>${(q.options ?? []).length ? `<ul class="popts">${q.options.map((o) => `<li>${esc(o.label)}</li>`).join("")}</ul>` : ""}`).join("")}</div>`;
  if (d.input) return `<pre class="cmd">${esc(d.input)}</pre>`;
  return "";
}

/** @param {PendingItem} r */
function item(r) {
  const s = sessionsById.get(r.session_id);
  const body = detailHtml(r);
  const isOpen = openDet.has(r.session_id);
  const panel = r.motor === "panel";
  const actions = r.manual
    ? panel
      ? `<a class="btn" href="#" data-goto="${esc(r.session_id)}">${icon("terminal")}Responder aquí</a>`
      : `<a class="btn" href="${esc(r.open_url)}" data-perm-open>${icon("external")}Elegir en VS Code</a>`
    : `<button class="btn" data-perm-one="deny" data-sid="${esc(r.session_id)}">${icon("x")}Rechazar</button>
       <button class="btn primary" data-perm-one="allow" data-sid="${esc(r.session_id)}">${icon("check")}Aprobar</button>`;
  return `<li class="preq ${r.risky ? "risky" : ""}" data-pid="${esc(r.session_id)}">
    <div class="pmain">
      <span class="ptool">${icon(r.tool === "Bash" || r.tool === "PowerShell" ? "terminal" : r.kind === "edit" ? "pencil" : "sparkles", { size: 14 })}${esc(KIND[r.kind] ?? r.tool ?? "Permiso")}</span>
      <div class="pbody">
        <div class="psum" title="${esc(r.summary)}">${esc(r.summary)}</div>
        <div class="pmeta">${panel ? `<a href="#" data-goto="${esc(r.session_id)}">${esc(r.title)}</a> <span class="pill panelpill">CLI</span>` : s ? `<a href="${esc(r.open_url)}" data-perm-open>${esc(r.title)}</a>` : `<span>${esc(r.title)}</span>`}
          ${r.workspace ? `<span class="muted">· ${esc(r.workspace)}</span>` : ""}
          ${r.risky ? `<span class="pill conflict">${icon("alert", { size: 12 })}${esc(r.risk_reason)}</span>` : ""}
          ${r.manual ? `<span class="pill">preferencia · tú eliges</span>` : ""}
          ${r.auto_accept && !r.manual ? `<span class="pill autoacc" title="Aceptación automática activa: el panel lo aprueba solo">${icon("zap", { size: 12 })}se aprueba solo</span>` : ""}</div>
      </div>
      ${body ? `<button class="btn ghost icon" data-perm-toggle title="Ver detalle">${icon("chevron", { cls: isOpen ? "" : "rot-90" })}</button>` : ""}
      ${actions}
    </div>
    ${body && isOpen ? `<div class="pdetail">${body}</div>` : ""}
  </li>`;
}

// Approve/Reject one prompt: the server activates the session's tab itself (no link) and presses Yes/No.
/** @param {PendingItem} r @param {string | undefined} decision */
const answer = (r, decision) =>
  post(`/api/sesiones/${r.session_id}/responder`, {
    decision: decision === "allow" ? "yes" : "no",
    expect: r.id ?? undefined,
  });

/** @param {string | undefined} sid @param {string | undefined} decision */
async function decideOne(sid, decision) {
  const r = pend.find((x) => x.session_id === sid);
  if (!r) return;
  if (
    r.risky &&
    decision === "allow" &&
    !confirm(`Pedido riesgoso (${r.risk_reason}):\n\n${r.summary}\n\n¿Aprobarlo igual?`)
  )
    return;
  if (r.motor === "otro") {
    toast("Esa sesión la maneja otro proceso (terminal u otra instancia del panel): respóndela ahí", "alert");
    return;
  }
  toast(`${decision === "allow" ? "Aprobando" : "Rechazando"}: ${r.title}…`, "external");
  const res = await answer(r, decision);
  toast(
    res.ok ? `${decision === "allow" ? "Aprobado" : "Rechazado"}: ${r.title}` : `${r.title}: ${actionWhy(res.reason)}`,
    res.ok ? (decision === "allow" ? "check" : "x") : "alert",
  );
  setTimeout(() => loadPerms(), 1200);
}

/** @param {string | undefined} decision */
async function decideBulk(decision) {
  const binary = pend.filter((r) => !r.manual);
  const target = decision === "allow" ? binary.filter((r) => !r.risky) : binary;
  if (!target.length) return;
  const list = target.map((r) => `• ${r.title}: ${r.summary.slice(0, 80)}`).join("\n");
  if (
    !confirm(
      `${decision === "allow" ? "Aprobar" : "Rechazar"} ${target.length} permiso(s):\n\n${list}\n\nSe hará uno por uno, en la pestaña de cada sesión.`,
    )
  )
    return;
  let ok = 0;
  for (const r of target) {
    const res = await answer(r, decision); // the server queues them: one at a time, each in its own tab
    if (res.ok) {
      ok++;
      toast(`${decision === "allow" ? "Aprobado" : "Rechazado"}: ${r.title}`, decision === "allow" ? "check" : "x");
    } else toast(`${r.title}: ${actionWhy(res.reason)}`, "alert");
  }
  toast(`${ok}/${target.length} ${decision === "allow" ? "aprobados" : "rechazados"}`, ok ? "check" : "alert");
  setTimeout(() => loadPerms(), 1200);
}

export function initPerms() {
  document.addEventListener("click", async (e) => {
    try {
      if (/** @type {Tgt} */ (e.target).closest("#btn-perm")) {
        collapsed = !collapsed;
        paint();
        return;
      }
      const li = /** @type {Tgt} */ (e.target).closest("[data-pid]");
      if (/** @type {Tgt} */ (e.target).closest("[data-perm-toggle]") && li) {
        const id = li.dataset.pid ?? "";
        openDet.has(id) ? openDet.delete(id) : openDet.add(id);
        paint();
        return;
      }
      // data-perm-open links are vscode://...session= links: open.js routes them through the server.
      const one = /** @type {Tgt} */ (e.target).closest("[data-perm-one]");
      if (one) {
        await decideOne(one.dataset.sid, one.dataset.permOne);
        return;
      }
      const bulk = /** @type {Tgt} */ (e.target).closest("[data-perm-bulk]");
      if (bulk) {
        await decideBulk(bulk.dataset.permBulk);
        return;
      }
    } catch (err) {
      toast(`Error: ${errorMessage(err)}`, "alert");
    }
  });
}

/** @typedef {import("./ui.js").Tgt} Tgt */
/** @typedef {import("./api-types.js").ActionResult} ActionResult */
/** @typedef {import("./api-types.js").PendingItem} PendingItem */
/** @typedef {import("./api-types.js").PendingPayload} PendingPayload */
/** @typedef {import("./api-types.js").SessionRow} SessionRow */
