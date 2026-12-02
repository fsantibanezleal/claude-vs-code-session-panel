// Markdown seguro para el panel (conversacion del detalle y visor de archivos .md).
// Se escapa todo el texto; solo se generan las etiquetas de abajo. Soporta: titulos, parrafos, **negrita**,
// *cursiva*, ~~tachado~~, `codigo` (protegido: lo de adentro no se interpreta), bloques ``` y ::: (wiki ADO),
// tablas GFM (alineacion, \| y | dentro de `codigo`), listas anidadas por sangria y de tareas, citas >,
// separadores, enlaces e imagenes. Los enlaces relativos se resuelven con opts.resolve(url) -> href | null
// (null: se muestra el texto, sin enlace).

/**
 * @typedef {object} MarkdownOptions
 * @property {(url: string) => string | null | undefined} [resolve] href of a relative link or image, or null
 * @property {(url: string) => string | null | undefined} [mention] the file a link or a path points to, when it is a mentioned file
 * @property {number} [headingOffset] levels added to the headings (the chat uses 2: # becomes h3), capped at h6
 */

/** @type {Record<string, string>} */
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** @param {unknown} s */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
// vscode: only the two forms the panel itself uses; any other extension's URI stays out.
const ABSOLUTE = /^(https?:|vscode:\/\/anthropic\.claude-code\/|vscode:\/\/file\/|mailto:|#)/i;
// A link to a conversation of the panel (the ones Jarvis leaves): same tab; the panel intercepts the click and opens it.
const CHAT_LINK = /^\/\?chat=[0-9a-f-]{36}$/i;
const MAX_QUOTE_DEPTH = 6;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(```+|:::)\s*([\w-]*)/;
const ROW = /^\s*\|.*\|\s*$/;
const SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
// Archivos que se pueden abrir desde la conversacion: documentos, datos e imagenes (con carpeta opcional).
const RUTA = String.raw`(?:[A-Za-z]:[\\/])?(?:[\w.\-]+[\\/])*[\w.\-]+\.(?:md|html?|pdf|pptx|xlsx|xlsm|docx|svg|png|jpe?g|csv|ipynb|zip|txt)`;
const ARCHIVO_EN_TEXTO = new RegExp(String.raw`(^|[\s(>«"])(` + RUTA + String.raw`)(?![\w\-\\/]|\.\w)`, "gi");
const ARCHIVO_SOLO = new RegExp(`^${RUTA}$`, "i");

/**
 * Texto en linea a HTML: codigo y enlaces se apartan antes de escapar y aplicar enfasis.
 * @param {unknown} text
 * @param {MarkdownOptions} opts
 * @param {boolean} [links]
 * @returns {string}
 */
function inline(text, opts, links = true) {
  /** @type {string[]} */
  const slots = [];
  /** @param {string} html */
  const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let t = String(text ?? "");
  t = t.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, c) => {
    // `ruta/o/archivo.pptx` entre comillas invertidas tambien es un archivo mencionado.
    const m = links && opts.mention && ARCHIVO_SOLO.test(c.trim()) ? opts.mention(c.trim()) : null;
    return keep(
      m
        ? `<a href="#" class="docmention" data-docmention="${esc(m)}" title="Abrir · ${esc(c.trim())}"><code>${esc(c)}</code></a>`
        : `<code>${esc(c)}</code>`,
    );
  });
  if (links) {
    // Images: only local ones (resolved by opts.resolve, served by the panel) render inline. A remote image becomes a
    // plain link: an <img> would fetch it as soon as the message is shown, which lets text from a transcript (web
    // content included) send data to any host. The page also forbids remote images (img-src in its CSP).
    t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, u) => {
      if (/^https?:/i.test(u))
        return keep(`<a href="${esc(u)}" target="_blank" rel="noopener" title="${esc(u)}">${esc(alt || u)}</a>`);
      const href = ABSOLUTE.test(u) ? null : opts.resolve?.(u);
      return keep(
        href
          ? `<img alt="${esc(alt)}" src="${esc(href)}">`
          : `<span class="ref" title="${esc(u)}">${esc(alt || u)}</span>`,
      );
    });
    t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, u) => {
      const href = ABSOLUTE.test(u) ? u : opts.resolve?.(u);
      // The label still carries this call's placeholders (its code spans were set aside first): resolve them here, where
      // they are known, so the link holds real HTML.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL delimits the placeholder slots of this renderer.
      const inner = inline(label, opts, false).replace(/\u0000(\d+)\u0000/g, (m, i) => slots[Number(i)] ?? m);
      if (CHAT_LINK.test(u)) return keep(`<a href="${esc(u)}" class="chatlink">${inner}</a>`);
      const m = !href && opts.mention?.(u);
      if (m) return keep(`<a href="#" class="docmention" data-docmention="${esc(m)}">${inner}</a>`);
      return keep(
        href
          ? `<a href="${esc(href)}" target="_blank" rel="noopener">${inner}</a>`
          : `<span class="ref" title="${esc(u)}">${inner}</span>`,
      );
    });
    t = t.replace(
      /(^|[\s(])(https?:\/\/[^\s<>)\]]+)/g,
      (_, p, u) => p + keep(`<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>`),
    );
    // Nombres de archivo sueltos en el texto (sin sintaxis de enlace) que son documentos de la sesión.
    if (opts.mention) {
      t = t.replace(ARCHIVO_EN_TEXTO, (full, pre, fn) => {
        const m = opts.mention?.(fn);
        return m
          ? pre +
              keep(
                `<a href="#" class="docmention" data-docmention="${esc(m)}" title="Abrir · ${esc(fn)}">${esc(fn)}</a>`,
              )
          : full;
      });
    }
  }
  t = esc(t)
    .replace(/\*\*(?=\S)([\s\S]{0,300}?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>")
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  // Only this call's own slots resolve here; anything else stays as it is (it printed "undefined" before).
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL delimits the placeholder slots of this renderer.
  return t.replace(/\u0000(\d+)\u0000/g, (m, i) => slots[Number(i)] ?? m);
}

/** Celdas de una fila de tabla: respeta \| y los | dentro de `codigo`. @param {string} line @returns {string[]} */
function cells(line) {
  const s = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  /** @type {string[]} */
  const out = [];
  let cur = "",
    tick = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (c === "`") {
      let n = 1;
      while (s[i + n] === "`") n++;
      tick = tick === 0 ? n : tick === n ? 0 : tick;
      cur += "`".repeat(n);
      i += n - 1;
      continue;
    }
    if (c === "|" && tick === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** @param {string[]} head @param {string} sep @param {string[][]} rows @param {MarkdownOptions} opts */
function table(head, sep, rows, opts) {
  const align = cells(sep).map((c) =>
    c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "",
  );
  /** @param {string} tag @param {string} c @param {number} j */
  const cell = (tag, c, j) => `<${tag}${align[j] ? ` style="text-align:${align[j]}"` : ""}>${inline(c, opts)}</${tag}>`;
  const width = head.length;
  /** @param {string[]} r @returns {string[]} */
  const fit = (r) => (r.length >= width ? r.slice(0, width) : r.concat(Array(width - r.length).fill("")));
  return (
    `<div class="tbl"><table><thead><tr>${head.map((c, j) => cell("th", c, j)).join("")}</tr></thead>` +
    `<tbody>${rows
      .map(
        (r) =>
          `<tr>${fit(r)
            .map((c, j) => cell("td", c, j))
            .join("")}</tr>`,
      )
      .join("")}</tbody></table></div>`
  );
}

/** @typedef {{ indent: number, ordered: boolean, start: number, text: string }} ListItem */

/**
 * Lista (con anidamiento por sangria) a partir de sus items { indent, ordered, start, text }.
 * @param {ListItem[]} items
 * @param {MarkdownOptions} opts
 */
function list(items, opts) {
  let html = "";
  /** @type {{ indent: number, tag: string }[]} */
  const stack = [];
  const top = () => /** @type {{ indent: number, tag: string }} */ (stack[stack.length - 1]);
  const open = (/** @type {ListItem} */ it) => {
    const tag = it.ordered ? "ol" : "ul";
    html += it.ordered && it.start !== 1 ? `<ol start="${it.start}">` : `<${tag}>`;
    stack.push({ indent: it.indent, tag });
  };
  for (const it of items) {
    const tag = it.ordered ? "ol" : "ul";
    while (stack.length && it.indent < top().indent) html += `</li></${stack.pop()?.tag}>`;
    if (stack.length && it.indent === top().indent) {
      if (top().tag !== tag) {
        html += `</li></${stack.pop()?.tag}>`;
        open(it);
      } else html += "</li>";
    } else open(it);
    const task = it.text.match(/^\[([ xX])\]\s+(.*)$/);
    html += task
      ? `<li class="task"><input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}> ${inline(task[2], opts)}`
      : `<li>${inline(it.text, opts)}`;
  }
  while (stack.length) html += `</li></${stack.pop()?.tag}>`;
  return html;
}

/**
 * Markdown a HTML. opts.resolve(url): href para enlaces relativos (o null); opts.headingOffset: suma niveles a los
 * titulos (el chat usa 2: # -> h3), con tope en h6.
 * @param {unknown} src
 * @param {MarkdownOptions} [opts]
 * @returns {string}
 */
export function renderMarkdown(src, opts = {}) {
  return render(src, opts, 0);
}

/** @param {unknown} src @param {MarkdownOptions} opts @param {number} depth blockquote levels already open */
function render(src, opts, depth) {
  const quoting = depth < MAX_QUOTE_DEPTH; // deeper > stay literal text
  const lines = String(src ?? "")
    .replace(/\r/g, "")
    .split("\n");
  const off = opts.headingOffset ?? 0;
  /** @type {string[]} */
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const fence = l.match(FENCE);
    if (fence) {
      const close = fence[1].startsWith("`") ? "```" : ":::";
      const lang = fence[2];
      /** @type {string[]} */
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(close)) body.push(lines[i++]);
      i++;
      out.push(
        `<pre class="code" data-lang="${esc(lang)}">${lang ? `<span class="lang">${esc(lang)}</span>` : ""}<code>${esc(body.join("\n"))}</code></pre>`,
      );
      continue;
    }
    if (ROW.test(l) && SEP.test(lines[i + 1] ?? "")) {
      const head = cells(l),
        sep = lines[i + 1];
      i += 2;
      /** @type {string[][]} */
      const rows = [];
      while (i < lines.length && ROW.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(table(head, sep, rows, opts));
      continue;
    }
    const h = l.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const n = Math.min(6, h[1].length + off);
      out.push(`<h${n}>${inline(h[2], opts)}</h${n}>`);
      i++;
      continue;
    }
    if (HR.test(l)) {
      out.push("<hr>");
      i++;
      continue;
    }
    if (quoting && /^\s*>/.test(l)) {
      /** @type {string[]} */
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${render(q.join("\n"), opts, depth + 1)}</blockquote>`);
      continue;
    }
    if (LIST.test(l)) {
      /** @type {ListItem[]} */
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST);
        if (m) {
          items.push({
            indent: m[1].replace(/\t/g, "    ").length,
            ordered: /\d/.test(m[2]),
            start: parseInt(m[2], 10) || 1,
            text: m[3],
          });
          i++;
        } else if (items.length && /^\s{2,}\S/.test(lines[i]) && !FENCE.test(lines[i])) {
          items[items.length - 1].text += ` ${lines[i++].trim()}`; // continuacion del item
        } else if (!lines[i].trim() && LIST.test(lines[i + 1] ?? "")) {
          i++; // linea en blanco entre items
        } else break;
      }
      out.push(list(items, opts));
      continue;
    }
    if (!l.trim()) {
      i++;
      continue;
    }
    /** @type {string[]} */
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !FENCE.test(lines[i]) &&
      !HR.test(lines[i]) &&
      !LIST.test(lines[i]) &&
      !(quoting ? /^\s*(#{1,6}\s|>)/ : /^\s*#{1,6}\s/).test(lines[i]) &&
      !(ROW.test(lines[i]) && SEP.test(lines[i + 1] ?? ""))
    )
      para.push(lines[i++]);
    if (para.length) out.push(`<p>${para.map((p) => inline(p, opts)).join("<br>")}</p>`);
    else i++;
  }
  return out.join("\n");
}
