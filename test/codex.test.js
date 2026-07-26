import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { codexHome, readCodexCredentials } from '../src/codex/auth.js';
import { USAGE_URL, fetchUsage, parseUsage, planLabel } from '../src/codex/usage.js';
import { collectCodex, formatCodex, codexJson, codexOk } from '../src/sections/codex.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const USAGE = JSON.parse(readFileSync(path.join(here, 'fixtures', 'codex-usage.json'), 'utf8'));
const HOME = '/home/dev';

function memoryIo(files) {
  return {
    exists: (p) => Object.prototype.hasOwnProperty.call(files, p),
    readFile: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
  };
}

test('codexHome defaults to ~/.codex and honours CODEX_HOME', () => {
  assert.equal(codexHome({ home: HOME, env: {} }), '/home/dev/.codex');
  assert.equal(codexHome({ home: HOME, env: { CODEX_HOME: '/opt/codex' } }), '/opt/codex');
});

test('readCodexCredentials loads ChatGPT tokens and rejects API-key-only auth', () => {
  const authPath = '/home/dev/.codex/auth.json';
  const io = memoryIo({
    [authPath]: JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        access_token: 'test-access-token',
        account_id: 'acct-1',
        refresh_token: 'refresh',
      },
    }),
  });
  const { credentials, error } = readCodexCredentials({ home: HOME, env: {}, io });
  assert.equal(error, null);
  assert.equal(credentials.accessToken, 'test-access-token');
  assert.equal(credentials.accountId, 'acct-1');

  const apiOnly = memoryIo({
    [authPath]: JSON.stringify({ auth_mode: 'api_key', OPENAI_API_KEY: 'sk-test', tokens: null }),
  });
  const r = readCodexCredentials({ home: HOME, env: {}, io: apiOnly });
  assert.match(r.error, /API key/);
});

test('parseUsage maps primary/secondary windows and plan label', () => {
  const r = parseUsage(USAGE);
  assert.equal(r.email, 'you@example.com');
  assert.equal(r.plan, 'ChatGPT Plus');
  assert.equal(r.windows.length, 2);
  assert.equal(r.windows[0].label, 'Current week');
  assert.equal(r.windows[0].percent, 37);
  assert.equal(r.windows[0].resetsAt, new Date(1893456000 * 1000).toISOString());
  assert.equal(r.windows[1].label, 'Secondary window');
  assert.equal(r.windows[1].percent, 12);
  assert.equal(planLabel('pro'), 'ChatGPT Pro');
});

test('parseUsage survives empty payloads', () => {
  assert.deepEqual(parseUsage(null).windows, []);
  assert.deepEqual(parseUsage({}).windows, []);
});

test('fetchUsage sends bearer (+ account id) and never puts the token on errors', async () => {
  let saw = null;
  const request = async (url, opts) => {
    saw = { url, headers: opts.headers };
    return { status: 200, json: USAGE, raw: '{}' };
  };
  await fetchUsage('secret-token', { accountId: 'acct', request });
  assert.equal(saw.url, USAGE_URL);
  assert.equal(saw.headers.Authorization, 'Bearer secret-token');
  assert.equal(saw.headers['ChatGPT-Account-Id'], 'acct');

  await assert.rejects(
    () => fetchUsage('secret-token', { request: async () => ({ status: 401, json: null }) }),
    (err) => {
      assert.match(err.message, /codex login/);
      assert.equal(JSON.stringify(err).includes('secret-token'), false);
      return true;
    },
  );
});

test('collectCodex returns live windows and strips the token from the result', async () => {
  const authPath = '/home/dev/.codex/auth.json';
  const io = memoryIo({
    [authPath]: JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: 'tok', account_id: 'a1' },
    }),
  });
  const section = await collectCodex({
    home: HOME,
    env: {},
    io,
    fetch: async () => USAGE,
  });
  assert.equal(section.error, null);
  assert.equal(section.email, 'you@example.com');
  assert.equal(section.windows[0].percent, 37);
  assert.equal(codexOk(section), true);
  assert.equal(JSON.stringify(section).includes('tok'), false);
});

test('formatCodex renders bars and actionable errors', () => {
  const ok = formatCodex(
    {
      email: 'you@example.com',
      plan: 'ChatGPT Plus',
      displayDir: '~/.codex',
      windows: [
        { label: 'Current week', percent: 37, resetsAt: '2030-01-08T00:00:00Z' },
        { label: 'Secondary window', percent: 12, resetsAt: '2030-01-02T13:00:00Z' },
      ],
      error: null,
    },
    { now: new Date('2030-01-02T12:00:00Z') },
  ).join('\n');
  assert.match(ok, /Codex usage/);
  assert.match(ok, /you@example\.com/);
  assert.match(ok, /Current week/);
  assert.match(ok, /37%/);

  const bad = formatCodex({ windows: [], error: 'no Codex auth file — run `codex login`' }).join('\n');
  assert.match(bad, /codex login/);
});

test('codexJson drops raw unless asked', () => {
  const section = {
    dir: '/home/dev/.codex',
    displayDir: '~/.codex',
    email: 'you@example.com',
    windows: [{ label: 'Current week', percent: 1, resetsAt: null }],
    raw: { secret: true },
    error: null,
  };
  assert.equal('raw' in codexJson(section), false);
  assert.deepEqual(codexJson(section, { includeRaw: true }).raw, { secret: true });
});
