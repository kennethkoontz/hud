/** Shared rendering helpers. Everything here returns plain text with no ANSI codes: the
 * one-shot report has to read correctly in a terminal with no colour support, in a pipe,
 * and in a log. The dashboard colours these strings afterwards (see src/tui/paint.js). */

/** ASCII meter, e.g. `[####------]` for 40%. */
export function bar(percent, width = 20) {
  const pct = Math.max(0, Math.min(100, Number(percent) || 0));
  const filled = Math.round((pct / 100) * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}]`;
}

/** `5%` / `43%` right-aligned to 4 columns so the meters line up. */
export function percent(value) {
  return `${Math.floor(Number(value) || 0)}%`.padStart(4);
}

/**
 * Local reset time. Same day -> `14:05`; otherwise `Mon 14:05`.
 * `now` is injectable so tests are not clock-dependent.
 */
export function resetTime(iso, now = new Date()) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return time;
  const day = d.toLocaleDateString(undefined, { weekday: 'short' });
  const withinWeek = d.getTime() - now.getTime() < 6 * 24 * 3600 * 1000;
  if (withinWeek) return `${day} ${time}`;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`;
}

export function bytes(n) {
  if (n == null || Number.isNaN(n)) return '—';
  const units = ['B', 'K', 'M', 'G', 'T'];
  let v = Number(n);
  let i = 0;
  while (Math.abs(v) >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const digits = v >= 100 || i === 0 ? 0 : 1;
  return `${v.toFixed(digits)}${units[i]}`;
}

export function duration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/**
 * How old something is, at a granularity you can watch tick: `3s`, `2m`, `1h 5m`, `2d 3h`.
 * Negative input clamps to `0s` — a clock stepped backwards must not print a negative age.
 */
export function shortAge(ms) {
  const s = Math.max(0, Math.round(Number(ms) || 0) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Collapse `$HOME/x` back to `~/x` so output stays short and machine-agnostic. */
export function tildify(p, home) {
  if (!p || !home) return p;
  if (p === home) return '~';
  return p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

export function indent(lines, spaces = 2) {
  const pad = ' '.repeat(spaces);
  return lines.map((l) => (l.length ? pad + l : l));
}
