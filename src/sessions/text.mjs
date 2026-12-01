/**
 * Small text and record helpers shared by the sessions modules: clip, transcript text
 * extraction, human-prompt filter, tool-call labels, path normalising, time helpers.
 * Pure functions; reads and writes nothing.
 */
import path from "node:path";

export const nowIso = () => new Date().toISOString();

const pad2 = (/** @type {number} */ n) => String(n).padStart(2, "0");
/** The machine's local calendar day of `d` as YYYY-MM-DD (not the UTC day of `toISOString`). */
export const localDay = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** The machine's local date and time of `d` as YYYY-MM-DD HH:MM. */
export const localMinute = (d = new Date()) => `${localDay(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

export function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c?.type === "text")
    .map((c) => c.text)
    .join("\n");
}

/** Pedido escrito por la persona (descarta notificaciones, resultados de tools y avisos del sistema). */
export function humanPrompt(rec) {
  if (rec.type !== "user" || rec.isSidechain || rec.isMeta) return null;
  const content = rec.message?.content;
  if (Array.isArray(content) && content.some((c) => c?.type === "tool_result")) return null;
  let t = textOf(content);
  t = t
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "")
    .replace(/<\/?pasted_content[^>]*>/g, "")
    .trim();
  if (
    !t ||
    t.startsWith("<task-notification") ||
    t.startsWith("<local-command") ||
    t.startsWith("<command-") ||
    t.startsWith("[Request interrupted")
  )
    return null;
  return t;
}

export function clip(s, n = 280) {
  if (!s) return s ?? null;
  const one = String(s).replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** Descripcion corta de una llamada a herramienta: "Edit core.mjs", "Bash: Run tests"... */
export function actionLabel(c) {
  const i = c.input ?? {};
  const base = (p) => String(p).split(/[\\/]/).pop();
  if (i.description) return clip(i.description, 90);
  if (i.file_path) return base(i.file_path);
  if (i.notebook_path) return base(i.notebook_path);
  if (i.pattern) return clip(`"${i.pattern}"`, 60);
  if (i.skill) return `/${i.skill}`;
  if (i.command) return clip(i.command, 70);
  if (i.prompt) return clip(i.prompt, 70);
  return "";
}
export const normPath = (p) => path.resolve(p.replace(/^\/([a-z])\//i, "$1:/")).toLowerCase();

export const ms = (iso) => (iso ? Date.parse(iso) : 0);
