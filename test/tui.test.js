import assert from 'node:assert/strict';
import test from 'node:test';

import {
  blockBar,
  createTheme,
  pad,
  renderTui,
  truncate,
  visibleWidth,
  wantColor,
} from '../src/tui.js';

const NOW = new Date('2030-01-02T12:00:00Z');

const SAMPLE = {
  claude: {
    profiles: [
      {
        email: 'you@example.com',
        plan: 'Claude Max',
        displayDir: '~/.claude',
        duplicatesHidden: 0,
        windows: [
          { label: 'Current session', percent: 40, resetsAt: '2030-01-02T18:00:00Z' },
          { label: 'Current week (all models)', percent: 8, resetsAt: '2030-01-06T04:00:00Z' },
        ],
        extraUsage: null,
        error: null,
      },
    ],
  },
  github: {
    days: 7,
    login: 'example-user',
    commits: 20,
    prsOpened: 12,
    prsMerged: 13,
    reviews: 0,
    issues: 0,
    contributionsCollection: { restricted: 0 },
  },
  system: {
    live: {
      platform: 'darwin',
      loadAverage: [1.5, 1.4, 1.3],
      cpus: 10,
      uptimeSeconds: 90000,
      memory: {
        totalBytes: 32 * 1024 ** 3,
        usedBytes: 10 * 1024 ** 3,
        freePercent: 69,
        compressedBytes: 0,
      },
      disk: { freeBytes: 100 * 1024 ** 3, percentUsed: 50, mountedOn: '/System/Volumes/Data' },
      battery: { percent: 73, state: 'charging', timeRemaining: '1:05', onAcPower: true },
      thermal: 'nominal',
    },
    processes: {
      families: [
        { key: 'claude', label: 'Claude Code', count: 2, rssBytes: 500 * 1024 ** 2 },
        { key: 'node', label: 'node', count: 3, rssBytes: 200 * 1024 ** 2 },
      ],
      topByCpu: [{ name: 'claude', cpu: 25, rssBytes: 300 * 1024 ** 2 }],
      topByMemory: [{ name: 'claude', cpu: 5, rssBytes: 300 * 1024 ** 2 }],
    },
    disk: {
      cached: true,
      savedAt: NOW.getTime() - 3 * 3600 * 1000,
      targets: [
        { label: '~/Library/Caches', bytes: 44.5 * 1024 ** 3, note: null },
        { label: 'node_modules under ~/workspace', bytes: 40 * 1024 ** 3, note: null },
        { label: 'missing thing', bytes: null, note: 'not found' },
      ],
    },
  },
};

test('visibleWidth ignores SGR colour sequences', () => {
  assert.equal(visibleWidth('\x1b[32mhi\x1b[0m'), 2);
  assert.equal(visibleWidth('plain'), 5);
});

test('pad and truncate honour visible width, not raw byte length', () => {
  const colored = '\x1b[32mhi\x1b[0m';
  assert.equal(visibleWidth(pad(colored, 5)), 5);
  assert.match(truncate('abcdefghij', 5), /…$/);
  assert.equal(visibleWidth(truncate('abcdefghij', 5)), 5);
});

test('blockBar fills proportionally', () => {
  const plain = (s) => s;
  assert.equal(blockBar(0, 10, plain), '░░░░░░░░░░');
  assert.equal(blockBar(50, 10, plain), '█████░░░░░');
  assert.equal(blockBar(100, 10, plain), '██████████');
});

test('wantColor honours NO_COLOR, FORCE_COLOR, and --no-color', () => {
  assert.equal(wantColor({ env: {}, isTTY: true }), true);
  assert.equal(wantColor({ env: {}, isTTY: false }), false);
  assert.equal(wantColor({ env: { NO_COLOR: '1' }, isTTY: true }), false);
  assert.equal(wantColor({ env: { FORCE_COLOR: '1' }, isTTY: false }), true);
  assert.equal(wantColor({ env: {}, isTTY: true, flag: false }), false);
  assert.equal(wantColor({ env: { NO_COLOR: '1' }, isTTY: true, flag: true }), true);
});

test('createTheme with color:false emits no ANSI', () => {
  const t = createTheme({ color: false });
  assert.equal(t.red('x'), 'x');
  assert.equal(t.bold('x'), 'x');
  assert.equal(t.heat(90)('x'), 'x');
});

test('createTheme with color:true wraps with SGR', () => {
  const t = createTheme({ color: true });
  assert.match(t.red('x'), /^\x1b\[31mx\x1b\[0m$/);
  assert.match(t.heat(90)('x'), /31/); // red
  assert.match(t.heat(20)('x'), /32/); // green
  assert.match(t.cool(10)('x'), /31/); // low free → red
});

test('renderTui draws boxed sections with the sample payload', () => {
  const { text, maxScroll } = renderTui(SAMPLE, {
    home: '/home/dev',
    width: 100,
    height: 60,
    interval: 30,
    now: NOW,
    theme: createTheme({ color: false }),
    version: '0.1.0',
  });
  assert.equal(maxScroll, 0);
  assert.match(text, /╭ Claude quota/);
  assert.match(text, /you@example\.com/);
  assert.match(text, /█/);
  assert.match(text, /GitHub · 7d · @example-user/);
  assert.match(text, /Machine/);
  assert.match(text, /Processes/);
  assert.match(text, /Disk usage/);
  assert.match(text, /q quit/);
  assert.match(text, /updated /);
  // No colour in this theme.
  assert.equal(text.includes('\x1b['), false);
});

test('renderTui side-by-side collapses on a narrow terminal', () => {
  const wide = renderTui(SAMPLE, {
    home: '/home/dev',
    width: 100,
    height: 60,
    now: NOW,
    theme: createTheme({ color: false }),
  }).text;
  const narrow = renderTui(SAMPLE, {
    home: '/home/dev',
    width: 60,
    height: 60,
    now: NOW,
    theme: createTheme({ color: false }),
  }).text;
  // Wide frame has GitHub and Machine on one visual row (gap between panels).
  assert.match(wide, /╮ ╭/);
  assert.equal(/╮ ╭/.test(narrow), false);
});

test('renderTui surfaces section errors without throwing', () => {
  const { text } = renderTui(
    {
      claude: { profiles: [], error: 'no Claude Code config directory found' },
      github: { days: 7, error: 'not logged in' },
    },
    {
      home: '/home/dev',
      width: 80,
      height: 40,
      now: NOW,
      theme: createTheme({ color: false }),
    },
  );
  assert.match(text, /no Claude Code config/);
  assert.match(text, /not logged in/);
});

test('renderTui scrolls body within terminal height instead of truncating', () => {
  const top = renderTui(SAMPLE, {
    home: '/home/dev',
    width: 100,
    height: 12,
    now: NOW,
    theme: createTheme({ color: false }),
    scrollOffset: 0,
  });
  assert.ok(top.maxScroll > 0);
  assert.equal(top.scroll, 0);
  assert.ok(top.text.split('\n').length <= 12);
  assert.match(top.text, /╭ Claude quota/);
  assert.match(top.text, /j\/k scroll/);
  assert.match(top.text, /q quit/);
  // Disk lives below the fold on a short terminal.
  assert.equal(/Disk usage/.test(top.text), false);

  const bottom = renderTui(SAMPLE, {
    home: '/home/dev',
    width: 100,
    height: 12,
    now: NOW,
    theme: createTheme({ color: false }),
    scrollOffset: Number.MAX_SAFE_INTEGER,
  });
  assert.equal(bottom.scroll, bottom.maxScroll);
  assert.match(bottom.text, /Disk usage/);
  assert.match(bottom.text, /q quit/);
  // Header stays sticky even when scrolled.
  assert.match(bottom.text, /HUD/);
});
