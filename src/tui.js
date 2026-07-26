/** Full-screen TUI for watch mode. Zero deps — box drawing + optional ANSI colour.
 * Plain-text formatters in sections/* stay the source of truth for --once / pipes. */

import { rateLimitMessage } from './claude/usage.js';
import { bytes, duration, percent as pctLabel, resetTime, tildify } from './render.js';

const ESC = '\x1b';
const RESET = `${ESC}[0m`;

/** Strip SGR sequences so we can pad/truncate by visible columns. */
export function visibleWidth(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, '').length;
}

export function truncate(s, width) {
  if (width <= 0) return '';
  const str = String(s);
  if (visibleWidth(str) <= width) return str;
  // Walk code points, skipping ANSI, until width-1; then ellipsis.
  let out = '';
  let w = 0;
  let i = 0;
  const limit = width - 1;
  while (i < str.length && w < limit) {
    if (str[i] === '\x1b') {
      const m = str.slice(i).match(/^\x1b\[[0-9;]*m/);
      if (m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    out += str[i];
    w += 1;
    i += 1;
  }
  return `${out}…`;
}

export function pad(s, width, align = 'left') {
  const str = String(s);
  const vis = visibleWidth(str);
  if (vis > width) return truncate(str, width);
  const gap = ' '.repeat(width - vis);
  if (align === 'right') return gap + str;
  if (align === 'center') {
    const left = Math.floor((width - vis) / 2);
    return `${' '.repeat(left)}${str}${' '.repeat(width - vis - left)}`;
  }
  return str + gap;
}

export function createTheme({ color = true } = {}) {
  const paint = (code) => (color ? (s) => `${ESC}[${code}m${s}${RESET}` : (s) => String(s));
  return {
    color,
    reset: color ? RESET : '',
    bold: paint('1'),
    dim: paint('2'),
    // Keep hues readable on both dark and light-ish terminals via standard 16-colour set.
    cyan: paint('36'),
    green: paint('32'),
    yellow: paint('33'),
    red: paint('31'),
    magenta: paint('35'),
    blue: paint('34'),
    white: paint('37'),
    /** Colour a pressure metric: higher is worse (quota used, disk used). */
    heat(pct) {
      const n = Number(pct) || 0;
      if (n >= 80) return this.red;
      if (n >= 50) return this.yellow;
      return this.green;
    },
    /** Colour a free-space metric: higher is better. */
    cool(pct) {
      const n = Number(pct) || 0;
      if (n >= 50) return this.green;
      if (n >= 20) return this.yellow;
      return this.red;
    },
  };
}

/** Whether colour should be on. Honour NO_COLOR / FORCE_COLOR the usual way. */
export function wantColor({ env = process.env, isTTY = false, flag } = {}) {
  if (flag === false) return false;
  if (flag === true) return true;
  if (env.NO_COLOR != null && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR != null && env.FORCE_COLOR !== '' && env.FORCE_COLOR !== '0') return true;
  return Boolean(isTTY);
}

export function blockBar(pct, width, paint, { emptyPaint } = {}) {
  const w = Math.max(1, width | 0);
  const n = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((n / 100) * w);
  const head = (paint || ((s) => s))('█'.repeat(filled));
  const tailPaint = emptyPaint || ((s) => s);
  const tail = tailPaint('░'.repeat(w - filled));
  return head + tail;
}

export function enterScreen(stream) {
  // Alt buffer + hide cursor. Restored in leaveScreen so the prior scrollback returns.
  stream?.write?.(`${ESC}[?1049h${ESC}[?25l${ESC}[2J${ESC}[H`);
}

export function leaveScreen(stream) {
  stream?.write?.(`${ESC}[?25h${ESC}[?1049l`);
}

export function clearFrame(stream) {
  stream?.write?.(`${ESC}[H${ESC}[2J`);
}

function formatClock(d) {
  return d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/** Compact age for panel titles: `3h`, `12m`, `2d` — skips the zero unit duration() keeps. */
function compactAge(ms) {
  const s = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function box(title, bodyLines, { width, theme }) {
  const inner = Math.max(10, width - 2);
  const t = theme;
  const titleText = title ? ` ${title} ` : '';
  const rule = Math.max(0, inner - visibleWidth(titleText));
  // cyan() resets SGR, so re-dim the right rule and corners explicitly.
  const topLine = title
    ? `${t.dim('╭')}${t.cyan(titleText)}${t.dim(`${'─'.repeat(rule)}╮`)}`
    : t.dim(`╭${'─'.repeat(inner)}╮`);
  const lines = [topLine];
  for (const raw of bodyLines) {
    const content = pad(raw ?? '', inner);
    lines.push(`${t.dim('│')}${content}${t.dim('│')}`);
  }
  lines.push(t.dim(`╰${'─'.repeat(inner)}╯`));
  return lines;
}

function emptyBox(message, { width, theme }) {
  return box('', [` ${theme.dim(message)}`], { width, theme });
}

function cacheNote(section, theme) {
  if (!section?.cached || typeof section.cachedAt !== 'number') return '';
  const age = theme.dim(`  · cached ${compactAge(Date.now() - section.cachedAt)}`);
  if (section.staleError) {
    return `${age}${theme.yellow('  · live refresh failed')}`;
  }
  return age;
}

function claudeBody(section, { theme, innerWidth, now }) {
  if (section.loading && !section.profiles?.length) return [` ${theme.dim('loading…')}`];
  if (section.error) return [` ${theme.red(`— ${section.error}`)}`];
  const lines = [];
  if (section.rateLimitedUntil) {
    const msg = rateLimitMessage(section.rateLimitedUntil, now.getTime?.() ?? Date.now());
    lines.push(` ${theme.yellow(`— ${msg}`)}`);
    const allLimited = section.profiles?.every(
      (p) => p.rateLimitedUntil || /rate limited/i.test(p.error || ''),
    );
    if (allLimited) {
      for (const p of section.profiles) {
        const who = p.email || p.displayDir;
        const plan = p.plan ? theme.dim(` — ${p.plan}`) : '';
        lines.push(` ${theme.bold(who)}${plan}`);
        lines.push(` ${theme.dim(p.displayDir)}`);
      }
      return lines;
    }
  }
  for (const p of section.profiles) {
    const who = p.email || p.displayDir;
    const plan = p.plan ? theme.dim(` — ${p.plan}`) : '';
    const dir = theme.dim(p.displayDir);
    const dup =
      p.duplicatesHidden > 0
        ? theme.dim(`  +${p.duplicatesHidden} dup${p.duplicatesHidden > 1 ? 's' : ''}`)
        : '';
    lines.push(` ${theme.bold(who)}${plan}${dup}`);
    lines.push(` ${dir}`);
    if (p.error) {
      lines.push(` ${theme.red(`— ${p.error}`)}`);
      lines.push('');
      continue;
    }
    const labelW = Math.min(
      28,
      Math.max(...p.windows.map((w) => w.label.length), 'Extra usage'.length),
    );
    // label + spaces + bar + pct + reset ≈ innerWidth - 2
    const barW = Math.max(8, Math.min(28, innerWidth - labelW - 22));
    for (const w of p.windows) {
      const paint = theme.heat(w.percent);
      const bar = blockBar(w.percent, barW, paint, { emptyPaint: theme.dim });
      const reset = resetTime(w.resetsAt, now);
      const tail = reset ? theme.dim(`  ${reset}`) : '';
      lines.push(
        ` ${theme.dim(pad(w.label, labelW))} ${bar} ${paint(pctLabel(w.percent))}${tail}`,
      );
    }
    if (p.extraUsage?.enabled && p.extraUsage.utilization !== null) {
      const eu = p.extraUsage;
      const paint = theme.heat(eu.utilization);
      const bar = blockBar(eu.utilization, barW, paint, { emptyPaint: theme.dim });
      const money =
        eu.usedCredits !== null
          ? theme.dim(`  ${formatCredits(eu.usedCredits, eu.currency)}${
              eu.monthlyLimit !== null ? ` / ${formatCredits(eu.monthlyLimit, eu.currency)}` : ''
            }`)
          : '';
      lines.push(
        ` ${theme.dim(pad('Extra usage', labelW))} ${bar} ${paint(pctLabel(eu.utilization))}${money}`,
      );
    }
    lines.push('');
  }
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length ? lines : [` ${theme.dim('— no accounts')}`];
}

function codexBody(section, { theme, innerWidth, now }) {
  if (section.loading && !section.windows?.length && !section.error) {
    return [` ${theme.dim('loading…')}`];
  }
  if (section.error && !section.windows?.length) return [` ${theme.red(`— ${section.error}`)}`];
  const lines = [];
  const who = section.email || section.displayDir || 'Codex';
  const plan = section.plan ? theme.dim(` — ${section.plan}`) : '';
  lines.push(` ${theme.bold(who)}${plan}`);
  if (section.displayDir) lines.push(` ${theme.dim(section.displayDir)}`);
  if (section.error) lines.push(` ${theme.red(`— ${section.error}`)}`);
  if (section.windows?.length) {
    const labelW = Math.min(28, Math.max(...section.windows.map((w) => w.label.length), 1));
    const barW = Math.max(8, Math.min(28, innerWidth - labelW - 22));
    for (const w of section.windows) {
      const paint = theme.heat(w.percent);
      const meter = blockBar(w.percent, barW, paint, { emptyPaint: theme.dim });
      const reset = resetTime(w.resetsAt, now);
      const tail = reset ? theme.dim(`  ${reset}`) : '';
      lines.push(
        ` ${theme.dim(pad(w.label, labelW))} ${meter} ${paint(pctLabel(w.percent))}${tail}`,
      );
    }
  }
  if (section.credits) {
    const bal = section.credits.unlimited
      ? 'unlimited'
      : section.credits.balance != null
        ? section.credits.balance
        : '—';
    lines.push(` ${theme.dim('Credits')}  ${theme.bold(String(bal))}`);
  }
  if (section.limitReached) lines.push(` ${theme.yellow('— usage limit reached')}`);
  return lines;
}

function grokBody(section, { theme, innerWidth, now }) {
  if (section.loading && !section.accounts?.length) return [` ${theme.dim('loading…')}`];
  if (section.error) return [` ${theme.red(`— ${section.error}`)}`];
  const lines = [];
  for (const a of section.accounts ?? []) {
    const who = a.email || a.displayDir || 'Grok';
    const mode = a.authMode ? theme.dim(`  (${a.authMode})`) : '';
    lines.push(` ${theme.bold(who)}${mode}`);
    if (a.error) {
      lines.push(` ${theme.red(`— ${a.error}`)}`);
      lines.push('');
      continue;
    }
    const labelW = Math.min(28, Math.max(...a.windows.map((w) => w.label.length), 1));
    const barW = Math.max(8, Math.min(28, innerWidth - labelW - 22));
    for (const w of a.windows) {
      const paint = theme.heat(w.percent);
      const meter = blockBar(w.percent, barW, paint, { emptyPaint: theme.dim });
      const reset = resetTime(w.resetsAt, now);
      const tail = reset ? theme.dim(`  ${reset}`) : '';
      lines.push(
        ` ${theme.dim(pad(w.label, labelW))} ${meter} ${paint(pctLabel(w.percent))}${tail}`,
      );
    }
    if (a.onDemand && (a.onDemand.used !== null || a.onDemand.cap !== null)) {
      const used = a.onDemand.used ?? 0;
      const cap = a.onDemand.cap;
      const capPart = cap !== null && cap > 0 ? ` / ${cap}` : '';
      lines.push(` ${theme.dim('On-demand')}  ${theme.bold(String(used))}${theme.dim(capPart)}`);
    }
    lines.push('');
  }
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length ? lines : [` ${theme.dim('— no accounts')}`];
}

function formatCredits(minorUnits, currency) {
  if (minorUnits === null) return '—';
  const symbol = currency === 'USD' ? '$' : `${currency ?? ''} `;
  return `${symbol}${(minorUnits / 100).toFixed(2)}`;
}

function githubBody(section, { theme, innerWidth }) {
  if (section.loading && section.commits == null && !section.error) {
    return [` ${theme.dim('loading…')}`];
  }
  if (section.error) return [` ${theme.red(`— ${section.error}`)}`];

  const metrics = [
    ['Commits', section.commits, theme.cyan],
    ['PRs open', section.prsOpened, theme.green],
    ['PRs merged', section.prsMerged, theme.magenta],
    ['Reviews', section.reviews, theme.yellow],
    ['Issues', section.issues, theme.blue],
  ];

  // Big-number row when there is room (incl. half of a side-by-side layout).
  const lines = [];
  if (innerWidth >= 40) {
    const cellW = Math.floor((innerWidth - 1) / Math.min(3, metrics.length));
    const row = (slice) => {
      const cells = slice.map(([label, value, paint]) => {
        const n = value === null ? '—' : String(value);
        const num = paint(theme.bold(pad(n, cellW - 1, 'center')));
        const lab = theme.dim(pad(label, cellW - 1, 'center'));
        return { num, lab };
      });
      lines.push(` ${cells.map((c) => c.num).join('')}`);
      lines.push(` ${cells.map((c) => c.lab).join('')}`);
    };
    row(metrics.slice(0, 3));
    lines.push('');
    row(metrics.slice(3));
  } else {
    const lw = Math.max(...metrics.map(([l]) => l.length));
    for (const [label, value, paint] of metrics) {
      const n = value === null ? '—' : String(value);
      lines.push(` ${theme.dim(pad(label, lw))}  ${paint(theme.bold(n))}`);
    }
  }

  if (section.contributionsCollection?.restricted > 0) {
    lines.push('');
    lines.push(
      ` ${theme.dim(`note: ${section.contributionsCollection.restricted} private contribs hidden on profile`)}`,
    );
  }
  return lines;
}

function machineBody(section, { theme, innerWidth }) {
  const { live } = section;
  const lines = [];
  if (live.platform !== 'darwin') {
    lines.push(` ${theme.yellow(`— limited on ${live.platform}`)}`);
  }

  const barW = Math.max(8, Math.min(22, innerWidth - 28));
  lines.push(
    ` ${theme.dim(pad('Load', 8))} ${theme.bold(live.loadAverage.map((n) => n.toFixed(2)).join('  '))}${theme.dim(`  (${live.cpus} cores)`)}`,
  );

  const mem = live.memory;
  if (mem.freePercent !== null) {
    const usedPct = 100 - mem.freePercent;
    const paint = theme.heat(usedPct);
    lines.push(
      ` ${theme.dim(pad('Memory', 8))} ${blockBar(usedPct, barW, paint, { emptyPaint: theme.dim })} ${paint(`${mem.freePercent}% free`)}`,
    );
    lines.push(
      ` ${''.padEnd(8)} ${theme.dim(`${bytes(mem.usedBytes)} / ${bytes(mem.totalBytes)}`)}`,
    );
  } else {
    lines.push(
      ` ${theme.dim(pad('Memory', 8))} ${theme.bold(`${bytes(mem.usedBytes)} / ${bytes(mem.totalBytes)}`)}`,
    );
  }

  if (live.disk) {
    const used = live.disk.percentUsed ?? 0;
    const paint = theme.heat(used);
    const where = live.disk.mountedOn ? theme.dim(`  ${live.disk.mountedOn}`) : '';
    lines.push(
      ` ${theme.dim(pad('Disk', 8))} ${blockBar(used, barW, paint, { emptyPaint: theme.dim })} ${paint(`${used}% used`)}`,
    );
    lines.push(` ${''.padEnd(8)} ${theme.dim(`${bytes(live.disk.freeBytes)} free`)}${where}`);
  }

  if (live.battery) {
    const b = live.battery;
    const paint = theme.cool(b.percent);
    const plug =
      b.state === 'charging' ? theme.yellow(' charging') : b.onAcPower ? theme.dim(' ac') : '';
    const t = b.timeRemaining ? theme.dim(`  ${b.timeRemaining} left`) : '';
    lines.push(
      ` ${theme.dim(pad('Battery', 8))} ${blockBar(b.percent, barW, paint, { emptyPaint: theme.dim })} ${paint(`${b.percent}%`)}${plug}${t}`,
    );
  }

  const thermal =
    live.thermal && live.thermal !== 'nominal'
      ? theme.yellow(`  ${live.thermal}`)
      : live.thermal
        ? theme.dim(`  ${live.thermal}`)
        : '';
  lines.push(` ${theme.dim(pad('Uptime', 8))} ${theme.bold(duration(live.uptimeSeconds))}${thermal}`);
  return lines;
}

function processesBody(section, { theme, innerWidth }) {
  const { processes } = section;
  if (processes.error) return [` ${theme.red(`— ${processes.error}`)}`];
  const lines = [];
  if (!processes.families?.length) {
    lines.push(` ${theme.dim('no watched dev processes running')}`);
  } else {
    const parts = processes.families.map(
      (f) => `${theme.bold(f.label)} ${theme.dim(`${f.count}×`)} ${bytes(f.rssBytes)}`,
    );
    // Prefer one wrapped line of chips.
    let row = ' ';
    for (const part of parts) {
      const next = row === ' ' ? ` ${part}` : `${row}   ${part}`;
      if (visibleWidth(next) > innerWidth - 1) {
        lines.push(row);
        row = ` ${part}`;
      } else {
        row = next;
      }
    }
    if (row.trim()) lines.push(row);
  }

  if (processes.topByCpu?.length) {
    lines.push(
      ` ${theme.dim('CPU')}  ${processes.topByCpu.map((p) => `${p.name} ${theme.bold(`${p.cpu.toFixed(0)}%`)}`).join(theme.dim('  '))}`,
    );
  }
  if (processes.topByMemory?.length) {
    lines.push(
      ` ${theme.dim('MEM')}  ${processes.topByMemory.map((p) => `${p.name} ${theme.bold(bytes(p.rssBytes))}`).join(theme.dim('  '))}`,
    );
  }
  return lines;
}

function diskBody(section, { theme, home, innerWidth }) {
  const { disk } = section;
  if (!disk.targets?.length) return [` ${theme.dim('— nothing measurable')}`];
  const measured = disk.targets.filter((t) => t.bytes !== null);
  const max = Math.max(1, ...measured.map((t) => t.bytes));
  const labelW = Math.min(36, Math.max(...disk.targets.map((t) => t.label.length)));
  const barW = Math.max(6, Math.min(20, innerWidth - labelW - 14));
  const lines = [];
  for (const t of disk.targets) {
    if (t.bytes === null) {
      lines.push(
        ` ${theme.dim(pad(t.label, labelW))}  ${theme.dim(t.note ?? 'not measured')}`,
      );
      continue;
    }
    const share = (t.bytes / max) * 100;
    const paint = theme.heat(share);
    const bar = blockBar(share, barW, paint, { emptyPaint: theme.dim });
    const note = t.note ? theme.dim(`  (${t.note})`) : '';
    lines.push(
      ` ${theme.dim(pad(t.label, labelW))} ${bar} ${pad(bytes(t.bytes), 6, 'right')}${note}`,
    );
  }
  lines.push(` ${theme.dim(`under ${tildify(home, home)} · --refresh to rescan`)}`);
  return lines;
}

function sideBySide(leftLines, rightLines, { width, theme, leftTitle, rightTitle }) {
  // Two panels share the width with a single column of air between them.
  const gap = 1;
  const leftW = Math.floor((width - gap) / 2);
  const rightW = width - gap - leftW;
  const left = box(leftTitle, leftLines, { width: leftW, theme });
  const right = box(rightTitle, rightLines, { width: rightW, theme });
  const rows = Math.max(left.length, right.length);
  const out = [];
  for (let i = 0; i < rows; i += 1) {
    const l = left[i] ?? ' '.repeat(leftW);
    const r = right[i] ?? ' '.repeat(rightW);
    out.push(`${pad(l, leftW)}${' '.repeat(gap)}${pad(r, rightW)}`);
  }
  return out;
}

/**
 * Render a full dashboard frame.
 * Header and footer stay fixed; the section body scrolls when it exceeds the terminal.
 *
 * @param {object} results collected sections
 * @param {object} opts
 * @returns {{ text: string, scroll: number, maxScroll: number }}
 */
export function renderTui(
  results,
  {
    home,
    width = 100,
    height = 40,
    interval = 30,
    now = new Date(),
    theme = createTheme({ color: false }),
    version = '0.1.0',
    scrollOffset = 0,
  } = {},
) {
  const w = Math.max(40, Math.min(width, 200));
  const h = Math.max(5, height | 0);

  // Sticky header (2 lines).
  const stamp = formatClock(now);
  const left = `${theme.bold(theme.cyan(' HUD '))} ${theme.dim(`v${version}`)}`;
  const right = theme.dim(`updated ${stamp}  ·  every ${interval}s`);
  const mid = Math.max(1, w - visibleWidth(left) - visibleWidth(right));
  const header = [`${left}${' '.repeat(mid)}${right}`, theme.dim('─'.repeat(w))];

  const body = [];

  if (results.claude) {
    const inner = w - 2;
    const sectionBody = claudeBody(results.claude, { theme, innerWidth: inner, now });
    const title = `Claude quota${cacheNote(results.claude, theme)}`;
    body.push(...box(title, sectionBody, { width: w, theme }));
    body.push('');
  }

  if (results.codex) {
    const inner = w - 2;
    const sectionBody = codexBody(results.codex, { theme, innerWidth: inner, now });
    const title = `Codex usage${cacheNote(results.codex, theme)}`;
    body.push(...box(title, sectionBody, { width: w, theme }));
    body.push('');
  }

  if (results.grok) {
    const inner = w - 2;
    const sectionBody = grokBody(results.grok, { theme, innerWidth: inner, now });
    const title = `Grok usage${cacheNote(results.grok, theme)}`;
    body.push(...box(title, sectionBody, { width: w, theme }));
    body.push('');
  }

  const gh = results.github;
  const sys = results.system;
  if (gh && sys && w >= 88) {
    const ghTitle = gh.error
      ? 'GitHub'
      : `GitHub · ${gh.days}d${gh.login ? ` · @${gh.login}` : ''}${cacheNote(gh, theme)}`;
    // Side-by-side body width is half panel minus borders.
    const halfInner = Math.floor((w - 1) / 2) - 2;
    const leftBody = githubBody(gh, { theme, innerWidth: halfInner });
    const rightBody = machineBody(sys, { theme, innerWidth: halfInner });
    // Match body heights so the boxes align.
    const hMax = Math.max(leftBody.length, rightBody.length);
    while (leftBody.length < hMax) leftBody.push('');
    while (rightBody.length < hMax) rightBody.push('');
    body.push(
      ...sideBySide(leftBody, rightBody, {
        width: w,
        theme,
        leftTitle: ghTitle,
        rightTitle: 'Machine',
      }),
    );
    body.push('');
  } else {
    if (gh) {
      const title = gh.error
        ? 'GitHub'
        : `GitHub · ${gh.days}d${gh.login ? ` · @${gh.login}` : ''}${cacheNote(gh, theme)}`;
      body.push(...box(title, githubBody(gh, { theme, innerWidth: w - 2 }), { width: w, theme }));
      body.push('');
    }
    if (sys) {
      body.push(
        ...box('Machine', machineBody(sys, { theme, innerWidth: w - 2 }), { width: w, theme }),
      );
      body.push('');
    }
  }

  if (sys) {
    body.push(
      ...box('Processes', processesBody(sys, { theme, innerWidth: w - 2 }), { width: w, theme }),
    );
    body.push('');
    const age = sys.disk?.cached
      ? ` · cached${typeof sys.disk.savedAt === 'number' ? ` ${compactAge(now.getTime() - sys.disk.savedAt)}` : ''}`
      : '';
    body.push(
      ...box(
        `Disk usage${age}`,
        diskBody(sys, { theme, home, innerWidth: w - 2 }),
        { width: w, theme },
      ),
    );
    body.push('');
  }

  // Drop a trailing blank so the sticky footer sits tight under the last panel.
  while (body.length && body[body.length - 1] === '') body.pop();

  // Sticky footer (2 lines). Room for the body is whatever is left.
  const footerH = 2;
  const headerH = header.length;
  const bodyH = Math.max(1, h - headerH - footerH);
  const maxScroll = Math.max(0, body.length - bodyH);
  const scroll = Math.max(0, Math.min(Number(scrollOffset) || 0, maxScroll));
  const windowed = body.slice(scroll, scroll + bodyH);
  while (windowed.length < bodyH) windowed.push('');

  const moreAbove = scroll > 0;
  const moreBelow = scroll < maxScroll;
  const scrollHint =
    maxScroll > 0
      ? `   ${theme.bold('j')}/${theme.bold('k')}${theme.dim(' scroll')}${
          moreAbove || moreBelow
            ? theme.dim(`  ${moreAbove ? '↑' : ' '}${scroll + 1}-${scroll + windowed.length}/${body.length}${moreBelow ? '↓' : ' '}`)
            : ''
        }`
      : '';

  const footer = [
    theme.dim('─'.repeat(w)),
    ` ${theme.bold('q')}${theme.dim(' quit')}   ${theme.bold('r')}${theme.dim(' refresh')}${scrollHint}   ${theme.dim('Ctrl+C exit')}`,
  ];

  const lines = [...header, ...windowed, ...footer];
  return { text: lines.join('\n'), scroll, maxScroll };
}

// Re-export emptyBox for tests / future empty states.
export { emptyBox };
