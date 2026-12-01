/**
 * The subcommands of claude-sessions for agents: choques, proyectos, ficha, vscode, terminar. Each one prints its result
 * with `out` (JSON with --json) and ends the process with the stable exit code of src/cli/args.mjs.
 */
import { detectClashes, whoEdits } from "../activity/clashes.mjs";
import { restartVscode, showVscode, VSCODE_ON, vscodeState } from "../automation/vscode-rescue.mjs";
import { PORT } from "../config.mjs";
import { errorField, errorMessage } from "../errors.mjs";
import { listProjects } from "../projects/model.mjs";
import { collectSessions } from "../sessions/index.mjs";
import { fail, flag, me, out, pos, val } from "./args.mjs";

// ---------------- choques ----------------
export async function clashes() {
  const ruta = pos[0];
  if (!ruta) fail(2, "falta_ruta", "uso: claude-sessions choques <ruta> [--horas N] [--excluir <id>]");
  const horas = Number(val("--horas")) || undefined;
  const sessions = collectSessions({ hours: 48 }).sessions;
  const otras = whoEdits(sessions, ruta, { horas, excluir: me });
  // Choques ya existentes entre otras sesiones (no cuenta el que solo incluye a quien pregunta).
  const choques = detectClashes(sessions, { ruta, horas });
  const libre = !otras.length && !choques.length;
  const lines = [];
  if (libre) lines.push(`libre: ninguna otra sesión abierta tocó ${ruta}${horas ? ` en ${horas} h` : ""}`);
  for (const s of otras) {
    lines.push(
      `${s.nivel === "archivo" ? "ARCHIVO" : "repo   "}  ${s.title}  [${s.session_id.slice(0, 8)}] ${s.state}${s.git_branch ? `  rama ${s.git_branch}` : ""}`,
    );
    if (s.archivos.length) lines.push(`         ${s.archivos.join(", ")}`);
  }
  for (const c of choques) {
    lines.push(
      `choque ${c.nivel}: ${c.file ?? c.repo} entre ${c.sesiones.map((s) => `${s.title} [${s.session_id.slice(0, 8)}]`).join(", ")}`,
    );
  }
  out({ ok: true, ruta, libre, excluida: me, otras, choques }, lines.join("\n"), libre ? 0 : 3);
}

// ---------------- proyectos y ficha ----------------
export function projects() {
  const ps = listProjects([]).projects.map((p) => ({
    slug: p.slug,
    title: p.title,
    updated: p.updated,
    ficha_chars: p.ficha_chars,
    ficha_over: p.ficha_over,
    reservas: p.reservas.map((r) => ({ hilo: r.hilo, target: r.target, motivo: r.motivo, at: r.at, vencida: r.stale })),
    hilos: p.hilos.map((h) => ({ name: h.name, estado: h.estado, chars: h.chars, over: h.over })),
  }));
  const text = ps
    .map(
      (p) =>
        `${p.slug.padEnd(34)} ${String(p.ficha_chars).padStart(5)} car${p.ficha_over ? " (pasada)" : ""}  ${p.hilos.length} hilos` +
        `${p.reservas.length ? `  ${p.reservas.length} reserva(s)` : ""}  ${p.updated ?? ""}`,
    )
    .join("\n");
  out({ ok: true, proyectos: ps }, text || "sin proyectos");
}

export function card() {
  const slug = pos[0];
  if (!slug) fail(2, "falta_proyecto", "uso: claude-sessions ficha <proyecto>");
  const p = listProjects([]).projects.find((x) => x.slug.toLowerCase() === slug.toLowerCase());
  if (!p) fail(1, "no_existe", `no existe el proyecto «${slug}» (claude-sessions proyectos)`);
  out(
    {
      ok: true,
      slug: p.slug,
      title: p.title,
      updated: p.updated,
      path: p.ficha_path,
      chars: p.ficha_chars,
      over: p.ficha_over,
      bloqueos: p.bloqueos,
      inconsistencias: p.inconsistencias,
      proximos: p.proximos,
      reservas: p.reservas.map((r) => ({ raw: r.raw, hilo: r.hilo, target: r.target, at: r.at, vencida: r.stale })),
      hilos: p.hilos.map((h) => ({ name: h.name, estado: h.estado, file: h.file, chars: h.chars })),
      markdown: p.markdown,
    },
    p.markdown,
  );
}

// ---------------- vscode ----------------
export async function vscode() {
  const accion = pos[0] ?? "estado";
  if (!["estado", "mostrar", "reiniciar"].includes(accion))
    fail(2, "accion", "uso: claude-sessions vscode [estado|mostrar|reiniciar --si [--force]]");
  if (!VSCODE_ON) fail(1, "solo_windows", "solo funciona en Windows");
  if (accion === "reiniciar" && !flag("--si")) {
    fail(
      2,
      "confirmar",
      "reiniciar cierra todos los procesos de VS Code y corta los turnos en curso de Claude: agrega --si para confirmarlo",
    );
  }
  const r =
    accion === "estado"
      ? await vscodeState()
      : accion === "mostrar"
        ? await showVscode()
        : await restartVscode({ force: flag("--force") });
  if (r.reason === "script_error") fail(1, "script_error", `error: ${r.detail}`);
  const ventanas = (r.ventanas ?? []).map(
    (w) =>
      `  ${w.sana ? "ok " : "!! "} ${w.titulo}${w.sana ? "" : `  (${[!w.visible && "oculta", w.minimizada && "minimizada", w.fuera_pantalla && "fuera de pantalla", w.cloaked && "otro escritorio"].filter(Boolean).join(", ")})`}`,
  );
  const head =
    accion === "estado"
      ? r.texto
      : r.reason === "ya_visible"
        ? "VS Code ya estaba visible: no se tocó"
        : r.ok
          ? accion === "mostrar"
            ? `VS Code a la vista${r.hechos?.length ? ` (${r.hechos.join(", ")})` : ""}`
            : `VS Code reiniciado (${r.cerrados ?? 0} procesos cerrados)`
          : `no se pudo: ${r.reason}${r.reason === "sana" ? " (hay una ventana visible; usa --force para reiniciarlo igual)" : ""}`;
  const sug =
    accion === "estado" && r.sugerencia
      ? `sugerencia: claude-sessions vscode ${r.sugerencia}${r.sugerencia === "reiniciar" ? " --si" : ""}`
      : "";
  const code = accion === "estado" ? (r.diagnostico === "ok" || r.diagnostico === "sin_vscode" ? 0 : 3) : r.ok ? 0 : 1;
  out(r, [head, `${r.procesos ?? 0} procesos Code.exe`, ...ventanas, sug].filter(Boolean).join("\n"), code);
}

// ---------------- terminar (via el panel en marcha) ----------------
export async function finish() {
  const id = pos[0];
  if (!id || !/^[0-9a-f-]{8,36}$/i.test(id))
    fail(2, "falta_id", "uso: claude-sessions terminar <id de sesion> [--sin-cerrar]");
  const s = collectSessions({ hours: 72 }).sessions.find((x) =>
    x.session_id.toLowerCase().startsWith(id.toLowerCase()),
  );
  if (!s) fail(1, "no_encontrada", `no encontré la sesión ${id}`);
  const base = `http://127.0.0.1:${PORT}`;
  /** @type {{ ok?: boolean, reason?: string, error?: string }} */
  let r;
  try {
    // El token de escritura va dentro del HTML del panel (solo se sirve en 127.0.0.1; lo mismo hace web/js/token.js).
    const html = await (await fetch(`${base}/`)).text();
    const token = html.match(/name="monitor-token"\s+content="([0-9a-f]+)"/i)?.[1];
    if (!token) fail(1, "sin_token", "el panel respondió sin token");
    const res = await fetch(`${base}/api/flujos/sesion/terminar`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-monitor-token": token },
      body: JSON.stringify({ session: s.session_id, cerrar: !flag("--sin-cerrar") }),
    });
    r = /** @type {{ ok?: boolean, reason?: string, error?: string }} */ (await res.json());
  } catch (e) {
    const cause = e instanceof Error ? e.cause : undefined;
    fail(1, "panel_caido", `el panel no responde en ${base} (${errorField(cause, "code") ?? errorMessage(e)})`);
  }
  out(
    { ...r, session_id: s.session_id, title: s.title },
    r.ok
      ? `«${s.title}»: terminando en segundo plano (avance: GET ${base}/api/flujos/sesion/${s.session_id}/terminar)`
      : `no se pudo: ${r.reason ?? r.error}`,
    r.ok ? 0 : 1,
  );
}
