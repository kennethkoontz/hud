import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { grokHome, readGrokCredentials } from '../src/grok/auth.js';
import { BILLING_URL, fetchBilling, parseBilling } from '../src/grok/usage.js';
import { collectGrok, formatGrok, grokJson, grokOk } from '../src/sections/grok.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BILLING = JSON.parse(readFileSync(path.join(here, 'fixtures', 'grok-billing.json'), 'utf8'));
const HOME = '/home/dev';
const NOW = () => Date.parse('2030-01-02T12:00:00Z');

function memoryIo(files) {
  return {
    exists: (p) => Object.prototype.hasOwnProperty.call(files, p),
    readFile: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
  };
}

test('grokHome defaults to ~/.grok and honours GROK_HOME', () => {
  assert.equal(grokHome({ home: HOME, env: {} }), '/home/dev/.grok');
  assert.equal(grokHome({ home: HOME, env: { GROK_HOME: '/opt/grok-home' } }), '/opt/grok-home');
});

test('readGrokCredentials loads email and detects expiry without exposing the token in errors', () => {
  const authPath = '/home/dev/.grok/auth.json';
  const io = memoryIo({
    [authPath]: JSON.stringify({
      'https://auth.x.ai::client': {
        key: 'test-access-token-value',
        auth_mode: 'oidc',
        email: 'you@example.com',
        expires_at: '2030-01-03T00:00:00Z',
      },
    }),
  });
  const { accounts, error } = readGrokCredentials({ home: HOME, env: {}, io, now: NOW });
  assert.equal(error, null);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].email, 'you@example.com');
  assert.equal(accounts[0].expired, false);
  assert.equal(accounts[0].accessToken, 'test-access-token-value');

  const expired = readGrokCredentials({
    home: HOME,
    env: {},
    io,
    now: () => Date.parse('2030-06-01T00:00:00Z'),
  });
  assert.equal(expired.accounts[0].expired, true);
});

test('readGrokCredentials reports a clear error when auth.json is missing', () => {
  const { error, accounts } = readGrokCredentials({ home: HOME, env: {}, io: memoryIo({}), now: NOW });
  assert.match(error, /grok login/);
  assert.deepEqual(accounts, []);
});

test('parseBilling maps weekly credits and product breakdown', () => {
  const r = parseBilling(BILLING);
  assert.equal(r.windows.length, 3);
  assert.equal(r.windows[0].label, 'Current week');
  assert.equal(r.windows[0].percent, 42);
  assert.equal(r.windows[0].resetsAt, '2030-01-08T00:00:00+00:00');
  assert.equal(r.windows[1].label, 'API');
  assert.equal(r.windows[1].percent, 30);
  assert.equal(r.windows[2].label, 'Grok Build');
  assert.equal(r.onDemand.used, 5);
  assert.equal(r.onDemand.cap, 100);
  assert.equal(r.prepaidBalance, 0);
});

test('parseBilling survives empty or malformed payloads', () => {
  assert.deepEqual(parseBilling(null).windows, []);
  assert.deepEqual(parseBilling({}).windows, []);
  assert.deepEqual(parseBilling({ config: {} }).windows, []);
});

test('fetchBilling sends a bearer token and never puts it on errors', async () => {
  let saw = null;
  const request = async (url, opts) => {
    saw = { url, headers: opts.headers };
    return { status: 200, json: BILLING, raw: '{}' };
  };
  const json = await fetchBilling('secret-token', { request });
  assert.equal(json.config.creditUsagePercent, 42);
  assert.equal(saw.url, BILLING_URL);
  assert.equal(saw.headers.Authorization, 'Bearer secret-token');

  await assert.rejects(
    () => fetchBilling('secret-token', { request: async () => ({ status: 401, json: null, raw: '' }) }),
    (err) => {
      assert.match(err.message, /grok login/);
      assert.equal(JSON.stringify(err).includes('secret-token'), false);
      return true;
    },
  );
});

test('collectGrok returns live windows for a valid account', async () => {
  const authPath = '/home/dev/.grok/auth.json';
  const io = memoryIo({
    [authPath]: JSON.stringify({
      'https://auth.x.ai::client': {
        key: 'tok',
        auth_mode: 'oidc',
        email: 'you@example.com',
        expires_at: '2030-12-01T00:00:00Z',
      },
    }),
  });
  const section = await collectGrok({
    home: HOME,
    env: {},
    io,
    now: NOW,
    fetch: async () => BILLING,
  });
  assert.equal(section.error, null);
  assert.equal(section.accounts.length, 1);
  assert.equal(section.accounts[0].email, 'you@example.com');
  assert.equal(section.accounts[0].windows[0].percent, 42);
  assert.equal(grokOk(section), true);
  // Token must not leak into the collected section.
  assert.equal(JSON.stringify(section).includes('tok'), false);
});

test('an expired token is never sent to the API', async () => {
  const authPath = '/home/dev/.grok/auth.json';
  const io = memoryIo({
    [authPath]: JSON.stringify({
      slot: {
        key: 'tok',
        email: 'you@example.com',
        expires_at: '2020-01-01T00:00:00Z',
      },
    }),
  });
  let called = false;
  const section = await collectGrok({
    home: HOME,
    env: {},
    io,
    now: NOW,
    fetch: async () => {
      called = true;
      return BILLING;
    },
  });
  assert.equal(called, false);
  assert.match(section.accounts[0].error, /login expired/);
  assert.equal(grokOk(section), false);
});

test('formatGrok renders bars and an actionable error', () => {
  const ok = formatGrok({
    accounts: [
      {
        email: 'you@example.com',
        authMode: 'oidc',
        windows: [
          { label: 'Current week', percent: 42, resetsAt: '2030-01-08T00:00:00Z' },
          { label: 'API', percent: 30, resetsAt: '2030-01-08T00:00:00Z' },
        ],
        onDemand: { used: 5, cap: 100 },
        error: null,
      },
    ],
  }, { now: new Date('2030-01-02T12:00:00Z') }).join('\n');
  assert.match(ok, /Grok usage/);
  assert.match(ok, /you@example\.com/);
  assert.match(ok, /Current week/);
  assert.match(ok, /42%/);
  assert.match(ok, /On-demand/);

  const bad = formatGrok({ accounts: [], error: 'no Grok auth file — run `grok login`' }).join('\n');
  assert.match(bad, /grok login/);
});

test('grokJson drops raw unless asked', () => {
  const section = {
    dir: '/home/dev/.grok',
    displayDir: '~/.grok',
    accounts: [{ email: 'you@example.com', windows: [], raw: { secret: true }, error: null }],
  };
  assert.equal('raw' in grokJson(section).accounts[0], false);
  assert.deepEqual(grokJson(section, { includeRaw: true }).accounts[0].raw, { secret: true });
});
