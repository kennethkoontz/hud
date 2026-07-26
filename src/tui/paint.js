/**
 * Lines are built as segment arrays, not as strings with escape codes baked in, so that
 * truncation stays correct with colour on: measuring or clipping a string that already
 * contains `\x1b[33m` counts the escape as visible width and can cut it in half.
 * A line is `Segment[]`; a segment is `{ text, style }` with `style` a key of `CODES`.
 */

const CODES = {
  title: '1', // bold
  dim: '2',
  warn: '33', // yellow
  danger: '31', // red
  accent: '36', // cyan
};

export function seg(text, style = null) {
  return { text: String(text), style };
}

/** Visible width. Counts code points: `—` and `…` are one column but two UTF-16 units. */
export function lineWidth(line) {
  let n = 0;
  for (const s of line) n += [...s.text].length;
  return n;
}

/**
 * Clip to `width` columns, ending in `…` when anything was dropped. Slicing by code
 * point matters: `String.prototype.slice` can cut a surrogate pair in half and emit a
 * lone surrogate, which renders as a replacement character and shifts the whole row.
 */
export function truncateLine(line, width) {
  if (width <= 0) return [];
  if (lineWidth(line) <= width) return line;
  const out = [];
  let left = width - 1; // one column reserved for the ellipsis
  for (const s of line) {
    const chars = [...s.text];
    if (chars.length <= left) {
      out.push(s);
      left -= chars.length;
      continue;
    }
    if (left > 0) out.push({ ...s, text: chars.slice(0, left).join('') });
    break;
  }
  out.push(seg('…', 'dim'));
  return out;
}

export function paintLine(line, { color = false, width = null } = {}) {
  const clipped = width === null ? line : truncateLine(line, width);
  if (!color) return clipped.map((s) => s.text).join('');
  return clipped.map((s) => (s.style && CODES[s.style] ? `\x1b[${CODES[s.style]}m${s.text}\x1b[0m` : s.text)).join('');
}

/** NO_COLOR (any non-empty value) and `TERM=dumb` both mean plain text. */
export function colorEnabled(env = process.env, isTty = true) {
  if (!isTty) return false;
  if (env.NO_COLOR) return false;
  return env.TERM !== 'dumb';
}

/**
 * `left` flush left, `right` flush right, one column of gap minimum. `left` is clipped
 * first so a narrow terminal loses the title rather than the freshness of the data.
 */
export function headerLine(left, right, width) {
  const rightWidth = lineWidth(right);
  const clipped = truncateLine(left, Math.max(0, width - rightWidth - 1));
  const gap = Math.max(1, width - lineWidth(clipped) - rightWidth);
  return [...clipped, seg(' '.repeat(gap)), ...right];
}

/**
 * Pack short items onto as few lines as fit in `width`, deliberately, rather than letting
 * the terminal wrap a long line at an arbitrary column.
 */
export function flow(items, width, { indent = '', sep = '   ' } = {}) {
  const lines = [];
  let cur = [];
  for (const item of items) {
    if (!item.length) continue;
    const next = cur.length ? lineWidth(cur) + sep.length + lineWidth(item) : indent.length + lineWidth(item);
    if (cur.length && next > width) {
      lines.push(cur);
      cur = [];
    }
    if (!cur.length) cur.push(seg(indent));
    else cur.push(seg(sep));
    cur.push(...item);
  }
  if (cur.length) lines.push(cur);
  return lines;
}
