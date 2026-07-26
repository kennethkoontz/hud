import { requestJson } from '../util.js';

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

/**
 * Fetch quota for one access token. The token is used for exactly one header and is
 * never returned, logged, or attached to an error.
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
  if (res.status !== 200) throw new Error(`usage API returned HTTP ${res.status}`);
  if (!res.json) throw new Error('usage API returned an unreadable response');
  return res.json;
}
