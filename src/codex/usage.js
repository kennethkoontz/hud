import { requestJson } from '../util.js';

/**
 * Same usage payload the Codex TUI refreshes (see installed `codex` binary strings:
 * `/wham/usage` and `/api/codex/usage` on chatgpt.com/backend-api). Undocumented —
 * re-derive from the binary if it breaks.
 */
export const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

export function planLabel(planType) {
  switch (String(planType || '').toLowerCase()) {
    case 'plus':
      return 'ChatGPT Plus';
    case 'pro':
      return 'ChatGPT Pro';
    case 'team':
      return 'ChatGPT Team';
    case 'business':
      return 'ChatGPT Business';
    case 'enterprise':
      return 'ChatGPT Enterprise';
    case 'free':
      return 'ChatGPT Free';
    default:
      return planType ? String(planType) : 'Codex';
  }
}

function windowLabel(seconds) {
  if (typeof seconds !== 'number' || seconds <= 0) return 'Usage window';
  const hours = seconds / 3600;
  if (Math.abs(hours - 5) < 0.5) return 'Current session (5h)';
  if (Math.abs(hours - 24) < 0.5) return 'Current day';
  if (Math.abs(hours - 168) < 1 || Math.abs(seconds - 604800) < 60) return 'Current week';
  if (hours < 48) return `Current window (${Math.round(hours)}h)`;
  const days = Math.round(hours / 24);
  return `Current window (${days}d)`;
}

function parseWindow(w, fallbackLabel) {
  if (!w || typeof w !== 'object') return null;
  if (typeof w.used_percent !== 'number') return null;
  let resetsAt = null;
  if (typeof w.reset_at === 'number' && Number.isFinite(w.reset_at)) {
    // Codex sends unix seconds.
    resetsAt = new Date(w.reset_at * 1000).toISOString();
  } else if (typeof w.resets_at === 'string') {
    resetsAt = w.resets_at;
  } else if (typeof w.reset_after_seconds === 'number' && w.reset_after_seconds >= 0) {
    resetsAt = new Date(Date.now() + w.reset_after_seconds * 1000).toISOString();
  }
  const seconds =
    typeof w.limit_window_seconds === 'number'
      ? w.limit_window_seconds
      : typeof w.window_minutes === 'number'
        ? w.window_minutes * 60
        : null;
  return {
    label: fallbackLabel || windowLabel(seconds),
    percent: w.used_percent,
    resetsAt,
    windowSeconds: seconds,
  };
}

/**
 * Normalise the wham/usage payload into labelled windows the UI can draw as bars.
 */
export function parseUsage(raw) {
  if (!raw || typeof raw !== 'object') {
    return { email: null, plan: null, windows: [], credits: null, limitReached: false };
  }

  const rl = raw.rate_limit && typeof raw.rate_limit === 'object' ? raw.rate_limit : null;
  const windows = [];
  if (rl) {
    const primary = parseWindow(rl.primary_window, null);
    if (primary) windows.push({ key: 'primary', ...primary });
    const secondary = parseWindow(rl.secondary_window, 'Secondary window');
    if (secondary) windows.push({ key: 'secondary', ...secondary });
  }

  // Code review is a separate meter when present.
  const cr = parseWindow(raw.code_review_rate_limit?.primary_window, 'Code review');
  if (cr) windows.push({ key: 'code_review', ...cr });

  const c = raw.credits && typeof raw.credits === 'object' ? raw.credits : null;
  const credits =
    c && c.has_credits
      ? {
          balance: c.balance != null ? String(c.balance) : null,
          unlimited: c.unlimited === true,
          overageLimitReached: c.overage_limit_reached === true,
        }
      : null;

  return {
    email: typeof raw.email === 'string' ? raw.email : null,
    plan: planLabel(raw.plan_type),
    planType: raw.plan_type ?? null,
    windows,
    credits,
    limitReached: rl?.limit_reached === true || raw.rate_limit_reached_type != null,
    allowed: rl?.allowed !== false,
  };
}

/**
 * Fetch Codex/ChatGPT plan usage for one access token.
 * The token is used for headers only and is never returned, logged, or attached to an error.
 */
export async function fetchUsage(
  accessToken,
  { accountId = null, request = requestJson, timeout = 8000 } = {},
) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'User-Agent': 'hud',
  };
  if (accountId) headers['ChatGPT-Account-Id'] = accountId;

  const res = await request(USAGE_URL, { method: 'GET', headers, timeout });
  if (res.status === 401 || res.status === 403) {
    throw new Error('credentials rejected by the API — run `codex login`');
  }
  if (res.status === 429) {
    throw new Error('rate limited by OpenAI — try again in a minute');
  }
  if (res.status !== 200) throw new Error(`usage API returned HTTP ${res.status}`);
  if (!res.json) throw new Error('usage API returned an unreadable response');
  return res.json;
}
