/**
 * The CLI commands that act on the running panel (with its write token, only on 127.0.0.1): upstream feat/jefe f32245e.
 * Jarvis (a panel session that runs the panel, projects/jarvis.mjs) uses them, and so can any Claude chat.
 *
 *   pendientes                               permissions and questions that wait for your decision
 *   responder <id> --aprobar | --rechazar | --opcion "<etiqueta>" --expect <id del pedido>
 *   enviar <id> <texto...>                   writes to an open chat (panel or VS Code)
 *   archivar <id> [--no]                     archives (or unarchives) a chat
 *   hilo <proyecto> <hilo> --resuelto | --reabrir
 *   nueva <texto...> [--cwd <dir>] [--model m] [--effort e] [--modo m]   a panel session (CLI)
 *   derivar <texto...> [--lanzar [--opcion N | --todas]]   the "Jefe": which project/thread/chat it goes to; --lanzar launches it
 *
 * `responder` refuses to answer a permission of the session that asks (its own id, by CLAUDE_CODE_SESSION_ID or
 * --excluir) and any permission of the Jarvis session: those are answered by the person, never by the CLI.
 * An approval (`--aprobar`, `--opcion`) needs `--expect <request id>`, the id `pendientes` prints for the prompt that was
 * read: it travels as `expect`, and when the session has moved on to another prompt the panel answers "changed" and
 * nothing is approved (the same binding the page and the voice use).
 * The write token is read from the panel's own page; the panel is only ever reached on 127.0.0.1.
 */
import http from "node:http";
import { PORT } from "../config.mjs";
import { errorField, errorMessage } from "../errors.mjs";
import { formerIds, jarvisSessionId, readJarvisFile } from "../projects/jarvis-state.mjs";
import { collectSessions } from "../sessions/index.mjs";
import { clip } from "../sessions/text.mjs";
import { describe, launchOption, launchTasks } from "../web/js/jefe.js";
import { ACTION_COMMANDS, fail, flag, me, out, pos, val } from "./args.mjs";

/** @typedef {import("../web/js/jefe.js").JefeOption} JefeOption */
/** @typedef {import("../web/js/jefe.js").JefeTask} JefeTask */
/** @typedef {{ id?: string | null, session_id?: string, title?: string, kind?: string, summary?: string }} PendingItem */
/** What the routes answer, as far as the CLI reads it. @typedef {{ ok?: boolean, reason?: string, error?: string, session_id?: string, enviado?: boolean, opcion?: JefeOption, decision?: JefeOption, alternativas?: JefeOption[], tareas?: JefeTask[], auto?: boolean, pendientes?: PendingItem[] }} Reply */

// Native http without keep-alive (agent: false): with fetch, process.exit with open sockets breaks Node on Windows.
const BASE = `http://127.0.0.1:${PORT}`;
/** @type {string | null} */
let token = null;
/**
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [opts]
 * @returns {Promise<{ status: number, text: string }>}
 */
function request(path, { method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      `${BASE}${path}`,
      {
        method,
        agent: false,
        headers: {
          ...(data ? { "content-type": "application/json", "content-length": data.length } : {}),
          ...(token ? { "x-monitor-token": token } : {}),
        },
      },
      (res) => {
        let t = "";
        res.setEncoding("utf8");
        res.on("data", (d) => {
          t += d;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: t }));
      },
    );
    req.on("error", reject);
    req.setTimeout(240_000, () => req.destroy(new Error("timeout")));
    req.end(data ?? undefined);
  });
}
async function connect() {
  if (token) return;
  const { text } = await request("/");
  token = text.match(/name="monitor-token"\s+content="([0-9a-f]+)"/i)?.[1] ?? null;
  if (!token) throw Object.assign(new Error("el panel respondió sin token"), { reason: "sin_token" });
}
/**
 * @param {string} path
 * @param {unknown} [body] undefined = GET
 * @returns {Promise<Reply>}
 */
async function api(path, body) {
  await connect();
  const r = await request(path, body === undefined ? {} : { method: "POST", body });
  try {
    return JSON.parse(r.text);
  } catch {
    return { ok: false, reason: `http_${r.status}` };
  }
}
/**
 * @param {string} path
 * @param {Record<string, unknown>} [body]
 */
const post = (path, body) => api(path, body ?? {});

/**
 * Short or full id to the session (last 72 h).
 * @param {string | undefined} id
 */
function session(id) {
  if (!id || !/^[0-9a-f-]{6,36}$/i.test(id)) fail(2, "falta_id", "falta el id de la sesión (8 caracteres bastan)");
  const s = collectSessions({ hours: 72, includeArchived: true }).sessions.find((x) =>
    x.session_id.toLowerCase().startsWith(id.toLowerCase()),
  );
  if (!s) fail(1, "no_encontrada", `no encontré la sesión ${id}`);
  return s;
}
/**
 * @param {Reply} r
 * @param {string} okText
 */
const result = (r, okText) =>
  out(
    r,
    r.ok ? okText : `no se pudo: ${r.reason ?? r.error ?? "error"}${r.error && r.reason ? ` (${r.error})` : ""}`,
    r.ok ? 0 : 1,
  );

/** @param {string} sub one of ACTION_COMMANDS */
export async function action(sub) {
  if (!ACTION_COMMANDS.includes(sub)) return;
  try {
    switch (sub) {
      case "pendientes": {
        const xs = await api("/api/pendientes");
        const list = xs.pendientes ?? [];
        out(
          { ok: true, pendientes: list },
          list.length
            ? list
                .map(
                  (p) =>
                    `- ${String(p.session_id).slice(0, 8)} · ${clip(p.title ?? "", 50)} · ${p.kind ?? ""}: ${clip(p.summary ?? "", 160)}${p.id ? ` · pedido ${p.id}` : ""}`,
                )
                .join("\n")
            : "nada espera tu decisión",
        );
        return;
      }
      case "responder": {
        // Nobody answers the permission of the session that asks, and the Jarvis ones are the person's (checked on the
        // id as given, before any lookup, so a short id cannot slip by).
        const wanted = String(pos[0] ?? "").toLowerCase();
        const protectedIds = [me, jarvisSessionId(), ...formerIds(readJarvisFile())]
          .filter((x) => !!x)
          .map((x) => String(x).toLowerCase());
        if (wanted.length >= 6 && protectedIds.some((x) => x.startsWith(wanted)))
          fail(1, "self_approval", "no: ese permiso lo responde la persona, no la CLI (ni la sesión que lo pide)");
        const s = session(pos[0]);
        if (protectedIds.includes(s.session_id.toLowerCase()))
          fail(1, "self_approval", "no: ese permiso lo responde la persona, no la CLI (ni la sesión que lo pide)");
        const body = flag("--aprobar")
          ? { keys: ["1"] }
          : flag("--rechazar")
            ? { keys: ["2"] }
            : val("--opcion")
              ? { options: [val("--opcion")] }
              : null;
        if (!body)
          fail(2, "uso", 'uso: responder <id> --aprobar | --rechazar | --opcion "<etiqueta>" --expect <id del pedido>');
        // An approval is bound to the request that was read: without its id the panel would answer whatever prompt is
        // in line when this arrives.
        const expect = val("--expect");
        if (!expect && !flag("--rechazar")) {
          const ayuda =
            "falta --expect <id del pedido>: léelo con `pendientes` (el id va al final de la línea, «pedido <id>») y pásalo, así solo se aprueba lo que leíste";
          out({ ok: false, reason: "falta_expect", ayuda }, `no se pudo: ${ayuda}`, 2);
          return;
        }
        result(
          await post(`/api/sesiones/${s.session_id}/responder`, expect ? { ...body, expect } : body),
          `«${s.title}»: respondido`,
        );
        return;
      }
      case "enviar": {
        const s = session(pos[0]);
        const text = pos.slice(1).join(" ").trim();
        if (!text) fail(2, "no_text", "uso: enviar <id> <texto…>");
        result(await post(`/api/sesiones/${s.session_id}/enviar`, { text }), `enviado a «${s.title}»`);
        return;
      }
      case "archivar": {
        const s = session(pos[0]);
        result(
          await post(`/api/sesiones/${s.session_id}/meta`, { archived: !flag("--no") }),
          `«${s.title}»: ${flag("--no") ? "desarchivado" : "archivado"}`,
        );
        return;
      }
      case "hilo": {
        const [project, hilo] = pos;
        if (!project || !hilo || (!flag("--resuelto") && !flag("--reabrir")))
          fail(2, "uso", "uso: hilo <proyecto> <hilo> --resuelto | --reabrir");
        result(
          await post("/api/flujos/hilo/estado", { project, hilo, resuelto: flag("--resuelto") }),
          `${project}/${hilo}: ${flag("--resuelto") ? "resuelto" : "reabierto"}`,
        );
        return;
      }
      case "nueva": {
        const text = pos.join(" ").trim();
        const cwd = val("--cwd");
        if (!text || !cwd) fail(2, "uso", "uso: nueva <texto…> --cwd <carpeta> [--model m] [--effort e] [--modo m]");
        const r = await post("/api/sesiones/nueva", {
          cwd,
          prompt: text,
          model: val("--model"),
          effort: val("--effort"),
          modo: val("--modo"),
        });
        result(r, `sesión lanzada: ${r.session_id}`);
        return;
      }
      case "derivar": {
        const text = pos.join(" ").trim();
        if (text.length < 3) fail(2, "no_text", "uso: derivar <texto…> [--lanzar [--opcion N | --todas]]");
        const r = await post("/api/jefe", { texto: text });
        if (!r.ok || !r.decision) {
          result(r, "");
          return;
        }
        const ops = [r.decision, ...(r.alternativas ?? [])];
        const tasks = r.tareas ?? [];
        if (!flag("--lanzar")) {
          /**
           * @param {JefeOption} o
           * @param {number} i
           */
          const line = (o, i) =>
            `${i}. ${describe(o).titulo} · ${describe(o).detalle}${o.motivo ? ` — ${o.motivo}` : ""}`;
          out(
            r,
            [
              `confianza ${Math.round((r.decision.confianza ?? 0) * 100)} % · ${r.auto ? "el panel lo lanzaría solo" : "el panel preguntaría"}`,
              ...ops.map(line),
              ...(tasks.length
                ? [
                    "tareas (--todas):",
                    ...tasks.map((t, i) => `  ${i + 1}. ${describe(t.decision).titulo} ← «${clip(t.texto, 100)}»`),
                  ]
                : []),
            ].join("\n"),
          );
          return;
        }
        if (flag("--todas")) {
          if (!tasks.length) fail(2, "sin_tareas", "el mensaje no se separó en tareas");
          const res = await launchTasks(post, tasks);
          const allOk = res.every((x) => x.r.ok);
          out(
            { ok: allOk, resultados: res },
            res
              .map(
                (x) =>
                  `${x.r.ok ? "✓" : "✗"} ${describe(x.tarea.decision).titulo}${x.r.ok ? ` → ${x.r.session_id}` : `: ${x.r.reason}`}`,
              )
              .join("\n"),
            allOk ? 0 : 1,
          );
          return;
        }
        const o = ops[Number(val("--opcion") ?? 0)];
        if (!o) fail(2, "opcion", `opciones: 0 a ${ops.length - 1}`);
        const x = await launchOption(post, text, o);
        result(x, `${x.enviado ? "enviado a" : "lanzada en"} ${describe(x.opcion ?? o).titulo} → ${x.session_id}`);
        return;
      }
    }
  } catch (e) {
    const cause = e instanceof Error ? e.cause : undefined;
    fail(
      1,
      String(errorField(e, "reason") ?? "panel_caido"),
      `el panel no responde en ${BASE} (${errorField(cause, "code") ?? errorMessage(e)})`,
    );
  }
}
