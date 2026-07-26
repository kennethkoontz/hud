import assert from 'node:assert/strict';
import test from 'node:test';

import { main, parseArgs, wantsDashboard } from '../src/cli.js';
import { shortAge } from '../src/render.js';
import { BACKOFF_CEILING_MS, INTERVALS } from '../src/tui/config.js';
import { layout, statusOf } from '../src/tui/layout.js';
import { colorEnabled, flow, headerLine, lineWidth, paintLine, seg, truncateLine } from '../src/tui/paint.js';
import { backoffDelay, createScheduler } from '../src/tui/scheduler.js';
import { CLAUDE_DATA, DISK_DATA, healthyView, NOW, source, SYSTEM_DATA } from './fixtures/tui.js';

/* -------------------------------------------------------- lines and colour */

test('lineWidth counts visible columns, not UTF-16 units', () => {
  assert.equal(lineWidth([seg('abc')]), 3);
  // Both are one column and two UTF-16 units; measuring by .length would over-count.
  assert.equal(lineWidth([seg('—'), seg('…')]), 2);
  assert.equal(lineWidth([seg('a'), seg('bc'), seg('')]), 3);
});

test('truncateLine clips to width and marks the loss', () => {
  const line = [seg('hello '), seg('world', 'warn')];
  assert.equal(paintLine(truncateLine(line, 10)), 'hello wor…');
  assert.equal(paintLine(truncateLine(line, 10)).length, 10);
  assert.equal(paintLine(truncateLine(line, 11)), 'hello world', 'an exact fit is left alone');
  assert.equal(paintLine(truncateLine(line, 100)), 'hello world');
  assert.equal(paintLine(truncateLine(line, 1)), '…');
  assert.deepEqual(truncateLine(line, 0), []);
});

test('truncateLine never splits a character in half', () => {
  // A lone surrogate renders as a replacement glyph and shifts every column after it.
  const line = [seg('ab😀cd')];
  for (let w = 1; w <= 6; w += 1) {
    const out = paintLine(truncateLine(line, w));
    assert.ok(!/[\uD800-\uDFFF]/.test(out.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), `lone surrogate at width ${w}`);
  }
});

test('paintLine emits escapes only when colour is on', () => {
  const line = [seg('safe '), seg('90%', 'danger')];
  assert.equal(paintLine(line, { color: false }), 'safe 90%');
  assert.equal(paintLine(line, { color: true }), 'safe \x1b[31m90%\x1b[0m');
});

test('colour is off without a TTY, under NO_COLOR, and on a dumb terminal', () => {
  assert.equal(colorEnabled({}, true), true);
  assert.equal(colorEnabled({}, false), false);
  assert.equal(colorEnabled({ NO_COLOR: '1' }, true), false);
  assert.equal(colorEnabled({ NO_COLOR: '' }, true), true);
  assert.equal(colorEnabled({ TERM: 'dumb' }, true), false);
});

test('headerLine keeps the right-hand status when the title no longer fits', () => {
  const out = paintLine(headerLine([seg('a very long section title')], [seg('12s ago')], 20));
  assert.equal(out.length, 20);
  assert.ok(out.endsWith('12s ago'), out);
});

test('flow packs items onto as few lines as fit and never overflows', () => {
  const items = ['alpha', 'beta', 'gamma', 'delta'].map((s) => [seg(s)]);
  const wide = flow(items, 80, { indent: '  ' });
  assert.equal(wide.length, 1);
  const narrow = flow(items, 20, { indent: '  ' });
  assert.ok(narrow.length > 1);
  for (const line of narrow) assert.ok(lineWidth(line) <= 20, paintLine(line));
});

/* ---------------------------------------------------------------- freshness */

test('shortAge stays readable across scales and clamps a backwards clock', () => {
  assert.equal(shortAge(0), '0s');
  assert.equal(shortAge(3400), '3s');
  assert.equal(shortAge(125_000), '2m');
  assert.equal(shortAge(3_900_000), '1h 5m');
  assert.equal(shortAge(90_000_000), '1d 1h');
  assert.equal(shortAge(-60_000), '0s');
});

test('a source that has never succeeded says so instead of showing nothing', () => {
  assert.match(paintLine(statusOf(source('github'), NOW)), /waiting/);
  assert.match(paintLine(statusOf(source('github', { inFlight: true }), NOW)), /loading/);
  const failed = source('github', { error: 'GitHub CLI not found', failures: 1 });
  assert.match(paintLine(statusOf(failed, NOW)), /^no data GitHub CLI not found$/);
});

test('a source with an old value is marked stale, with its age and a reason', () => {
  const stale = source('github', {
    data: { days: 7 },
    error: 'network error',
    failures: 3,
    lastOkAt: NOW - 8 * 60_000,
  });
  assert.equal(paintLine(statusOf(stale, NOW)), 'stale 8m network error');
});

/* --------------------------------------------------------------- scheduler */

test('backoff doubles the source cadence and stops at the ceiling', () => {
  assert.equal(backoffDelay(0, 2_000), 2_000, 'a healthy source waits its normal cadence');
  assert.deepEqual(
    [1, 2, 3, 4].map((n) => backoffDelay(n, 2_000)),
    [2_000, 4_000, 8_000, 16_000],
  );
  assert.equal(backoffDelay(20, 2_000), BACKOFF_CEILING_MS);
  // 2 ** 1023 overflows to Infinity rather than wrapping; the clamp still holds.
  assert.equal(backoffDelay(5000, 2_000), BACKOFF_CEILING_MS);
});

test('backoff never pulls a retry in ahead of a slow cadence', () => {
  // The disk survey runs every 30 minutes. Failing once must not turn it into every five.
  const halfHour = 30 * 60_000;
  assert.equal(backoffDelay(1, halfHour), halfHour);
  assert.equal(backoffDelay(9, halfHour), halfHour, 'the ceiling cannot shorten it');
  assert.ok(backoffDelay(3, INTERVALS.github) >= INTERVALS.github);
});

function scheduler(now = 1_000_000) {
  return createScheduler({
    sources: [
      { key: 'fast', intervalMs: 2_000 },
      { key: 'slow', intervalMs: 60_000 },
    ],
    now,
  });
}

test('everything is due on the first tick, then only on its own cadence', () => {
  const t0 = 1_000_000;
  const s = scheduler(t0);
  assert.deepEqual(s.due(t0).keys.sort(), ['fast', 'slow']);

  s.start('fast', t0);
  s.start('slow', t0);
  s.succeed('fast', { a: 1 }, t0);
  s.succeed('slow', { b: 2 }, t0);

  assert.deepEqual(s.due(t0 + 1_000).keys, []);
  assert.deepEqual(s.due(t0 + 2_000).keys, ['fast']);
  s.start('fast', t0 + 2_000);
  s.succeed('fast', { a: 2 }, t0 + 2_000);
  assert.deepEqual(s.due(t0 + 60_000).keys.sort(), ['fast', 'slow']);
});

test('a source already in flight is never dispatched twice', () => {
  const t0 = 1_000_000;
  const s = scheduler(t0);
  s.due(t0);
  s.start('fast', t0);
  assert.deepEqual(s.due(t0 + 4_000).keys, ['slow']);
});

test('a failed source keeps its last good value, backs off, and recovers', () => {
  const t0 = 1_000_000;
  const s = scheduler(t0);
  s.due(t0);
  s.start('slow', t0);
  s.succeed('slow', { good: true }, t0);

  s.start('slow', t0 + 60_000);
  s.fail('slow', 'network error', t0 + 60_000);
  const failed = s.get('slow');
  assert.deepEqual(failed.data, { good: true }, 'the last good value stays on screen');
  assert.equal(failed.error, 'network error');
  assert.equal(failed.dueAt, t0 + 60_000 + 60_000, 'the first retry waits the normal cadence');

  s.start('slow', failed.dueAt);
  s.fail('slow', 'network error', failed.dueAt);
  assert.equal(s.get('slow').failures, 2);

  const at = s.get('slow').dueAt;
  s.start('slow', at);
  s.succeed('slow', { good: false }, at);
  assert.equal(s.get('slow').failures, 0);
  assert.equal(s.get('slow').error, null);
});

test('backoff on a fast source stretches well past its interval rather than spinning', () => {
  const t0 = 1_000_000;
  const s = scheduler(t0);
  s.due(t0);
  let at = t0;
  const gaps = [];
  for (let i = 0; i < 8; i += 1) {
    s.start('fast', at);
    s.fail('fast', 'ps unavailable', at);
    gaps.push(s.get('fast').dueAt - at);
    at = s.get('fast').dueAt;
  }
  assert.deepEqual(gaps.slice(0, 3), [2_000, 4_000, 8_000]);
  assert.equal(gaps.at(-1), Math.min(2_000 * 2 ** 7, BACKOFF_CEILING_MS));
  for (const g of gaps) assert.ok(g >= 2_000, 'never retries faster than the healthy cadence');
  for (let i = 1; i < gaps.length; i += 1) assert.ok(gaps[i] >= gaps[i - 1], 'the gap never shrinks while failing');
});

test('a forward clock jump refetches everything instead of waiting out a stale timer', () => {
  const t0 = 1_000_000;
  const s = scheduler(t0);
  s.due(t0);
  for (const key of ['fast', 'slow']) {
    s.start(key, t0);
    s.succeed(key, { x: 1 }, t0);
  }
  s.due(t0 + 1_000);
  assert.deepEqual(s.due(t0 + 1_500).keys, [], 'nothing is due mid-cadence');

  // The laptop slept for eight hours.
  const woke = t0 + 8 * 3600_000;
  const { keys, jumped } = s.due(woke);
  assert.equal(jumped, true);
  assert.deepEqual(keys.sort(), ['fast', 'slow']);
  // The age shown is the real one: the data really is eight hours old.
  assert.equal(shortAge(woke - s.get('slow').lastOkAt), '8h 0m');
});

test('a backward clock jump neither wedges the schedule nor produces a negative age', () => {
  const t0 = 1_000_000;
  const s = scheduler(t0);
  s.due(t0);
  s.start('slow', t0);
  s.succeed('slow', { x: 1 }, t0);

  const stepped = t0 - 3600_000; // NTP corrected the clock backwards
  const { keys, jumped } = s.due(stepped);
  assert.equal(jumped, true);
  assert.deepEqual(keys.sort(), ['fast', 'slow']);
  assert.ok(s.get('slow').lastOkAt <= stepped, 'a future-dated timestamp is pulled back to now');
  assert.equal(shortAge(stepped - s.get('slow').lastOkAt), '0s');
});

test('force-refresh makes everything due and clears accumulated backoff', () => {
  const t0 = 1_000_000;
  const s = scheduler(t0);
  s.due(t0);
  for (let i = 0; i < 5; i += 1) {
    s.start('slow', t0);
    s.fail('slow', 'network error', t0);
  }
  assert.ok(s.get('slow').dueAt > t0 + 60_000);

  s.forceAll(t0 + 1_000);
  assert.deepEqual(s.due(t0 + 1_000).keys.sort(), ['fast', 'slow']);
  assert.equal(s.get('slow').failures, 0);
  assert.equal(s.get('slow').error, 'network error', 'the reason stays visible until the retry answers');
});

test('force-refresh pressed during a slow fetch is honoured, not swallowed', () => {
  // The disk survey takes ~30s. Pressing `r` while it runs used to be dropped on the floor:
  // `due` will not dispatch a source already in flight, and when the survey landed it
  // scheduled the next attempt a full interval out — so `r` did nothing for 30 minutes.
  const t0 = 1_000_000;
  const s = createScheduler({ sources: [{ key: 'disk', intervalMs: 30 * 60_000 }], now: t0 });
  s.due(t0);
  s.start('disk', t0);

  s.forceAll(t0 + 20_000);
  assert.deepEqual(s.due(t0 + 20_000).keys, [], 'still cannot run two surveys at once');

  s.succeed('disk', { targets: [] }, t0 + 30_000);
  assert.equal(s.get('disk').dueAt, t0 + 30_000, 'the pending force is redeemed on landing');
  assert.deepEqual(s.due(t0 + 30_000).keys, ['disk']);
});

test('a force during a fetch is redeemed after a failure too, and only once', () => {
  const t0 = 1_000_000;
  const s = createScheduler({ sources: [{ key: 'disk', intervalMs: 30 * 60_000 }], now: t0 });
  s.due(t0);
  s.start('disk', t0);
  s.forceAll(t0 + 5_000);
  s.fail('disk', 'timed out', t0 + 10_000);
  assert.equal(s.get('disk').dueAt, t0 + 10_000, 'a failed forced fetch retries immediately');

  // That force is spent: the retry now schedules normally rather than looping.
  s.start('disk', t0 + 10_000);
  s.succeed('disk', { targets: [] }, t0 + 12_000);
  assert.equal(s.get('disk').dueAt, t0 + 12_000 + 30 * 60_000);
});

test('a force that lands before the next fetch starts does not double-dispatch it', () => {
  const t0 = 1_000_000;
  const s = createScheduler({ sources: [{ key: 'disk', intervalMs: 30 * 60_000 }], now: t0 });
  s.due(t0);
  s.start('disk', t0);
  s.succeed('disk', { targets: [] }, t0 + 1_000);
  // Force arrives while nothing is running: the ordinary path already covers it.
  s.forceAll(t0 + 2_000);
  assert.deepEqual(s.due(t0 + 2_000).keys, ['disk']);
  s.start('disk', t0 + 2_000);
  s.succeed('disk', { targets: [] }, t0 + 3_000);
  assert.equal(s.get('disk').dueAt, t0 + 3_000 + 30 * 60_000, 'no leftover force');
});

test('the configured cadences are the ones the dashboard advertises', () => {
  assert.deepEqual(INTERVALS, { system: 2_000, claude: 60_000, github: 300_000, disk: 30 * 60_000 });
});

/* ------------------------------------------------------------------ layout */

const SIZES = [
  [200, 60],
  [120, 40],
  [100, 30],
  [80, 24],
  [72, 20],
  [60, 18],
  [40, 12],
  [30, 8],
  [20, 5],
  [10, 3],
  [4, 2],
  [1, 1],
];

function screen(view, [width, height], opts = {}) {
  return layout(view, { width, height, now: NOW, ...opts }).map((l) => paintLine(l, { color: false, width }));
}

test('the frame is always exactly the terminal size, at every size', () => {
  for (const size of SIZES) {
    for (const view of [healthyView(), emptyView(), brokenView()]) {
      const rows = screen(view, size);
      assert.equal(rows.length, size[1], `height ${size.join('x')}`);
      for (const row of rows) {
        assert.ok([...row].length <= size[0], `row over ${size[0]} columns: ${JSON.stringify(row)}`);
        assert.ok(!row.includes('\n'), 'a newline would scroll the alternate screen');
      }
    }
  }
});

test('colour never changes the width of a row', () => {
  const view = healthyView();
  for (const size of SIZES) {
    const plain = layout(view, { width: size[0], height: size[1], now: NOW });
    for (const line of plain) {
      const withColor = paintLine(line, { color: true, width: size[0] });
      const stripped = withColor.replace(/\x1b\[[0-9;]*m/g, '');
      assert.equal(stripped, paintLine(line, { color: false, width: size[0] }));
    }
  }
});

test('a normal terminal shows all four sections at once', () => {
  const rows = screen(healthyView(), [100, 30]);
  const text = rows.join('\n');
  for (const title of ['Claude quota', 'GitHub activity', 'Machine', 'Disk usage']) {
    assert.ok(text.includes(title), `missing ${title}`);
  }
  assert.ok(text.includes('you@example.com'));
  assert.ok(text.includes('Commits 20'));
  assert.ok(text.includes('Load 1.9'));
  assert.ok(text.includes('~/Library/Caches'));
});

test('a quota window near its limit is called out with colour off', () => {
  const text = screen(healthyView(), [100, 30]).join('\n');
  assert.match(text, /93%\s+near limit/);
  assert.ok(!/22%\s+near limit/.test(text), 'a window with headroom is not flagged');
});

test('a narrow terminal drops detail rather than wrapping into garbage', () => {
  const wide = screen(healthyView(), [100, 30]).join('\n');
  const narrow = screen(healthyView(), [56, 30]).join('\n');
  assert.ok(wide.includes('resets'), 'reset times show when there is room');
  assert.ok(!narrow.includes('resets'), 'reset times are dropped, not truncated');
  assert.ok(!narrow.includes('(~/.claude)'), 'config-dir paths are dropped too');
  assert.ok(narrow.includes('Current session'), 'the number itself survives');

  const tiny = screen(healthyView(), [44, 30]).join('\n');
  assert.ok(!tiny.includes('['), 'below the meter threshold the bars go');
  assert.match(tiny, /Current session\s+22%/);
});

test('a short terminal keeps section headers and says how much it hid', () => {
  const rows = screen(healthyView(), [80, 14]);
  const text = rows.join('\n');
  assert.ok(text.includes('Claude quota'), 'the section the captain watches survives');
  assert.match(text, /… \d+ more/, 'hidden rows are announced');
  assert.equal(rows.at(-1).trim().length > 0, true, 'the key line stays pinned to the bottom');
});

test('the help line toggles and nothing else moves', () => {
  const off = screen(healthyView(), [100, 30]);
  const on = screen(healthyView(), [100, 30], { showHelp: true });
  assert.deepEqual(off.slice(0, -1), on.slice(0, -1), 'only the last row changes');
  assert.match(off.at(-1), /\? keys/);
  assert.match(on.at(-1), /q or Ctrl-C quit.*r refresh everything now.*\? hide this line/);
});

function emptyView() {
  const v = healthyView();
  v.sources = {
    claude: source('claude', { inFlight: true }),
    github: source('github'),
    system: source('system'),
    disk: source('disk'),
  };
  return v;
}

test('before the first refresh every section explains itself', () => {
  const text = screen(emptyView(), [100, 30]).join('\n');
  assert.equal((text.match(/waiting for the first refresh/g) ?? []).length, 4);
  assert.ok(text.includes('loading…'), 'the section being fetched says so');
});

function brokenView() {
  const v = healthyView();
  v.sources = {
    // Claude has never worked; GitHub worked once and has since failed.
    claude: source('claude', { error: 'no Claude Code config directory found', failures: 2 }),
    github: source('github', {
      data: { days: 7, login: 'example-user', commits: 3, prsOpened: 1, prsMerged: 1, reviews: 0, issues: 0 },
      error: 'GitHub CLI not found — install it and run `gh auth login`',
      failures: 4,
      lastOkAt: NOW - 11 * 60_000,
    }),
    system: source('system', { data: SYSTEM_DATA, lastOkAt: NOW - 1_000 }),
    disk: source('disk', { data: DISK_DATA, error: 'timed out', failures: 1, lastOkAt: NOW - 40 * 60_000 }),
  };
  return v;
}

test('a failing section shows its last good value, its age, and why it is stale', () => {
  const text = screen(brokenView(), [100, 40]).join('\n');
  assert.match(text, /stale 11m GitHub CLI not found/);
  assert.ok(text.includes('Commits 3'), 'the last good numbers are still on screen');
  assert.match(text, /no data no Claude Code config directory found/);
  assert.match(text, /— no Claude Code config directory found/);
  assert.match(text, /stale 40m timed out/);
  assert.ok(text.includes('~/Library/Caches'), 'the stale disk figures are still shown');
  assert.match(text, /Machine\s+1s ago/, 'a healthy section is unaffected by its neighbours');
});

test('one expired account does not hide the other', () => {
  const view = healthyView();
  view.sources.claude = source('claude', { data: CLAUDE_DATA, lastOkAt: NOW });
  const text = screen(view, [100, 40]).join('\n');
  assert.ok(text.includes('login expired'));
  assert.match(text, /Current session\s+\[/, 'the working account still renders its meters');
});

/* --------------------------------------------------------------- dispatch */

test('--once parses and composes', () => {
  assert.equal(parseArgs(['--once']).opts.once, true);
  assert.equal(parseArgs([]).opts.once, false);
  assert.equal(parseArgs(['--once', '--refresh']).opts.refresh, true);
});

test('the dashboard is the default on a TTY and never anywhere else', () => {
  const opts = (over) => parseArgs([]).opts && { ...parseArgs([]).opts, ...over };
  assert.equal(wantsDashboard(opts({}), true), true);
  assert.equal(wantsDashboard(opts({}), false), false, 'a pipe or a file gets the one-shot report');
  assert.equal(wantsDashboard(opts({ once: true }), true), false);
  assert.equal(wantsDashboard(opts({ json: true }), true), false, '--json implies one-shot');
  for (const section of ['claude', 'github', 'system']) {
    assert.equal(wantsDashboard(opts({ section }), true), false);
  }
});

test('bare hud on a TTY hands the whole configuration to the dashboard', async () => {
  const calls = [];
  const code = await main(['--days', '30', '--all-profiles'], {
    tty: true,
    tui: (o) => {
      calls.push(o);
      return 0;
    },
    env: { HUD_CLAUDE_CONFIG_DIRS: '/home/dev/.claude-extra' },
    version: '9.9.9',
    out: () => {},
    err: () => {},
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].days, 30);
  assert.equal(calls[0].allProfiles, true);
  assert.equal(calls[0].version, '9.9.9');
  assert.deepEqual(calls[0].extraDirs, ['/home/dev/.claude-extra']);
});

test('--help and --version still short-circuit ahead of the dashboard', async () => {
  const lines = [];
  const never = () => assert.fail('the dashboard must not start');
  assert.equal(await main(['--help'], { tty: true, tui: never, out: (l) => lines.push(l) }), 0);
  assert.match(lines.join('\n'), /--once/);
  assert.match(lines.join('\n'), /q \(or Ctrl-C\) quit, r refresh everything now/);
  assert.equal(await main(['-V'], { tty: true, tui: never, out: () => {}, version: '1.2.3' }), 0);
});
