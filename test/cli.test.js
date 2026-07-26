import assert from 'node:assert/strict';
import test from 'node:test';

import { parseArgs } from '../src/cli.js';
import { bar, bytes, duration, percent, resetTime, tildify } from '../src/render.js';
import { errMessage, withTimeout } from '../src/util.js';

test('bare invocation runs every section', () => {
  const { opts } = parseArgs([]);
  assert.equal(opts.section, null);
  assert.equal(opts.json, false);
  assert.equal(opts.days, 7);
});

test('each section can be selected on its own', () => {
  for (const s of ['claude', 'github', 'system']) {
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
