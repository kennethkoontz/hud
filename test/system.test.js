import assert from 'node:assert/strict';
import test from 'node:test';

import { parseBattery, parseDf, parseThermal, parseVmStat } from '../src/system/live.js';
import { classify, parsePs, summarise } from '../src/system/processes.js';
import { DEFAULT_TTL_MS, PARTIAL_TTL_MS, cacheFile, isFresh, isPartial, mergeStale, parseDu } from '../src/system/disk.js';
import { formatSystem, systemOk } from '../src/sections/system.js';
import { BATT_CHARGING, BATT_DISCHARGING, DF, DU, PS, THERM_LIMITED, THERM_NOMINAL, VM_STAT } from './fixtures/macos.js';

test('parseDf reads the mount point, free space and capacity', () => {
  const d = parseDf(DF);
  assert.equal(d.mountedOn, '/System/Volumes/Data');
  assert.equal(d.percentUsed, 96);
  assert.equal(d.freeBytes, 39412444 * 1024);
});

test('parseDf returns null for unusable output', () => {
  assert.equal(parseDf(''), null);
  assert.equal(parseDf('Filesystem 1024-blocks\n'), null);
});

test('parseBattery reads percent, state and time remaining for both power sources', () => {
  const charging = parseBattery(BATT_CHARGING);
  assert.deepEqual(
    { p: charging.percent, s: charging.state, t: charging.timeRemaining, ac: charging.onAcPower },
    { p: 63, s: 'charging', t: '1:07', ac: true },
  );
  const discharging = parseBattery(BATT_DISCHARGING);
  assert.equal(discharging.state, 'discharging');
  assert.equal(discharging.onAcPower, false);
});

test('parseBattery returns null on a desktop with no battery', () => {
  assert.equal(parseBattery('Now drawing from ‘AC Power’\n'), null);
});

test('parseVmStat counts active, wired and compressed pages as used', () => {
  const m = parseVmStat(VM_STAT);
  assert.equal(m.usedBytes, (200000 + 50000 + 25000) * 16384);
  assert.equal(m.compressedBytes, 25000 * 16384);
  assert.equal(m.freeBytes, (100000 + 5000) * 16384);
});

test('parseThermal distinguishes nominal from a throttled CPU', () => {
  assert.equal(parseThermal(THERM_NOMINAL), 'nominal');
  assert.equal(parseThermal(THERM_LIMITED), 'CPU speed limit 75%');
});

test('parsePs skips non-process lines and splits the fixed columns', () => {
  const procs = parsePs(PS);
  assert.equal(procs.length, 5);
  assert.deepEqual(
    procs.map((p) => p.name),
    ['example', '1.0.0', 'node', 'com.docker.backend', 'bun'],
  );
  assert.equal(procs[1].cpu, 35.5);
  assert.equal(procs[1].rssBytes, 590000 * 1024);
});

test('classify recognises the dev families and leaves everything else alone', () => {
  const procs = parsePs(PS);
  assert.deepEqual(
    procs.map(classify),
    [null, 'claude', 'node', 'docker', 'node'],
  );
});

test('summarise aggregates families and ranks the top processes', () => {
  const s = summarise(parsePs(PS), { top: 2 });
  assert.equal(s.total, 5);
  const node = s.families.find((f) => f.key === 'node');
  assert.equal(node.count, 2);
  assert.equal(node.rssBytes, (120000 + 40000) * 1024);
  assert.deepEqual(s.topByCpu.map((p) => p.pid), [777, 778]);
  assert.deepEqual(s.topByMemory.map((p) => p.pid), [777, 778]);
});

test('summarise on an empty process list does not throw', () => {
  const s = summarise([]);
  assert.deepEqual(s.families, []);
  assert.deepEqual(s.topByCpu, []);
});

test('parseDu converts 1K blocks to bytes, keyed by path', () => {
  assert.deepEqual(parseDu(DU), {
    '/home/dev/.claude': 2048 * 1024,
    '/home/dev/Library/Caches': 1024000 * 1024,
  });
});

test('cache freshness respects the TTL and rejects a missing cache', () => {
  assert.equal(isFresh(null), false);
  assert.equal(isFresh({}, { now: 1000 }), false);
  assert.equal(isFresh({ savedAt: 1000 }, { ttlMs: 500, now: 1200 }), true);
  assert.equal(isFresh({ savedAt: 1000 }, { ttlMs: 500, now: 9000 }), false);
});

test('a survey that left targets unmeasured is retried sooner than a complete one', () => {
  // A cold `du` that times out writes bytes:null, and a cold cache has no earlier figure
  // for mergeStale to restore. Trusting that for the full TTL froze "not measured" over
  // the two biggest targets — the ones the survey exists to report.
  const partial = { savedAt: 1000, targets: [{ label: 'big', bytes: null }, { label: 'small', bytes: 10 }] };
  const complete = { savedAt: 1000, targets: [{ label: 'big', bytes: 99 }, { label: 'small', bytes: 10 }] };
  const opts = { ttlMs: 60_000, partialTtlMs: 5_000 };

  assert.equal(isPartial(partial), true);
  assert.equal(isPartial(complete), false);
  assert.equal(isFresh(partial, { ...opts, now: 3_000 }), true, 'still fresh inside the short window');
  assert.equal(isFresh(partial, { ...opts, now: 30_000 }), false, 'stale well before the full TTL');
  assert.equal(isFresh(complete, { ...opts, now: 30_000 }), true, 'a complete survey keeps the full TTL');
  // The short window can only shorten, never extend, the caller's TTL.
  assert.equal(isFresh(partial, { ttlMs: 1_000, partialTtlMs: 60_000, now: 3_000 }), false);
  assert.ok(PARTIAL_TTL_MS < DEFAULT_TTL_MS);
});

test('the cache lives under the tool’s own directory and honours XDG_CACHE_HOME', () => {
  assert.equal(cacheFile('/home/dev', {}), '/home/dev/.cache/hud/disk.json');
  assert.equal(cacheFile('/home/dev', { XDG_CACHE_HOME: '/tmp/c' }), '/tmp/c/hud/disk.json');
  assert.ok(DEFAULT_TTL_MS > 0);
});

test('a timed-out target keeps the previous number instead of caching the failure', () => {
  const merged = mergeStale(
    [
      { label: 'big', bytes: null, note: 'not measured (timed out)' },
      { label: 'small', bytes: 100, note: null },
    ],
    [
      { label: 'big', bytes: 47000, note: null },
      { label: 'small', bytes: 90, note: null },
    ],
  );
  assert.equal(merged[0].bytes, 47000);
  assert.match(merged[0].note, /previous measurement/);
  assert.equal(merged[1].bytes, 100, 'a fresh measurement is never replaced by an old one');
});

test('a target with no previous measurement stays unmeasured rather than inventing a number', () => {
  const merged = mergeStale([{ label: 'new', bytes: null, note: 'not measured (timed out)' }], []);
  assert.equal(merged[0].bytes, null);
  assert.match(merged[0].note, /not measured/);
});

const SECTION = {
  live: {
    platform: 'darwin',
    loadAverage: [1.2, 1.1, 1],
    cpus: 10,
    uptimeSeconds: 90000,
    memory: { totalBytes: 32 * 1024 ** 3, usedBytes: 16 * 1024 ** 3, freePercent: 50, compressedBytes: 0 },
    disk: parseDf(DF),
    battery: parseBattery(BATT_CHARGING),
    thermal: 'nominal',
  },
  processes: summarise(parsePs(PS)),
  disk: {
    cached: true,
    savedAt: Date.now(),
    targets: [
      { label: '~/Library/Caches', bytes: 1024 ** 3, note: null },
      { label: 'node_modules under ~/workspace', bytes: null, note: 'not measured (timed out)' },
    ],
  },
};

test('formatSystem renders all three parts', () => {
  const text = formatSystem(SECTION, { home: '/home/dev' }).join('\n');
  assert.match(text, /Load {5}1\.2 {2}1\.1 {2}1/);
  assert.match(text, /Disk {5}37\.6G free on \/System\/Volumes\/Data \(96% used\)/);
  assert.match(text, /Battery {2}63% charging, 1:07 left/);
  assert.match(text, /Uptime {3}1d 1h/);
  assert.match(text, /Dev processes/);
  assert.match(text, /Disk usage \(cached/);
  assert.ok(systemOk(SECTION));
});

test('an unmeasurable disk target prints its reason rather than a fake number', () => {
  const text = formatSystem(SECTION, { home: '/home/dev' }).join('\n');
  assert.match(text, /node_modules under ~\/workspace {2}not measured \(timed out\)/);
  assert.doesNotMatch(text, /node_modules under ~\/workspace\s+0B/);
});

test('a non-macOS platform says what it cannot read instead of failing', () => {
  const text = formatSystem(
    { ...SECTION, live: { ...SECTION.live, platform: 'linux', disk: null, battery: null, thermal: null } },
    { home: '/home/dev' },
  ).join('\n');
  assert.match(text, /not macOS/);
  assert.match(text, /Memory/);
});

test('a failed process listing does not take the section down', () => {
  const text = formatSystem({ ...SECTION, processes: { error: 'process list unavailable (timed out)' } }, { home: '/home/dev' }).join('\n');
  assert.match(text, /Processes — process list unavailable/);
  assert.match(text, /Disk usage/);
});
