// A Map that stays within a size: the oldest entry is evicted, and a hit counts as a use.

/**
 * @template K, V
 * @param {number} max entries kept
 * @returns {{ get: (k: K) => V | undefined, set: (k: K, v: V) => void }}
 */
export function lru(max) {
  /** @type {Map<K, V>} */
  const m = new Map();
  return {
    get(k) {
      if (!m.has(k)) return undefined;
      const v = /** @type {V} */ (m.get(k));
      m.delete(k);
      m.set(k, v);
      return v;
    },
    set(k, v) {
      m.delete(k);
      m.set(k, v);
      if (m.size > max) m.delete(/** @type {K} */ (m.keys().next().value));
    },
  };
}
