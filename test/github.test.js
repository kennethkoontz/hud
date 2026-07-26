import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { collectGitHub, formatGitHub, githubOk, parseGitHub, searchQueries, sinceDate } from '../src/sections/github.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = JSON.parse(readFileSync(path.join(here, 'fixtures', 'github.json'), 'utf8'));

const okExec = async () => ({ ok: true, code: 0, reason: null, stdout: 'token-value\n', stderr: '' });

test('sinceDate walks back whole days', () => {
  assert.equal(sinceDate(7, new Date('2030-01-15T12:00:00Z')), '2030-01-08');
  assert.equal(sinceDate(1, new Date('2030-01-01T00:00:00Z')), '2029-12-31');
});

test('search queries scope to the authenticated user and exclude self-reviews', () => {
  const q = searchQueries('2030-01-08');
  assert.equal(q.opened, 'is:pr author:@me created:>=2030-01-08');
  assert.equal(q.merged, 'is:pr author:@me merged:>=2030-01-08');
  assert.match(q.reviewed, /-author:@me/);
  assert.equal(q.issues, 'is:issue author:@me created:>=2030-01-08');
});

test('parseGitHub reports search counts and keeps the contributions data alongside', () => {
  const r = parseGitHub(FIX.graphql, FIX.commitSearch);
  assert.equal(r.login, 'example-user');
  assert.equal(r.commits, 57);
  assert.equal(r.prsOpened, 12);
  assert.equal(r.prsMerged, 9);
  assert.equal(r.reviews, 4);
  assert.equal(r.issues, 2);
  assert.equal(r.contributionsCollection.restricted, 31);
});

test('parseGitHub tolerates a failed commit search', () => {
  assert.equal(parseGitHub(FIX.graphql, null).commits, null);
});

test('parseGitHub surfaces the API error message', () => {
  assert.throws(() => parseGitHub(FIX.graphqlError, null), /Bad credentials/);
});

test('a missing gh binary is one actionable line, not a throw', async () => {
  const section = await collectGitHub({
    exec: async () => ({ ok: false, code: -1, reason: 'not installed', stdout: '', stderr: '' }),
    request: async () => assert.fail('must not reach the network without a token'),
  });
  assert.match(section.error, /GitHub CLI not found/);
  assert.equal(githubOk(section), false);
});

test('an unauthenticated gh is reported without a network call', async () => {
  const section = await collectGitHub({
    exec: async () => ({ ok: false, code: 1, reason: 'exit 1', stdout: '', stderr: 'not logged in' }),
    request: async () => assert.fail('must not reach the network without a token'),
  });
  assert.match(section.error, /gh auth login/);
});

test('a rejected token is reported clearly', async () => {
  const section = await collectGitHub({
    exec: okExec,
    request: async () => ({ status: 401, json: null }),
  });
  assert.match(section.error, /token rejected/);
});

test('a network failure becomes a one-line error, never a stack', async () => {
  const section = await collectGitHub({
    exec: okExec,
    request: async () => {
      throw new Error('getaddrinfo ENOTFOUND api.github.com');
    },
  });
  assert.equal(section.error, 'getaddrinfo ENOTFOUND api.github.com');
});

test('a successful collection carries the window and the counts', async () => {
  const section = await collectGitHub({
    days: 14,
    exec: okExec,
    request: async (url) =>
      url.includes('/search/commits')
        ? { status: 200, json: FIX.commitSearch }
        : { status: 200, json: FIX.graphql },
    now: () => new Date('2030-01-15T12:00:00Z'),
  });
  assert.equal(section.days, 14);
  assert.equal(section.commits, 57);
  assert.ok(githubOk(section));
});

test('the token is sent as a bearer and never appears in the URL', async () => {
  const urls = [];
  let auth = null;
  await collectGitHub({
    exec: okExec,
    request: async (url, opts) => {
      urls.push(url);
      auth = opts.headers.Authorization;
      return { status: 200, json: url.includes('/search/commits') ? FIX.commitSearch : FIX.graphql };
    },
  });
  assert.equal(auth, 'Bearer token-value');
  assert.ok(urls.every((u) => !u.includes('token-value')));
});

test('formatGitHub lists every metric and warns about hidden private contributions', () => {
  const text = formatGitHub({ days: 7, ...parseGitHub(FIX.graphql, FIX.commitSearch) }).join('\n');
  assert.match(text, /GitHub activity \(last 7 days\) as example-user/);
  assert.match(text, /Commits {8}57/);
  assert.match(text, /PRs merged {5}9/);
  assert.match(text, /31 private contributions are hidden/);
});

test('formatGitHub prints the error instead of zeroes', () => {
  const text = formatGitHub({ days: 7, error: 'GitHub CLI not found — install it and run `gh auth login`' }).join('\n');
  assert.match(text, /GitHub CLI not found/);
  assert.doesNotMatch(text, /Commits/);
});

test('a singular day window reads correctly', () => {
  assert.match(formatGitHub({ days: 1, error: 'x' })[0], /last 1 day\)/);
});
