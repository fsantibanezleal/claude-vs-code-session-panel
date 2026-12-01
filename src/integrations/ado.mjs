/**
 * Titulo, tipo y estado de los work items (historias de usuario) vinculados a los proyectos. SOLO LECTURA.
 *
 * Integracion opcional (config.azureDevOps.org). Usa el CLI az (la sesion de `az login`, sin PAT propio) y guarda
 * lo leido en <proyectos>/.ado.json (fuera de git). El panel responde siempre desde la cache; lo vencido (mas de
 * TTL) se refresca en segundo plano, de a uno, para no lanzar decenas de procesos az.
 */
import fs from "node:fs";
import path from "node:path";
import { ADO_ORG, PROJECTS_DIR } from "../config.mjs";
import { errorMessage } from "../errors.mjs";
import { azJson } from "./exec.mjs";

export { ADO_ORG };

const CACHE = path.join(PROJECTS_DIR, ".ado.json");
const TTL_MS = 6 * 3600 * 1000;
const ERR_RETRY_MS = 10 * 60 * 1000;

/** @typedef {{ "System.WorkItemType"?: string, "System.Title"?: string, "System.State"?: string, "System.AssignedTo"?: { displayName?: string } }} AdoFields The fields of a work item that `az boards work-item show` returns. */
/** @typedef {{ id?: unknown, url?: string | null, at?: string, error?: string, error_at?: string, [k: string]: unknown }} WorkItem */
/** @type {Record<string, WorkItem> | null} */
let cache = null;
/** @type {Set<number | string>} */
const cola = new Set();
let corriendo = false;
/** @type {((id: number | string) => Promise<object>) | null} */
let lector = null; // inyectable en pruebas: async (id) => { type, title, state, assigned }

/** @param {number | string} id */
export const workItemUrl = (id) => (ADO_ORG ? `${ADO_ORG}/_workitems/edit/${id}` : null);

/** The work item cache, read from disk on first use. */
function cargar() {
  if (cache) return cache;
  /** @type {Record<string, WorkItem>} */
  let loaded;
  try {
    loaded = JSON.parse(fs.readFileSync(CACHE, "utf8"));
  } catch {
    loaded = {};
  }
  cache = loaded;
  return loaded;
}
function guardar() {
  try {
    fs.writeFileSync(`${CACHE}.tmp`, JSON.stringify(cache, null, 1), "utf8");
    fs.renameSync(`${CACHE}.tmp`, CACHE);
  } catch {}
}

/**
 * Cambia el lector de ADO (pruebas).
 * @param {((id: number | string) => Promise<object>) | null} fn
 */
export function setReader(fn) {
  lector = fn;
  cache = {};
}

/**
 * Reads one work item with az (or the injected reader).
 * @param {number | string} id
 * @returns {Promise<object>} { type, title, state, assigned }
 */
async function leerAdo(id) {
  if (lector) return lector(id);
  if (!ADO_ORG) throw new Error("Azure DevOps no está configurado (azureDevOps.org en config.json)");
  const shown = /** @type {{ fields?: AdoFields } | null} */ (
    await azJson(["boards", "work-item", "show", "--id", String(Number(id)), "--org", ADO_ORG])
  );
  const f = shown?.fields ?? {};
  return {
    type: f["System.WorkItemType"] ?? null,
    title: f["System.Title"] ?? null,
    state: f["System.State"] ?? null,
    assigned: f["System.AssignedTo"]?.displayName ?? null,
  };
}

/**
 * Lee un work item ahora (al vincularlo) y actualiza la cache. Nunca lanza: devuelve { error } si falla.
 * @param {number | string} id
 * @returns {Promise<WorkItem>}
 */
export async function fetchWorkItem(id) {
  const store = cargar();
  try {
    const info = { id, ...(await leerAdo(id)), url: workItemUrl(id), at: new Date().toISOString() };
    store[id] = info;
    guardar();
    return info;
  } catch (e) {
    const prev = store[id] ?? { id, url: workItemUrl(id) };
    store[id] = { ...prev, error: errorMessage(e).slice(0, 300), error_at: new Date().toISOString() };
    guardar();
    return store[id];
  }
}

/** @param {WorkItem | undefined} x */
const vencido = (x) => {
  if (!x) return true;
  if (x.error_at && !x.at) return Date.now() - Date.parse(x.error_at) > ERR_RETRY_MS;
  return Date.now() - Date.parse(x.at ?? "0") > TTL_MS;
};

async function bombear() {
  if (corriendo) return;
  corriendo = true;
  try {
    while (cola.size) {
      const id = /** @type {number | string} */ (cola.values().next().value);
      cola.delete(id);
      await fetchWorkItem(id);
    }
  } finally {
    corriendo = false;
  }
}

/**
 * Info conocida de cada id (desde la cache) y encola el refresco de lo vencido.
 * @param {(number | string)[]} ids
 * @returns {WorkItem[]}
 */
export function workItemInfo(ids) {
  const store = cargar();
  const out = ids.map((id) => store[id] ?? { id, url: workItemUrl(id) });
  if (!ADO_ORG && !lector) return out; // integracion apagada: nada que refrescar
  for (const id of ids) if (vencido(store[id])) cola.add(id);
  if (cola.size) bombear();
  return out;
}
