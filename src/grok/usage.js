import { requestJson } from '../util.js';

/**
 * Same request the Grok CLI `/usage` slash command makes (see the installed `grok` binary
 * strings: path `/billing?format=credits` on the CLI chat proxy). Undocumented and
 * unversioned — re-derive from the binary if it breaks.
 */
export const BILLING_URL = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits';

const PRODUCT_LABELS = {
  Api: 'API',
  GrokBuild: 'Grok Build',
  Grok: 'Grok',
  Image: 'Image',
  Video: 'Video',
  Voice: 'Voice',
};

/**
 * Normalise the credits payload into labelled windows the UI can draw as bars.
 * `creditUsagePercent` is the headline weekly number; `productUsage[]` breaks it down.
 * Fields that are absent (free tier often omits several) are simply skipped.
 */
export function parseBilling(raw) {
  const cfg = raw?.config && typeof raw.config === 'object' ? raw.config : null;
  if (!cfg) return { windows: [], period: null, onDemand: null, prepaidBalance: null };

  const periodEnd = cfg.billingPeriodEnd ?? cfg.currentPeriod?.end ?? null;
  const periodStart = cfg.billingPeriodStart ?? cfg.currentPeriod?.start ?? null;
  const periodType = cfg.currentPeriod?.type ?? null;

  const windows = [];
  if (typeof cfg.creditUsagePercent === 'number') {
    windows.push({
      key: 'credits',
      label: periodLabel(periodType),
      percent: cfg.creditUsagePercent,
      resetsAt: periodEnd,
    });
  }

  for (const p of Array.isArray(cfg.productUsage) ? cfg.productUsage : []) {
    if (!p || typeof p.usagePercent !== 'number') continue;
    const product = typeof p.product === 'string' ? p.product : 'product';
    windows.push({
      key: `product:${product}`,
      label: PRODUCT_LABELS[product] ?? product,
      percent: p.usagePercent,
      resetsAt: periodEnd,
    });
  }

  // Some accounts expose included/total token-style counters instead of (or as well as) %.
  if (windows.length === 0 && typeof cfg.includedUsed === 'number' && typeof cfg.monthlyLimit === 'number' && cfg.monthlyLimit > 0) {
    windows.push({
      key: 'included',
      label: 'Included usage',
      percent: (cfg.includedUsed / cfg.monthlyLimit) * 100,
      resetsAt: periodEnd,
    });
  }

  const onDemandCap = unwrapVal(cfg.onDemandCap);
  const onDemandUsed = unwrapVal(cfg.onDemandUsed);
  const onDemand =
    onDemandCap !== null || onDemandUsed !== null
      ? { used: onDemandUsed, cap: onDemandCap }
      : null;

  return {
    windows,
    period: periodStart || periodEnd ? { start: periodStart, end: periodEnd, type: periodType } : null,
    onDemand,
    prepaidBalance: unwrapVal(cfg.prepaidBalance),
  };
}

function unwrapVal(box) {
  if (box == null) return null;
  if (typeof box === 'number') return box;
  if (typeof box === 'object' && typeof box.val === 'number') return box.val;
  return null;
}

function periodLabel(type) {
  switch (type) {
    case 'USAGE_PERIOD_TYPE_WEEKLY':
      return 'Current week';
    case 'USAGE_PERIOD_TYPE_MONTHLY':
      return 'Current month';
    case 'USAGE_PERIOD_TYPE_DAILY':
      return 'Current day';
    default:
      return 'Credit usage';
  }
}

/**
 * Fetch credits for one access token. The token is used for exactly one header and is
 * never returned, logged, or attached to an error.
 */
export async function fetchBilling(accessToken, { request = requestJson, timeout = 8000 } = {}) {
  const res = await request(BILLING_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'User-Agent': 'hud',
    },
    timeout,
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error('credentials rejected by the API — run `grok login`');
  }
  if (res.status !== 200) throw new Error(`billing API returned HTTP ${res.status}`);
  if (!res.json) throw new Error('billing API returned an unreadable response');
  return res.json;
}
