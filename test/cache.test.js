import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clearCooldown,
  COOLDOWN_BACKOFF_MS,
  noteCooldown,
  readCooldown,
  readSectionCache,
  TTL_MS,
  writeSectionCache,
} from '../src/cache.js';

function memoryIo() {
  const files = new Map();
  return {
    files,
    readFile(p) {
      if (!files.has(p)) {
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      }
      return files.get(p);
    },
    writeFile(p, s) {
      files.set(p, s);
    },
    mkdirp() {},
  };
}

test('write then read returns a fresh hit inside the TTL', () => {
  const io = memoryIo();
  const home = '/home/dev';
  const now = 1_000_000;
  const data = { days: 7, commits: 3, login: 'example-user' };
  assert.equal(writeSectionCache('github', data, { home, env: {}, now, io }), true);
  const hit = readSectionCache('github', { home, env: {}, now: now + 1000, io });
  assert.equal(hit.fresh, true);
  assert.deepEqual(hit.data, data);
});

test('entries older than TTL are stale but still served within STALE_MS', () => {
  const io = memoryIo();
  const home = '/home/dev';
  const now = 1_000_000;
  writeSectionCache('claude', { profiles: [] }, { home, env: {}, now, io });
  const hit = readSectionCache('claude', {
    home,
    env: {},
    now: now + TTL_MS.claude + 1000,
    io,
  });
  assert.equal(hit.fresh, false);
  assert.ok(hit.data);
});

test('refuses to cache payloads that still carry credentials or raw', () => {
  const io = memoryIo();
  const home = '/home/dev';
  assert.equal(
    writeSectionCache('grok', { accounts: [{ accessToken: 'nope' }] }, { home, env: {}, io }),
    false,
  );
  assert.equal(writeSectionCache('claude', { profiles: [{ raw: { x: 1 } }] }, { home, env: {}, io }), false);
  assert.equal(io.files.size, 0);
});

test('cooldown walks the backoff ladder and expires', () => {
  const io = memoryIo();
  // memoryIo needs unlink
  io.unlink = (p) => io.files.delete(p);
  const home = '/home/dev';
  const env = {};
  const t0 = 1_000_000;
  const a = noteCooldown('claude-usage', { home, env, now: t0, io });
  assert.equal(a.delayMs, COOLDOWN_BACKOFF_MS[0]);
  assert.equal(readCooldown('claude-usage', { home, env, now: t0 + 1000, io }).until, a.until);
  assert.equal(readCooldown('claude-usage', { home, env, now: a.until + 1, io }), null);

  const b = noteCooldown('claude-usage', { home, env, now: t0, io });
  assert.equal(b.delayMs, COOLDOWN_BACKOFF_MS[1]);

  const c = noteCooldown('claude-usage', { home, env, now: t0, retryAfterSec: 45, io });
  assert.equal(c.delayMs, 45_000);

  clearCooldown('claude-usage', { home, env, io });
  assert.equal(readCooldown('claude-usage', { home, env, now: t0, io }), null);
});
