import os from 'node:os';
import { buildProfiles, nodeIo } from '../claude/profiles.js';
import { keychainAccount, readCredentials } from '../claude/keychain.js';
import { fetchUsage, parseUsage, planLabel } from '../claude/usage.js';
import { bar, indent, percent, resetTime, tildify } from '../render.js';
import { errMessage, run } from '../util.js';

const REAUTH_HINT = 'run `claude` with that config dir and `/login`';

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
  const account = keychainAccount(env, () => os.userInfo());
  const results = await Promise.all(
    profiles.map((p) => collectOne(p, { home, account, exec, fetch, now })),
  );
  return { profiles: results };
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
  if (credentials.expiresAt !== null && credentials.expiresAt <= now()) {
    return { ...base, error: `login expired — ${REAUTH_HINT}` };
  }

  try {
    const raw = await fetch(credentials.accessToken);
    const { windows, extraUsage } = parseUsage(raw);
    if (windows.length === 0) return { ...base, error: 'no quota windows reported for this account' };
    return { ...base, windows, extraUsage, raw };
  } catch (err) {
    return { ...base, error: errMessage(err) };
  }
}

export function formatClaude(section, { now = new Date() } = {}) {
  const lines = ['Claude quota'];
  if (section.error) return [...lines, ...indent([`— ${section.error}`])];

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
  return !section.error && section.profiles.some((p) => !p.error && p.windows.length > 0);
}

/** `raw` is dropped from the default JSON: it is large and carries unreleased feature keys. */
export function claudeJson(section, { includeRaw = false } = {}) {
  if (section.error) return section;
  return {
    profiles: section.profiles.map(({ raw, ...rest }) => (includeRaw ? { ...rest, raw } : rest)),
  };
}
