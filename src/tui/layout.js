import { bar, bytes, duration, percent, resetTime, shortAge } from '../render.js';
import { QUOTA_DANGER, QUOTA_WARN, WIDTH } from './config.js';
import { flow, headerLine, lineWidth, seg } from './paint.js';

/**
 * The whole screen, as `Line[]`, for a given size and state. Pure: no terminal, no clock,
 * no I/O, so every width and every source state is reachable from a test.
 * Always returns exactly `height` lines so the caller can diff frames row by row.
 */
export function layout(view, { width, height, now, showHelp = false } = {}) {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));

  const top = headerLine(
    [seg('hud', 'title'), seg(` ${view.version ?? ''}`, 'dim')],
    [seg(clockText(now), 'dim')],
    w,
  );
  const rule = [seg('─'.repeat(w), 'dim')];
  if (h <= 2) return pad([top, rule].slice(0, h), h);

  const blocks = [
    claudeBlock(view, w, now),
    githubBlock(view, w, now),
    machineBlock(view, w, now),
    diskBlock(view, w, now),
  ];
  // Two rows for the header, one pinned at the bottom for the footer. The blank row
  // between blocks comes out of the same budget, which `fit` accounts for.
  const body = fit(blocks, Math.max(0, h - 3));

  return [...pad([top, rule, ...body], h - 1), footer(view, w, showHelp)];
}

function clockText(now) {
  return new Date(now).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function pad(lines, n) {
  const out = lines.slice(0, n);
  while (out.length < n) out.push([]);
  return out;
}

function footer(view, width, showHelp) {
  if (showHelp) {
    return headerLine(
      [
        seg('q', 'accent'),
        seg(' or Ctrl-C quit   '),
        seg('r', 'accent'),
        seg(' refresh everything now   '),
        seg('?', 'accent'),
        seg(' hide this line'),
      ],
      [seg(`${view.days}d GitHub window`, 'dim')],
      width,
    );
  }
  return headerLine([seg('?', 'accent'), seg(' keys', 'dim')], [seg('q quit', 'dim')], width);
}

/**
 * Stack blocks top to bottom within `budget` rows, including the blank row between each
 * pair. Every block that survives gets its minimum first and the surplus is then handed
 * out a row at a time in order, so a short terminal shows some of everything rather than
 * all of the first section and none of the last. Blocks that cannot show even their
 * minimum are dropped from the bottom; a partly-shown block ends in a "… N more" row, so
 * the loss is visible instead of silent.
 */
function fit(blocks, budget) {
  const minOf = (b) => Math.min(b.lines.length, b.min);
  let keep = blocks.length;
  while (keep > 0 && blocks.slice(0, keep).reduce((n, b) => n + minOf(b), 0) + (keep - 1) > budget) keep -= 1;

  const kept = blocks.slice(0, keep);
  const take = kept.map(minOf);
  let spare = budget - Math.max(0, keep - 1) - take.reduce((a, b) => a + b, 0);
  for (let grew = true; spare > 0 && grew; ) {
    grew = false;
    for (let i = 0; i < kept.length && spare > 0; i += 1) {
      if (take[i] >= kept[i].lines.length) continue;
      take[i] += 1;
      spare -= 1;
      grew = true;
    }
  }

  const out = [];
  for (let i = 0; i < kept.length; i += 1) {
    const block = kept[i];
    if (i > 0) out.push([]);
    if (take[i] >= block.lines.length) {
      out.push(...block.lines);
      continue;
    }
    const shown = Math.max(1, take[i] - 1);
    out.push(...block.lines.slice(0, shown));
    out.push([seg(`  … ${block.lines.length - shown} more`, 'dim')]);
  }
  return out;
}

/* ---------------------------------------------------------------- freshness */

/**
 * The right-hand side of a section header: how old the data is and, when the last refresh
 * failed, that it is stale and why. A source that has never succeeded says so plainly
 * rather than showing an empty section with no explanation.
 */
export function statusOf(source, now, { width = 999 } = {}) {
  const reason = source.error ? shorten(source.error, width >= WIDTH.detail ? 44 : 20) : null;
  if (source.data === null) {
    if (reason) return [seg('no data ', 'danger'), seg(reason, 'danger')];
    return [seg(source.inFlight ? 'loading…' : 'waiting…', 'dim')];
  }
  const age = shortAge(now - (source.lastOkAt ?? now));
  if (reason) return [seg(`stale ${age} `, 'warn'), seg(reason, 'warn')];
  return [seg(`${age} ago`, 'dim')];
}

function shorten(text, max) {
  const chars = [...String(text)];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
}

function sectionHeader(title, source, width, now) {
  return headerLine([seg(title, 'title')], statusOf(source, now, { width }), width);
}

/** Body shown when a source has produced nothing yet. */
function nothingYet(source) {
  if (source.error) return [[seg(`  — ${source.error}`, 'danger')]];
  return [[seg('  — waiting for the first refresh', 'dim')]];
}

/* ------------------------------------------------------------ claude quota */

function claudeBlock(view, width, now) {
  const source = view.sources.claude;
  const lines = [sectionHeader('Claude quota', source, width, now)];
  const data = source.data;
  if (!data) return { lines: [...lines, ...nothingYet(source)], min: 2 };

  for (const p of data.profiles) {
    const who = p.email || p.displayDir;
    const head = [seg('  '), seg(who)];
    if (p.plan) head.push(seg(` — ${p.plan}`, 'dim'));
    if (width >= WIDTH.detail) {
      const dup =
        p.duplicatesHidden > 0 ? `, +${p.duplicatesHidden} duplicate profile${p.duplicatesHidden > 1 ? 's' : ''}` : '';
      head.push(seg(`  (${p.displayDir}${dup})`, 'dim'));
    }
    lines.push(head);

    if (p.error) {
      lines.push([seg(`    — ${p.error}`, 'danger')]);
      continue;
    }
    const rows = [...p.windows];
    const eu = p.extraUsage;
    if (eu?.enabled && eu.utilization !== null) {
      const cap = eu.monthlyLimit !== null ? ` of ${credits(eu.monthlyLimit, eu.currency)}` : '';
      rows.push({
        label: 'Extra usage',
        percent: eu.utilization,
        resetsAt: null,
        note: `${credits(eu.usedCredits, eu.currency)}${cap} used`,
      });
    }
    const labelWidth = Math.max(...rows.map((r) => r.label.length));
    for (const r of rows) lines.push(quotaRow(r, labelWidth, width, now));
  }
  return { lines, min: 2 };
}

/**
 * The row the captain is actually watching. Colour marks a window near its limit and so
 * does the words `near limit` — the highlight has to survive NO_COLOR. That marker is
 * added before the reset time, and anything that no longer fits is dropped rather than
 * truncated, so the warning is the last thing a narrowing terminal loses, not the first.
 */
function quotaRow({ label, percent: pct, resetsAt, note }, labelWidth, width, now) {
  const style = pct >= QUOTA_DANGER ? 'danger' : pct >= QUOTA_WARN ? 'warn' : null;
  const parts = [seg('    '), seg(label.padEnd(labelWidth))];
  if (width >= WIDTH.meter) {
    const meter = Math.max(8, Math.min(20, width - 50));
    parts.push(seg('  '), seg(bar(pct, meter), style));
  }
  parts.push(seg(' '), seg(percent(pct), style));
  if (width < WIDTH.detail) return parts;

  if (pct >= QUOTA_DANGER) parts.push(seg('  near limit', 'danger'));
  const ifItFits = (text, s) => {
    if (text && lineWidth(parts) + [...text].length <= width) parts.push(seg(text, s));
  };
  const reset = resetTime(resetsAt, new Date(now));
  ifItFits(reset ? `  resets ${reset}` : null, 'dim');
  ifItFits(note ? `  ${note}` : null, 'dim');
  return parts;
}

function credits(minorUnits, currency) {
  if (minorUnits === null || minorUnits === undefined) return '—';
  const symbol = currency === 'USD' ? '$' : `${currency ?? ''} `;
  return `${symbol}${(minorUnits / 100).toFixed(2)}`;
}

/* --------------------------------------------------------- github activity */

function githubBlock(view, width, now) {
  const source = view.sources.github;
  const data = source.data;
  const who = data?.login ? ` · ${data.login}` : '';
  const title = `GitHub activity · last ${view.days} day${view.days === 1 ? '' : 's'}${who}`;
  const lines = [sectionHeader(title, source, width, now)];
  if (!data) return { lines: [...lines, ...nothingYet(source)], min: 2 };

  const stats = [
    ['Commits', data.commits],
    ['PRs opened', data.prsOpened],
    ['PRs merged', data.prsMerged],
    ['Reviews', data.reviews],
    ['Issues', data.issues],
  ].map(([label, value]) => [seg(`${label} `, 'dim'), seg(value === null ? '—' : String(value))]);
  lines.push(...flow(stats, width, { indent: '  ' }));

  if (data.contributionsCollection?.restricted > 0 && width >= WIDTH.detail) {
    lines.push([seg(`  ${data.contributionsCollection.restricted} private contributions hidden on your profile; counts above see them`, 'dim')]);
  }
  return { lines, min: 2 };
}

/* ----------------------------------------------------------------- machine */

function machineBlock(view, width, now) {
  const source = view.sources.system;
  const lines = [sectionHeader('Machine', source, width, now)];
  const data = source.data;
  if (!data) return { lines: [...lines, ...nothingYet(source)], min: 2 };

  const { live, processes } = data;
  if (live.platform !== 'darwin') {
    lines.push([seg(`  — ${live.platform} is not macOS: only load, memory and uptime are read`, 'dim')]);
  }

  const stats = [
    [seg('Load ', 'dim'), seg(live.loadAverage.join(' ')), seg(` (${live.cpus}c)`, 'dim')],
    [
      seg('Mem ', 'dim'),
      seg(`${bytes(live.memory.usedBytes)}/${bytes(live.memory.totalBytes)}`),
      ...(live.memory.freePercent !== null ? [seg(` (${live.memory.freePercent}% free)`, 'dim')] : []),
    ],
  ];
  if (live.disk) {
    stats.push([
      seg('Disk ', 'dim'),
      seg(`${bytes(live.disk.freeBytes)} free`),
      ...(live.disk.percentUsed !== null ? [seg(` (${live.disk.percentUsed}% used)`, 'dim')] : []),
    ]);
  }
  if (live.battery) {
    stats.push([
      seg('Batt ', 'dim'),
      seg(`${live.battery.percent}%`),
      seg(` ${live.battery.state}${live.battery.timeRemaining ? ` ${live.battery.timeRemaining}` : ''}`, 'dim'),
    ]);
  }
  stats.push([seg('Up ', 'dim'), seg(duration(live.uptimeSeconds))]);
  if (live.thermal) stats.push([seg('Thermal ', 'dim'), seg(live.thermal)]);
  lines.push(...flow(stats, width, { indent: '  ' }));

  if (processes.error) {
    lines.push([seg(`  Processes — ${processes.error}`, 'danger')]);
  } else {
    const fams = processes.families.map((f) => [seg(`${f.label} `), seg(`${f.count}x ${bytes(f.rssBytes)}`, 'dim')]);
    lines.push(...labelled('Dev ', fams.length ? fams : [[seg('none running', 'dim')]], width));
    lines.push(...labelled('CPU ', processes.topByCpu.map((p) => [seg(`${procName(p.name)} `), seg(`${p.cpu.toFixed(0)}%`, 'dim')]), width));
    lines.push(...labelled('Mem ', processes.topByMemory.map((p) => [seg(`${procName(p.name)} `), seg(bytes(p.rssBytes), 'dim')]), width));
  }
  return { lines, min: 2 };
}

/** A dimmed row label, with the items flowed underneath it if they do not all fit. */
function labelled(label, items, width) {
  const rows = flow(items, width - 2 - label.length, { indent: '' });
  return rows.map((row, i) => [seg('  '), seg(i === 0 ? label : ' '.repeat(label.length), 'dim'), ...row]);
}

/** Executable names run long (`Virtualization.VirtualMachine`); one column of them does not. */
function procName(name) {
  return shorten(name, 22);
}

/* -------------------------------------------------------------- disk usage */

function diskBlock(view, width, now) {
  const source = view.sources.disk;
  const status =
    source.data && !source.error && typeof source.data.savedAt === 'number'
      ? [seg(`measured ${shortAge(now - source.data.savedAt)} ago`, 'dim')]
      : statusOf(source, now, { width });
  const lines = [headerLine([seg('Disk usage', 'title')], status, width)];
  const data = source.data;
  if (!data) return { lines: [...lines, ...nothingYet(source)], min: 2 };

  const targets = data.targets ?? [];
  if (!targets.length) {
    lines.push([seg('  — nothing measurable', 'dim')]);
    return { lines, min: 2 };
  }
  const labelWidth = Math.max(...targets.map((t) => t.label.length));
  for (const t of targets) {
    const value = t.bytes === null ? t.note ?? 'not measured' : bytes(t.bytes);
    const row = [seg('  '), seg(t.label.padEnd(labelWidth)), seg('  '), seg(String(value).padStart(6))];
    // `mergeStale` writes a sentence-long note. Fit it to the room left rather than letting
    // the row truncate, and drop it once there is no room worth spending on it.
    const room = width - lineWidth(row) - 4;
    if (t.bytes !== null && t.note && width >= WIDTH.detail && room >= 12) {
      row.push(seg(`  (${shorten(t.note, room)})`, 'dim'));
    }
    lines.push(row);
  }
  return { lines, min: 2 };
}
