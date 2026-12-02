/**
 * Minimal QR encoder (no dependencies): byte mode, error correction level M, versions 1 to 9 (up to 180 bytes). It is
 * enough for the phone pairing URL (lan.mjs). It follows ISO/IEC 18004 like the reference implementation of Project
 * Nayuki (MIT): Reed-Solomon over GF(256), fixed patterns, eight masks with the penalty rules.
 *
 *   qrMatrix("http://...")  -> { size, version, mask, modules: boolean[y][x] }   (true = dark)
 *   qrSvg("http://...")     -> "<svg ...>"                                       (with a quiet zone of 4 modules)
 */

// Per version (index 1..9), level M.
const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22];
const BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5];
const FORMAT_M = 0; // level bits of the format information: L=1, M=0, Q=3, H=2

/** @typedef {boolean[][]} Matrix */

/**
 * @param {number} x
 * @param {number} i
 */
const bit = (x, i) => ((x >>> i) & 1) !== 0;

/** @param {number} ver */
function dataModules(ver) {
  let r = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2;
    r -= (25 * n - 10) * n - 55;
    if (ver >= 7) r -= 36;
  }
  return r;
}
/** @param {number} ver */
const dataWords = (ver) => Math.floor(dataModules(ver) / 8) - ECC_PER_BLOCK[ver] * BLOCKS[ver];

// ---------- Reed-Solomon ----------
/**
 * @param {number} x
 * @param {number} y
 */
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}
/** @param {number} degree */
function rsDivisor(degree) {
  const r = new Array(degree).fill(0);
  r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < r.length; j++) {
      r[j] = gfMul(r[j], root);
      if (j + 1 < r.length) r[j] ^= r[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return r;
}
/**
 * @param {number[]} data
 * @param {number[]} divisor
 */
function rsRemainder(data, divisor) {
  const r = divisor.map(() => 0);
  for (const b of data) {
    const f = b ^ (r.shift() ?? 0);
    r.push(0);
    divisor.forEach((c, i) => {
      r[i] ^= gfMul(c, f);
    });
  }
  return r;
}

/**
 * @param {number[]} data
 * @param {number} ver
 */
function interleavedEcc(data, ver) {
  const nb = BLOCKS[ver];
  const ecc = ECC_PER_BLOCK[ver];
  const raw = Math.floor(dataModules(ver) / 8);
  const shortBlocks = nb - (raw % nb);
  const shortLen = Math.floor(raw / nb);
  const div = rsDivisor(ecc);
  /** @type {number[][]} */
  const blocks = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const dat = data.slice(k, k + shortLen - ecc + (i < shortBlocks ? 0 : 1));
    k += dat.length;
    const e = rsRemainder(dat, div);
    if (i < shortBlocks) dat.push(0);
    blocks.push(dat.concat(e));
  }
  /** @type {number[]} */
  const out = [];
  for (let i = 0; i < blocks[0].length; i++)
    blocks.forEach((b, j) => {
      if (i !== shortLen - ecc || j >= shortBlocks) out.push(b[i]);
    });
  return out;
}

// ---------- matrix ----------
/** @param {number} ver */
function alignmentPositions(ver) {
  if (ver === 1) return [];
  const n = Math.floor(ver / 7) + 2;
  const size = ver * 4 + 17;
  const step = Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
  const r = [6];
  for (let p = size - 7; r.length < n; p -= step) r.splice(1, 0, p);
  return r;
}

/**
 * @param {number} ver
 * @param {number[]} cw codewords, data then error correction, interleaved
 * @param {number} mask 0 to 7
 * @returns {Matrix}
 */
function build(ver, cw, mask) {
  const size = ver * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (/** @type {number} */ x, /** @type {number} */ y, /** @type {boolean} */ v) => {
    m[y][x] = v;
    fixed[y][x] = true;
  };

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  } // timing
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ]) {
    // finders + separators
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
      }
  }
  const al = alignmentPositions(ver);
  const n = al.length;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  const format = (/** @type {number} */ mk) => {
    const d = (FORMAT_M << 3) | mk;
    let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const b = ((d << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i++) set(8, i, bit(b, i));
    set(8, 7, bit(b, 6));
    set(8, 8, bit(b, 7));
    set(7, 8, bit(b, 8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(b, i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(b, i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(b, i));
    set(8, size - 8, true);
  };
  format(0); // reserves the format zones before the data goes in
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const b = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const c = Math.floor(i / 3);
      set(a, c, bit(b, i));
      set(c, a, bit(b, i));
    }
  }
  // Data in a zigzag of two columns, right to left.
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++)
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const up = ((right + 1) & 2) === 0;
        const y = up ? size - 1 - v : v;
        if (!fixed[y][x] && i < cw.length * 8) {
          m[y][x] = bit(cw[i >>> 3], 7 - (i & 7));
          i++;
        }
      }
  }
  /** @type {((x: number, y: number) => boolean)[]} */
  const masks = [
    (x, y) => (x + y) % 2 === 0,
    (_x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  const inv = masks[mask];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && inv(x, y)) m[y][x] = !m[y][x];
  format(mask);
  return m;
}

/**
 * The standard's penalty (rules 1 to 4), to pick the most readable mask.
 * @param {Matrix} m
 */
function penalty(m) {
  const size = m.length;
  let p = 0;
  const line = (/** @type {(a: number, b: number) => boolean} */ get) => {
    for (let a = 0; a < size; a++) {
      let run = 1;
      for (let b = 1; b <= size; b++) {
        if (b < size && get(a, b) === get(a, b - 1)) run++;
        else {
          if (run >= 5) p += run - 2;
          run = 1;
        }
      }
      // rule 3: 1:1:3:1:1 with four light modules on one side
      for (let b = 0; b + 10 < size; b++) {
        const s = Array.from({ length: 11 }, (_, k) => get(a, b + k));
        const pattern = [true, false, true, true, true, false, true];
        const c1 = pattern.every((v, k) => s[k] === v) && s.slice(7).every((v) => !v);
        const c2 = s.slice(0, 4).every((v) => !v) && pattern.every((v, k) => s[k + 4] === v);
        if (c1 || c2) p += 40;
      }
    }
  };
  line((y, x) => m[y][x]);
  line((x, y) => m[y][x]);
  for (let y = 0; y + 1 < size; y++)
    for (let x = 0; x + 1 < size; x++) {
      const c = m[y][x];
      if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) p += 3;
    }
  const dark = m.reduce((n, f) => n + f.filter(Boolean).length, 0);
  const total = size * size;
  p += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return p;
}

/**
 * The QR matrix of a text (UTF-8, byte mode, level M). Throws when the text needs more than version 9.
 * @param {string} text
 * @param {{ mask?: number | null }} [opts] a fixed mask (0 to 7); by default the one with the lowest penalty
 * @returns {{ size: number, version: number, mask: number, modules: Matrix }}
 */
export function qrMatrix(text, { mask = null } = {}) {
  const data = [...Buffer.from(String(text), "utf8")];
  let ver = 1;
  while (ver <= 9 && 4 + 8 + data.length * 8 > dataWords(ver) * 8) ver++;
  if (ver > 9) throw new Error(`texto demasiado largo para el QR (${data.length} bytes; máximo 180)`);
  const cap = dataWords(ver) * 8;
  /** @type {number[]} */
  const bits = [];
  const push = (/** @type {number} */ v, /** @type {number} */ n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1);
  };
  push(0b0100, 4);
  push(data.length, 8);
  for (const b of data) push(b, 8);
  push(0, Math.min(4, cap - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) push(pad, 8);
  /** @type {number[]} */
  const cw = [];
  for (let i = 0; i < bits.length; i += 8) cw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  const all = interleavedEcc(cw, ver);
  /** @type {{ m: Matrix, pen: number, mk: number } | null} */
  let best = null;
  for (let mk = 0; mk < 8; mk++) {
    if (mask !== null && mk !== mask) continue;
    const m = build(ver, all, mk);
    const pen = mask === null ? penalty(m) : 0;
    if (!best || pen < best.pen) best = { m, pen, mk };
  }
  if (!best) throw new Error("máscara de QR inválida");
  return { size: best.m.length, version: ver, mask: best.mk, modules: best.m };
}

/**
 * The QR of a text as an SVG string (dark modules as one path, white background, quiet zone).
 * @param {string} text
 * @param {{ module?: number, border?: number }} [opts] module: pixels per module; border: quiet zone in modules
 */
export function qrSvg(text, { module = 6, border = 4 } = {}) {
  const { size, modules } = qrMatrix(text);
  const t = size + border * 2;
  let d = "";
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (modules[y][x]) d += `M${x + border} ${y + border}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${t} ${t}" width="${t * module}" height="${t * module}" shape-rendering="crispEdges" role="img" aria-label="Código QR"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
