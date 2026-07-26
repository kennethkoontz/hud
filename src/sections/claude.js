import os from 'node:os';
import { clearCooldown, noteCooldown, readCooldown } from '../cache.js';
import { buildProfiles, nodeIo } from '../claude/profiles.js';
import { keychainAccount, readCredentials } from '../claude/keychain.js';
import { fetchUsage, parseUsage, planLabel, rateLimitMessage } from '../claude/usage.js';
import { bar, indent, percent, resetTime, tildify } from '../render.js';
import { errMessage, run } from '../util.js';

const REAUTH_HINT = 'run `claude` with that config dir and `/login`';
const COOLDOWN_NAME = 'claude-usage';

/**
 * Collect quota for every Claude account configured on this machine.
 * One profile's failure is contained: it becomes that profile's `error` string and the
 * others still report. No credential is ever written, refreshed, or logged.
 */
export async function collectClaude({
  home = os.homedir(),
  env = process.env,
  extraDirs = [],
  allProfiles = false,
  io = nodeIo,
  exec = run,
  fetch = fetchUsage,
  now = () => Date.now(),
} = {}) {
  const profiles = buildProfiles({ home, env, extraDirs, allProfiles, io });
  if (profiles.length === 0) {
    return { profiles: [], error: 'no Claude Code config directory found' };
  }

  const nowMs = typeof now === 'function' ? now() : now;
  const cd = readCooldown(COOLDOWN_NAME, { home, env, now: nowMs });
  if (cd) {
    const msg = rateLimitMessage(cd.until, nowMs);
    return {
      profiles: profiles.map((p) => skeletonProfile(p, home, msg, cd.until)),
      rateLimitedUntil: cd.until,
    };
  }

  const account = keychainAccount(env, () => os.userInfo());
  // Serial on purpose: one usage request per account. Parallel fan-out across a pile of
  // config dirs is a reliable way to earn HTTP 429 from api.anthropic.com.
  const results = [];
  let limitedUntil = null;
  let gotLive = false;

  for (const p of profiles) {
    if (limitedUntil) {
      results.push(skeletonProfile(p, home, rateLimitMessage(limitedUntil, nowMs), limitedUntil));
      continue;
    }
    // eslint-disable-next-line no-await-in-loop -- intentional: avoid usage-API stampedes
    const one = await collectOne(p, { home, account, exec, fetch, now });
    if (one.rateLimitedUntil) {
      const noted = noteCooldown(COOLDOWN_NAME, {
        home,
        env,
        now: nowMs,
        retryAfterSec: one.retryAfterSec,
      });
      limitedUntil = noted.until;
      one.error = rateLimitMessage(limitedUntil, nowMs);
      one.rateLimitedUntil = limitedUntil;
    } else if (!one.error && one.windows.length > 0) {
      gotLive = true;
    }
    results.push(one);
  }

  // Only clear on a clean pass — a mixed result that hit 429 must keep the backoff.
  if (gotLive && !limitedUntil) clearCooldown(COOLDOWN_NAME, { home, env });

  return {
    profiles: results,
    rateLimitedUntil: limitedUntil,
  };
}

function skeletonProfile(profile, home, error, rateLimitedUntil) {
  return {
    dir: profile.dir,
    displayDir: tildify(profile.dir, home),
    email: profile.email,
    accountUuid: profile.accountUuid,
    organizationName: profile.organizationName,
    duplicatesHidden: profile.duplicatesHidden ?? 0,
    plan: null,
    windows: [],
    extraUsage: null,
    error,
    rateLimitedUntil: rateLimitedUntil ?? null,
  };
}

async function collectOne(profile, { home, account, exec, fetch, now }) {
  const base = {
    dir: profile.dir,
    displayDir: tildify(profile.dir, home),
    email: profile.email,
    accountUuid: profile.accountUuid,
    organizationName: profile.organizationName,
    duplicatesHidden: profile.duplicatesHidden ?? 0,
    plan: null,
    windows: [],
    extraUsage: null,
    error: null,
    rateLimitedUntil: null,
    retryAfterSec: null,
  };

  const { credentials, error } = await readCredentials(profile.dir, {
    home,
    isDefaultDir: profile.isStandard,
    account,
    exec,
  });
  if (error) return { ...base, error };

  base.plan = planLabel(credentials.subscriptionType);

  // A locally-expired token cannot succeed; skip the request rather than spend a round
  // trip on a guaranteed 401. Refreshing it here would rotate the captain's stored
  // refresh token and could break their real Claude Code session, so we never do.
  const nowMs = typeof now === 'function' ? now() : now;
  if (credentials.expiresAt !== null && credentials.expiresAt <= nowMs) {
    return { ...base, error: `login expired — ${REAUTH_HINT}` };
  }

  try {
    const raw = await fetch(credentials.accessToken);
    const { windows, extraUsage } = parseUsage(raw);
    if (windows.length === 0) return { ...base, error: 'no quota windows reported for this account' };
    return { ...base, windows, extraUsage, raw };
  } catch (err) {
    if (err && err.code === 'RATE_LIMIT') {
      return {
        ...base,
        error: errMessage(err),
        rateLimitedUntil: true, // placeholder; collectClaude replaces with real until
        retryAfterSec: typeof err.retryAfterSec === 'number' ? err.retryAfterSec : null,
      };
    }
    return { ...base, error: errMessage(err) };
  }
}

export function formatClaude(section, { now = new Date() } = {}) {
  const lines = ['Claude quota'];
  if (section.loading && !section.profiles?.length) return [...lines, ...indent(['— loading…'])];
  if (section.error) return [...lines, ...indent([`— ${section.error}`])];
  if (section.staleError && section.cached) {
    lines.push(...indent([`— showing cache (${section.staleError})`]));
  }
  if (section.rateLimitedUntil && !section.cached) {
    const msg = rateLimitMessage(section.rateLimitedUntil, now.getTime?.() ?? Date.now());
    // Avoid duplicating the same line under every profile when the whole section is limited.
    const allLimited = section.profiles?.every((p) => p.rateLimitedUntil || /rate limited/i.test(p.error || ''));
    if (allLimited) {
      lines.push(...indent([`— ${msg}`]));
      for (const p of section.profiles) {
        const who = p.email || p.displayDir;
        const plan = p.plan ? ` — ${p.plan}` : '';
        lines.push(...indent([`${who}${plan}  (${p.displayDir})`]));
      }
      return lines;
    }
  }

  for (const p of section.profiles) {
    const who = p.email || p.displayDir;
    const plan = p.plan ? ` — ${p.plan}` : '';
    const dup = p.duplicatesHidden > 0 ? `, +${p.duplicatesHidden} duplicate profile${p.duplicatesHidden > 1 ? 's' : ''}` : '';
    lines.push(...indent([`${who}${plan}  (${p.displayDir}${dup})`]));

    if (p.error) {
      lines.push(...indent([`— ${p.error}`], 4));
      continue;
    }
    const width = Math.max(...p.windows.map((w) => w.label.length));
    for (const w of p.windows) {
      const reset = resetTime(w.resetsAt, now);
      lines.push(
        ...indent([`${w.label.padEnd(width)}  ${bar(w.percent)} ${percent(w.percent)}${reset ? `  resets ${reset}` : ''}`], 4),
      );
    }
    if (p.extraUsage?.enabled && p.extraUsage.utilization !== null) {
      const eu = p.extraUsage;
      const cap = eu.monthlyLimit !== null ? ` of ${formatCredits(eu.monthlyLimit, eu.currency)}` : '';
      lines.push(
        ...indent([`${'Extra usage'.padEnd(width)}  ${bar(eu.utilization)} ${percent(eu.utilization)}  ${formatCredits(eu.usedCredits, eu.currency)}${cap} used`], 4),
      );
    }
  }
  return lines;
}

function formatCredits(minorUnits, currency) {
  if (minorUnits === null) return '—';
  const symbol = currency === 'USD' ? '$' : `${currency ?? ''} `;
  return `${symbol}${(minorUnits / 100).toFixed(2)}`;
}

/** Section counts as usable if at least one account returned live quota. */
export function claudeOk(section) {
  return !section.error && !section.loading && section.profiles.some((p) => !p.error && p.windows.length > 0);
}

/** `raw` is dropped from the default JSON: it is large and carries unreleased feature keys. */
export function claudeJson(section, { includeRaw = false } = {}) {
  if (section.error) return section;
  return {
    rateLimitedUntil: section.rateLimitedUntil ?? null,
    profiles: section.profiles.map(({ raw, retryAfterSec, ...rest }) => (includeRaw ? { ...rest, raw } : rest)),
  };
}
