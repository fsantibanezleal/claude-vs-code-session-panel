// Fechas locales (sin dependencias; las usan el servidor y el front): el día y el mes son los del calendario de la
// máquina, nunca un corte del ISO en UTC (en UTC-3 las últimas tres horas de un mes serían del mes siguiente).
const dos = (n) => String(n).padStart(2, "0");

/** Día local de `d` como AAAA-MM-DD. */
export const diaLocal = (d = new Date()) => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
/** Mes local de `d` como AAAA-MM. */
export const mesLocal = (d = new Date()) => diaLocal(d).slice(0, 7);

/** Día local de una hora ISO (AAAA-MM-DD); "" si no es una fecha. Una fecha sin hora ya es un día del calendario y no se corre. */
export function diaDe(iso) {
  const s = String(iso ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return s && !Number.isNaN(d.getTime()) ? diaLocal(d) : "";
}
/** Mes local de una hora ISO (AAAA-MM); "" si no es una fecha. */
export const mesDe = (iso) => diaDe(iso).slice(0, 7);

/** El mes `delta` meses después (o antes, si es negativo) de `mes` (AAAA-MM). */
export function mesVecino(mes, delta) {
  const [a, m] = String(mes).split("-").map(Number);
  return mesLocal(new Date(a, m - 1 + delta, 1));
}
