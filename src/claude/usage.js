import { requestJson } from '../util.js';
import { resetTime } from '../render.js';

/** The same request the `/usage` slash command makes, transcribed from the installed CLI bundle. */
export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const OAUTH_BETA = 'oauth-2025-04-20';

/**
 * Windows we label explicitly. The live response also carries a rotating set of
 * unreleased feature keys; those are left to `limits[]` (which describes itself) and to
 * `--json`, so a server-side rename cannot break the human output.
 */
const WINDOW_LABELS = {
  five_hour: 'Current session',
  seven_day: 'Current week (all models)',
  seven_day_opus: 'Current week (Opus only)',
  seven_day_sonnet: 'Current week (Sonnet only)',
};

export function planLabel(subscriptionType) {
  switch (subscriptionType) {
    case 'enterprise':
      return 'Claude Enterprise';
    case 'team':
      return 'Claude Team';
    case 'max':
      return 'Claude Max';
    case 'pro':
      return 'Claude Pro';
    default:
      return 'Claude API';
  }
}

/**
 * Normalise the quota payload into the windows `/usage` draws.
 * A window whose utilization is null is omitted entirely — the CLI's own bar component
 * renders nothing in that case, and showing it as 0% would be wrong rather than merely noisy.
 */
export function parseUsage(raw) {
  const windows = [];
  if (!raw || typeof raw !== 'object') return { windows, extraUsage: null };

  for (const [key, label] of Object.entries(WINDOW_LABELS)) {
    const w = raw[key];
    if (!w || typeof w !== 'object' || typeof w.utilization !== 'number') continue;
    windows.push({ key, label, percent: w.utilization, resetsAt: w.resets_at ?? null });
  }

  for (const limit of Array.isArray(raw.limits) ? raw.limits : []) {
    if (limit?.kind !== 'weekly_scoped' || typeof limit.percent !== 'number') continue;
    const name = limit.scope?.model?.display_name ?? limit.scope?.surface?.display_name;
    if (!name) continue;
    windows.push({
      key: `weekly_scoped:${name}`,
      label: `Current week (${name})`,
      percent: limit.percent,
      resetsAt: limit.resets_at ?? null,
    });
  }

  const eu = raw.extra_usage;
  const extraUsage =
    eu && typeof eu === 'object'
      ? {
          enabled: eu.is_enabled === true,
          utilization: typeof eu.utilization === 'number' ? eu.utilization : null,
          usedCredits: typeof eu.used_credits === 'number' ? eu.used_credits : null,
          monthlyLimit: typeof eu.monthly_limit === 'number' ? eu.monthly_limit : null,
          currency: eu.currency ?? null,
        }
      : null;

  return { windows, extraUsage };
}

/** Parse Retry-After header: delta-seconds or HTTP-date. Returns seconds, or null if unusable. */
export function parseRetryAfter(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const raw = headers['retry-after'] ?? headers['Retry-After'];
  if (raw == null || raw === '') return null;
  const asNum = Number(raw);
  if (Number.isFinite(asNum) && asNum > 0) return Math.floor(asNum);
  const asDate = Date.parse(String(raw));
  if (!Number.isNaN(asDate)) {
    const sec = Math.ceil((asDate - Date.now()) / 1000);
    return sec > 0 ? sec : null;
  }
  return null;
}

/**
 * Human message including when hud will try again.
 * The usage API often sends Retry-After: 0 and no reset timestamp, so `until` is usually
 * from our own backoff ladder rather than the server.
 */
export function rateLimitMessage(until, now = Date.now()) {
  if (typeof until !== 'number' || until <= now) {
    return 'rate limited by Anthropic — try again shortly';
  }
  const when = resetTime(new Date(until).toISOString(), new Date(now)) || new Date(until).toLocaleTimeString();
  const secs = Math.max(1, Math.ceil((until - now) / 1000));
  const wait = secs < 60 ? `${secs}s` : `${Math.ceil(secs / 60)}m`;
  return `rate limited by Anthropic — next try ${when} (in ${wait})`;
}

/**
 * Fetch quota for one access token. The token is used for exactly one header and is
 * never returned, logged, or attached to an error.
 * On 429, throws an Error with `code: 'RATE_LIMIT'` and `retryAfterSec` when the server
 * provided a usable Retry-After (many responses send 0 — treat as missing).
 */
export async function fetchUsage(accessToken, { request = requestJson, timeout = 8000 } = {}) {
  const res = await request(USAGE_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'anthropic-beta': OAUTH_BETA,
      'Content-Type': 'application/json',
      'User-Agent': 'hud',
    },
    timeout,
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error('credentials rejected by the API — re-authenticate in Claude Code');
  }
  if (res.status === 429) {
    const retryAfterSec = parseRetryAfter(res.headers);
    const err = new Error('rate limited by Anthropic');
    err.code = 'RATE_LIMIT';
    err.retryAfterSec = retryAfterSec;
    throw err;
  }
  if (res.status !== 200) throw new Error(`usage API returned HTTP ${res.status}`);
  if (!res.json) throw new Error('usage API returned an unreadable response');
  return res.json;
}
