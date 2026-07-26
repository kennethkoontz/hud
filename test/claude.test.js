import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { candidateServices, keychainAccount, serviceForConfigDirString, standardConfigDir } from '../src/claude/keychain.js';
import { dedupeByAccount, discoverConfigDirs, readIdentity } from '../src/claude/profiles.js';
import { fetchUsage, parseRetryAfter, parseUsage, planLabel, rateLimitMessage } from '../src/claude/usage.js';
import { claudeOk, collectClaude, formatClaude } from '../src/sections/claude.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const USAGE = JSON.parse(readFileSync(path.join(here, 'fixtures', 'usage.json'), 'utf8'));

const HOME = '/home/dev';

test('keychain service name matches the CLI derivation', () => {
  const dir = '/home/dev/.claude-work';
  const expected = `Claude Code-credentials-${crypto.createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;
  assert.equal(serviceForConfigDirString(dir), expected);
});

test('the standard config dir also offers the unsuffixed service name, first', () => {
  const standard = standardConfigDir(HOME);
  const names = candidateServices(standard, { home: HOME, isDefaultDir: true });
  assert.equal(names[0], 'Claude Code-credentials');
  assert.ok(names.includes(serviceForConfigDirString(standard)));
});

test('a non-default dir gets both the absolute and the tilde spelling, never the bare name', () => {
  const names = candidateServices('/home/dev/.claude-work', { home: HOME, isDefaultDir: false });
  assert.ok(!names.includes('Claude Code-credentials'));
  assert.deepEqual(names, [
    serviceForConfigDirString('/home/dev/.claude-work'),
    serviceForConfigDirString('~/.claude-work'),
  ]);
});

test('keychain account falls back when the username is unusable', () => {
  assert.equal(keychainAccount({ USER: 'dev.user-1' }, () => ({ username: 'x' })), 'dev.user-1');
  assert.equal(keychainAccount({ USER: 'bad name/with slash' }, () => ({ username: 'x' })), 'claude-code-user');
  assert.equal(keychainAccount({}, () => ({ username: 'fromuserinfo' })), 'fromuserinfo');
  assert.equal(
    keychainAccount({}, () => {
      throw new Error('no user');
    }),
    'claude-code-user',
  );
});

function fakeIo({ dirs = [], files = {}, mtimes = {} } = {}) {
  const dirSet = new Set(dirs);
  return {
    exists: (p) => dirSet.has(p) || p in files,
    isDir: (p) => dirSet.has(p),
    readDir: (p) =>
      dirs
        .filter((d) => path.dirname(d) === p)
        .map((d) => ({ name: path.basename(d), isDirectory: () => true })),
    readJson: (p) => files[p] ?? null,
    mtime: (p) => mtimes[p] ?? 0,
  };
}

test('discovery finds the standard dir and marker-bearing siblings, and skips bare ones', () => {
  const io = fakeIo({
    dirs: [`${HOME}/.claude`, `${HOME}/.claude-work`, `${HOME}/.claude-empty`, `${HOME}/.other`],
    files: {
      [`${HOME}/.claude/settings.json`]: {},
      [`${HOME}/.claude-work/.claude.json`]: {},
    },
  });
  const dirs = discoverConfigDirs({ home: HOME, env: {}, io }).map((d) => d.dir);
  assert.deepEqual(dirs.sort(), [`${HOME}/.claude`, `${HOME}/.claude-work`]);
});

test('an explicit override is included even without config markers', () => {
  const io = fakeIo({ dirs: [`${HOME}/.claude`, '/elsewhere/cfg'], files: { [`${HOME}/.claude/settings.json`]: {} } });
  const dirs = discoverConfigDirs({ home: HOME, env: {}, extraDirs: ['/elsewhere/cfg'], io }).map((d) => d.dir);
  assert.ok(dirs.includes('/elsewhere/cfg'));
});

test('the standard dir reads its identity from ~/.claude.json, others from inside the dir', () => {
  const io = fakeIo({
    dirs: [`${HOME}/.claude`, `${HOME}/.claude-work`],
    files: {
      [`${HOME}/.claude.json`]: { oauthAccount: { emailAddress: 'a@example.com', accountUuid: 'uuid-a' } },
      [`${HOME}/.claude-work/.claude.json`]: { oauthAccount: { emailAddress: 'b@example.com', accountUuid: 'uuid-b' } },
    },
  });
  assert.equal(readIdentity({ dir: `${HOME}/.claude`, isStandard: true }, { home: HOME, io }).email, 'a@example.com');
  assert.equal(readIdentity({ dir: `${HOME}/.claude-work`, isStandard: false }, { home: HOME, io }).email, 'b@example.com');
});

test('missing identity file degrades to nulls rather than throwing', () => {
  const io = fakeIo({ dirs: [`${HOME}/.claude-work`] });
  const id = readIdentity({ dir: `${HOME}/.claude-work`, isStandard: false }, { home: HOME, io });
  assert.equal(id.email, null);
  assert.equal(id.accountUuid, null);
});

test('dedupe keeps one profile per account and prefers the standard dir', () => {
  const winners = dedupeByAccount([
    { dir: `${HOME}/.claude-old`, isStandard: false, accountUuid: 'uuid-a', profileFetchedAt: 500, identityFileMtime: 1 },
    { dir: `${HOME}/.claude`, isStandard: true, accountUuid: 'uuid-a', profileFetchedAt: 100, identityFileMtime: 1 },
    { dir: `${HOME}/.claude-work`, isStandard: false, accountUuid: 'uuid-b', profileFetchedAt: 900, identityFileMtime: 1 },
  ]);
  assert.equal(winners.length, 2);
  const a = winners.find((w) => w.accountUuid === 'uuid-a');
  assert.equal(a.dir, `${HOME}/.claude`);
  assert.equal(a.duplicatesHidden, 1);
  assert.equal(winners.find((w) => w.accountUuid === 'uuid-b').duplicatesHidden, 0);
});

test('dedupe falls back to newest profile data when neither dir is standard', () => {
  const winners = dedupeByAccount([
    { dir: `${HOME}/.claude-a`, isStandard: false, accountUuid: 'u', profileFetchedAt: 1, identityFileMtime: 1 },
    { dir: `${HOME}/.claude-b`, isStandard: false, accountUuid: 'u', profileFetchedAt: 99, identityFileMtime: 1 },
  ]);
  assert.equal(winners[0].dir, `${HOME}/.claude-b`);
});

test('parseUsage keeps labelled windows, scoped weekly limits, and extra usage', () => {
  const { windows, extraUsage } = parseUsage(USAGE);
  assert.deepEqual(
    windows.map((w) => [w.label, w.percent]),
    [
      ['Current session', 12],
      ['Current week (all models)', 43],
      ['Current week (Sonnet only)', 7],
      ['Current week (ExampleModel)', 3],
    ],
  );
  assert.equal(extraUsage.enabled, true);
  assert.equal(extraUsage.usedCredits, 1250);
});

test('parseUsage drops windows with a null utilization instead of showing 0%', () => {
  const { windows } = parseUsage({
    five_hour: { utilization: null, resets_at: '2030-01-01T00:00:00Z' },
    seven_day: { utilization: 0, resets_at: '2030-01-01T00:00:00Z' },
  });
  assert.deepEqual(windows.map((w) => w.key), ['seven_day']);
});

test('parseUsage survives an empty or malformed payload', () => {
  assert.deepEqual(parseUsage(null), { windows: [], extraUsage: null });
  assert.deepEqual(parseUsage({}).windows, []);
});

test('planLabel maps subscription types the way the CLI does', () => {
  assert.equal(planLabel('max'), 'Claude Max');
  assert.equal(planLabel('team'), 'Claude Team');
  assert.equal(planLabel('pro'), 'Claude Pro');
  assert.equal(planLabel('enterprise'), 'Claude Enterprise');
  assert.equal(planLabel(null), 'Claude API');
});

test('fetchUsage turns auth failures into an actionable message', async () => {
  await assert.rejects(
    () => fetchUsage('t', { request: async () => ({ status: 401, json: null }) }),
    /re-authenticate/,
  );
  await assert.rejects(() => fetchUsage('t', { request: async () => ({ status: 500, json: null }) }), /HTTP 500/);
  await assert.rejects(
    () => fetchUsage('t', { request: async () => ({ status: 429, json: null, headers: { 'retry-after': '0' } }) }),
    (err) => {
      assert.match(err.message, /rate limited by Anthropic/);
      assert.equal(err.code, 'RATE_LIMIT');
      assert.equal(err.retryAfterSec, null); // 0 is unusable
      return true;
    },
  );
  await assert.rejects(
    () => fetchUsage('t', { request: async () => ({ status: 429, json: null, headers: { 'retry-after': '90' } }) }),
    (err) => {
      assert.equal(err.retryAfterSec, 90);
      return true;
    },
  );
});

test('parseRetryAfter accepts delta-seconds and ignores zero', () => {
  assert.equal(parseRetryAfter({ 'retry-after': '0' }), null);
  assert.equal(parseRetryAfter({ 'retry-after': '42' }), 42);
  assert.equal(parseRetryAfter(null), null);
});

test('rateLimitMessage includes the next-try clock time', () => {
  const now = Date.parse('2030-01-02T12:00:00Z');
  const until = now + 90_000;
  const msg = rateLimitMessage(until, now);
  assert.match(msg, /rate limited by Anthropic/);
  assert.match(msg, /next try/);
  assert.match(msg, /in 2m/);
});

test('fetchUsage sends the OAuth bearer and beta header, and never leaks the token elsewhere', async () => {
  let seen;
  await fetchUsage('secret-token', {
    request: async (url, opts) => {
      seen = { url, opts };
      return { status: 200, json: USAGE };
    },
  });
  assert.equal(seen.url, 'https://api.anthropic.com/api/oauth/usage');
  assert.equal(seen.opts.headers.Authorization, 'Bearer secret-token');
  assert.equal(seen.opts.headers['anthropic-beta'], 'oauth-2025-04-20');
  assert.equal(seen.opts.method, 'GET');
});

/** Keychain stub: `security find-generic-password` with and without `-w`. */
function fakeSecurity(byService) {
  return async (_cmd, args) => {
    const service = args[args.indexOf('-s') + 1];
    const entry = byService[service];
    if (!entry) return { ok: false, code: 44, reason: 'exit 44', stdout: '', stderr: '' };
    if (!args.includes('-w')) return { ok: true, code: 0, reason: null, stdout: '', stderr: '' };
    return { ok: true, code: 0, reason: null, stdout: JSON.stringify(entry), stderr: '' };
  };
}

const TWO_PROFILE_IO = fakeIo({
  dirs: [`${HOME}/.claude`, `${HOME}/.claude-work`],
  files: {
    [`${HOME}/.claude.json`]: { oauthAccount: { emailAddress: 'personal@example.com', accountUuid: 'uuid-a' } },
    [`${HOME}/.claude-work/.claude.json`]: { oauthAccount: { emailAddress: 'work@example.com', accountUuid: 'uuid-b' } },
    [`${HOME}/.claude/settings.json`]: {},
  },
});

test('one account failing does not stop the other reporting', async () => {
  const workService = serviceForConfigDirString(`${HOME}/.claude-work`);
  const section = await collectClaude({
    home: HOME,
    env: { USER: 'dev' },
    io: TWO_PROFILE_IO,
    exec: fakeSecurity({
      'Claude Code-credentials': {
        claudeAiOauth: { accessToken: 'tok', expiresAt: 4102444800000, subscriptionType: 'max' },
      },
      [workService]: {
        claudeAiOauth: { accessToken: 'tok2', expiresAt: 1000, subscriptionType: 'team' },
      },
    }),
    fetch: async () => USAGE,
    now: () => 2000,
  });

  const personal = section.profiles.find((p) => p.email === 'personal@example.com');
  const work = section.profiles.find((p) => p.email === 'work@example.com');
  assert.equal(personal.error, null);
  assert.equal(personal.plan, 'Claude Max');
  assert.equal(personal.windows.length, 4);
  assert.match(work.error, /login expired/);
  assert.equal(work.plan, 'Claude Team', 'an expired profile still shows which plan it is');
  assert.ok(claudeOk(section), 'the section is usable because one account reported');
});

test('an expired token is never sent to the API', async () => {
  let called = false;
  await collectClaude({
    home: HOME,
    env: { USER: 'dev' },
    io: fakeIo({
      dirs: [`${HOME}/.claude`],
      files: { [`${HOME}/.claude/settings.json`]: {}, [`${HOME}/.claude.json`]: { oauthAccount: { accountUuid: 'u' } } },
    }),
    exec: fakeSecurity({
      'Claude Code-credentials': { claudeAiOauth: { accessToken: 'tok', expiresAt: 1, subscriptionType: 'pro' } },
    }),
    fetch: async () => {
      called = true;
      return USAGE;
    },
    now: () => 99999,
  });
  assert.equal(called, false);
});

test('a profile with no matching keychain entry says so and is not usable', async () => {
  const section = await collectClaude({
    home: HOME,
    env: { USER: 'dev' },
    io: fakeIo({ dirs: [`${HOME}/.claude`], files: { [`${HOME}/.claude/settings.json`]: {} } }),
    exec: fakeSecurity({}),
    fetch: async () => USAGE,
  });
  assert.match(section.profiles[0].error, /no Claude Code credentials/);
  assert.equal(claudeOk(section), false);
});

test('no config dir at all is a section-level error, not a crash', async () => {
  const section = await collectClaude({ home: HOME, env: {}, io: fakeIo({}), exec: fakeSecurity({}) });
  assert.match(section.error, /no Claude Code config directory/);
  assert.equal(claudeOk(section), false);
});

test('formatClaude renders a bar, a percent and a reset time per window', () => {
  const text = formatClaude(
    {
      profiles: [
        {
          displayDir: '~/.claude',
          email: 'personal@example.com',
          plan: 'Claude Max',
          duplicatesHidden: 2,
          windows: [{ key: 'five_hour', label: 'Current session', percent: 50, resetsAt: '2030-01-02T06:00:00Z' }],
          extraUsage: null,
          error: null,
        },
      ],
    },
    { now: new Date('2030-01-02T01:00:00Z') },
  ).join('\n');

  assert.match(text, /personal@example\.com — Claude Max {2}\(~\/\.claude, \+2 duplicate profiles\)/);
  assert.match(text, /Current session {2}\[#{10}-{10}\] {2}50% {2}resets /);
});

test('formatClaude prints the per-profile reason instead of empty bars', () => {
  const text = formatClaude({
    profiles: [
      { displayDir: '~/.claude-work', email: 'work@example.com', plan: 'Claude Team', duplicatesHidden: 0, windows: [], extraUsage: null, error: 'login expired — re-authenticate' },
    ],
  }).join('\n');
  assert.match(text, /login expired/);
  assert.doesNotMatch(text, /\[-+\]/);
});
