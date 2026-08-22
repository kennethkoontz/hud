import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { collectAll, main, parseArgs, parseKey, waitForAbort, shouldWatch } from '../src/cli.js';
import { bar, bytes, duration, percent, resetTime, tildify } from '../src/render.js';
import { errMessage, withTimeout } from '../src/util.js';

test('bare invocation runs every section', () => {
  const { opts } = parseArgs([]);
  assert.equal(opts.section, null);
  assert.equal(opts.json, false);
  assert.equal(opts.days, 7);
  assert.equal(opts.once, false);
  assert.equal(opts.interval, 30);
});

test('each section can be selected on its own', () => {
  for (const s of ['claude', 'codex', 'grok', 'github', 'system']) {
    assert.equal(parseArgs([s]).opts.section, s);
  }
});

test('unknown flags and unknown sections are rejected with a usable message', () => {
  assert.match(parseArgs(['--nope']).error, /unknown option: --nope/);
  assert.match(parseArgs(['banana']).error, /unknown section: banana/);
  assert.match(parseArgs(['claude', 'github']).error, /unexpected argument/);
});

test('--days validates its argument in both spellings', () => {
  assert.equal(parseArgs(['--days', '30']).opts.days, 30);
  assert.equal(parseArgs(['--days=30']).opts.days, 30);
  assert.match(parseArgs(['--days', 'lots']).error, /whole number/);
  assert.match(parseArgs(['--days', '0']).error, /whole number/);
  assert.match(parseArgs(['--days', '4000']).error, /whole number/);
  assert.match(parseArgs(['--days']).error, /whole number/);
});

test('--claude-dir accumulates and requires a value', () => {
  assert.deepEqual(parseArgs(['--claude-dir', '/a', '--claude-dir=/b']).opts.claudeDirs, ['/a', '/b']);
  assert.match(parseArgs(['--claude-dir']).error, /needs a path/);
});

test('flags compose with a section', () => {
  const { opts } = parseArgs(['system', '--json', '--refresh']);
  assert.deepEqual([opts.section, opts.json, opts.refresh], ['system', true, true]);
});

test('--once and --interval parse, with bounds on the interval', () => {
  assert.equal(parseArgs(['--once']).opts.once, true);
  assert.equal(parseArgs(['--interval', '15']).opts.interval, 15);
  assert.equal(parseArgs(['-n', '5']).opts.interval, 5);
  assert.equal(parseArgs(['--interval=90']).opts.interval, 90);
  assert.match(parseArgs(['--interval', '0']).error, /whole number/);
  assert.match(parseArgs(['--interval', '99999']).error, /whole number/);
  assert.match(parseArgs(['--interval']).error, /whole number/);
});

test('--no-color and --color force the colour flag', () => {
  assert.equal(parseArgs([]).opts.color, null);
  assert.equal(parseArgs(['--no-color']).opts.color, false);
  assert.equal(parseArgs(['--no-colour']).opts.color, false);
  assert.equal(parseArgs(['--color']).opts.color, true);
});

test('shouldWatch is on for a TTY text run and off for pipes, json, and --once', () => {
  const base = parseArgs([]).opts;
  assert.equal(shouldWatch(base, { isTTY: true }), true);
  assert.equal(shouldWatch(base, { isTTY: false }), false);
  assert.equal(shouldWatch(parseArgs(['--once']).opts, { isTTY: true }), false);
  assert.equal(shouldWatch(parseArgs(['--json']).opts, { isTTY: true }), false);
});

test('parseKey recognises quit, refresh, and scroll bindings', () => {
  assert.equal(parseKey('q').kind, 'quit');
  assert.equal(parseKey('\x03').kind, 'quit');
  assert.equal(parseKey('r').kind, 'refresh');
  assert.equal(parseKey(' ').kind, 'refresh');
  assert.deepEqual(parseKey('j'), { kind: 'scroll', delta: 1, n: 1 });
  assert.deepEqual(parseKey('k'), { kind: 'scroll', delta: -1, n: 1 });
  assert.equal(parseKey('g').to, 'home');
  assert.equal(parseKey('G').to, 'end');
  assert.deepEqual(parseKey('\x1b[A'), { kind: 'scroll', delta: -1, n: 3 });
  assert.deepEqual(parseKey('\x1b[B'), { kind: 'scroll', delta: 1, n: 3 });
  assert.equal(parseKey('\x1b[5~').to, 'pageUp');
  assert.equal(parseKey('\x1b[6~').to, 'pageDown');
  assert.equal(parseKey('\x04').to, 'halfDown'); // Ctrl+D
  assert.equal(parseKey('\x15').to, 'halfUp'); // Ctrl+U
  assert.equal(parseKey('\x1b').kind, 'incomplete');
  // SGR mouse wheel: button 64 up, 65 down.
  const wheelUp = '\x1b[<64;1;1M';
  const wheelDown = '\x1b[<65;1;1M';
  assert.deepEqual(parseKey(wheelUp), { kind: 'scroll', delta: -3, n: wheelUp.length });
  assert.deepEqual(parseKey(wheelDown), { kind: 'scroll', delta: 3, n: wheelDown.length });
});

test('help and version short-circuit', () => {
  assert.equal(parseArgs(['-h']).opts.help, true);
  assert.equal(parseArgs(['--help']).opts.help, true);
  assert.equal(parseArgs(['-V']).opts.version, true);
});

test('bar fills proportionally and clamps out-of-range input', () => {
  assert.equal(bar(0, 10), '[----------]');
  assert.equal(bar(50, 10), '[#####-----]');
  assert.equal(bar(100, 10), '[##########]');
  assert.equal(bar(150, 10), '[##########]');
  assert.equal(bar(-5, 10), '[----------]');
  assert.equal(bar(null, 10), '[----------]');
});

test('percent floors and right-aligns so meters stay in a column', () => {
  assert.equal(percent(5), '  5%');
  assert.equal(percent(99.9), ' 99%');
  assert.equal(percent(100), '100%');
});

test('resetTime shows only the clock time for the same day and adds a weekday later', () => {
  const now = new Date('2030-01-02T01:00:00Z');
  assert.match(resetTime('2030-01-02T06:00:00Z', now), /^\d{2}:\d{2}$/);
  assert.match(resetTime('2030-01-04T06:00:00Z', now), /^\w+ \d{2}:\d{2}$/);
  assert.equal(resetTime(null, now), null);
  assert.equal(resetTime('not a date', now), null);
});

test('bytes and duration render compactly', () => {
  assert.equal(bytes(0), '0B');
  assert.equal(bytes(1536), '1.5K');
  assert.equal(bytes(5 * 1024 ** 3), '5.0G');
  assert.equal(bytes(null), '—');
  assert.equal(duration(90), '1m');
  assert.equal(duration(3660), '1h 1m');
  assert.equal(duration(90000), '1d 1h');
});

test('tildify keeps output free of absolute home paths', () => {
  assert.equal(tildify('/home/dev/.claude', '/home/dev'), '~/.claude');
  assert.equal(tildify('/home/dev', '/home/dev'), '~');
  assert.equal(tildify('/opt/other', '/home/dev'), '/opt/other');
});

test('withTimeout resolves the fallback rather than hanging', async () => {
  const never = new Promise(() => {});
  assert.equal(await withTimeout(never, 5, () => 'fallback'), 'fallback');
});

test('withTimeout turns a rejection into the fallback, passing the error through', async () => {
  const boom = Promise.reject(new Error('boom'));
  assert.equal(await withTimeout(boom, 1000, (e) => errMessage(e)), 'boom');
});

test('errMessage never stringifies an arbitrary object', () => {
  assert.equal(errMessage(new Error('plain')), 'plain');
  assert.equal(errMessage('text'), 'text');
  assert.equal(errMessage({ token: 'secret' }), 'unknown error');
  assert.equal(errMessage(null), 'unknown error');
});


// --- Closing: quit must not wait for an in-flight tick -------------------------------

test('waitForAbort resolves true when the signal aborts before the jobs settle', async () => {
  const slow = new Promise((resolve) => setTimeout(resolve, 3000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100);
  const started = Date.now();
  const aborted = await waitForAbort([slow], controller.signal);
  clearTimeout(timer);
  const elapsed = Date.now() - started;

  assert.equal(aborted, true, 'jobs were still running — the abort must win');
  assert.ok(elapsed < 500, `must resolve on abort, not when the 3s job settles (took ${elapsed}ms)`);
});

test('waitForAbort resolves false when the jobs settle first', async () => {
  const controller = new AbortController();
  const aborted = await waitForAbort([Promise.resolve(1), Promise.resolve(2)], controller.signal);
  assert.equal(aborted, false);
});

test('collectAll returns the seed immediately when quit is already in flight', async () => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'hud-abort-'));
  const env = {
    HOME: sandbox,
    PATH: path.join(sandbox, 'bin'),
    XDG_CACHE_HOME: path.join(sandbox, 'cache'),
  };
  const { opts } = parseArgs([]);
  const controller = new AbortController();
  controller.abort();

  const started = Date.now();
  const results = await collectAll(opts, { home: sandbox, env, signal: controller.signal });
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 500, `must not wait for any job (took ${elapsed}ms)`);
  assert.equal(results.github.loading, true);
  assert.equal(results.claude.loading, true);
  assert.ok(
    !['claude', 'codex', 'grok', 'github'].some(
      (name) => existsSync(path.join(sandbox, 'cache', `${name}.json`)),
    ),
    'aborted collect must not have persisted network section caches',
  );
});

test('q quits promptly and still restores the terminal', async () => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'hud-quit-'));
  const env = {
    HOME: sandbox,
    PATH: path.join(sandbox, 'bin'),
    XDG_CACHE_HOME: path.join(sandbox, 'cache'),
  };

  const chunks = [];
  let onKey = null;
  const stdout = { isTTY: true, columns: 100, rows: 40, write: (s) => chunks.push(s) };
  const stdin = {
    isTTY: true,
    resume() {},
    pause() {},
    setRawMode() {},
    on(ev, fn) {
      if (ev === 'data') onKey = fn;
    },
    off() {},
  };

  const started = Date.now();
  const codePromise = main(['--interval', '30'], { home: sandbox, env, stdout, stdin });
  // Wait for the first frame to land, so the quit falls inside the sleep (or a slow tick).
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && !chunks.join('').includes('Claude')) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  onKey('q');
  const code = await codePromise;
  const elapsed = Date.now() - started;

  assert.ok(Number.isInteger(code));
  // Quit must land well inside the 30s redraw wait, whatever the tick state.
  assert.ok(elapsed < 5000, `quit took ${elapsed}ms`);
  assert.ok(
    chunks.join('').includes('Claude'),
    'first frame should have painted before quit',
  );
  // The terminal restore is the last thing written — no frame may repaint after leaving
  // the alt buffer, even if a job settles in the background afterward.
  assert.ok(
    chunks.join('').endsWith('\x1b[?25h\x1b[?1049l\x1b[?1000l\x1b[?1006l'),
    'expected the leave/mouse-off sequences last',
  );
});
