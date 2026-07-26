import os from 'node:os';
import { readGrokCredentials } from '../grok/auth.js';
import { fetchBilling, parseBilling } from '../grok/usage.js';
import { bar, indent, percent, resetTime, tildify } from '../render.js';
import { errMessage } from '../util.js';

/**
 * Collect Grok credit usage for every account stored in the Grok CLI auth file.
 * One account's failure is contained. Credentials are read, never written or refreshed.
 */
export async function collectGrok({
  home = os.homedir(),
  env = process.env,
  io,
  fetch = fetchBilling,
  now = () => Date.now(),
} = {}) {
  const { dir, accounts, error } = readGrokCredentials({ home, env, io, now });
  const displayDir = tildify(dir, home);
  if (error) return { dir, displayDir, accounts: [], error };

  const results = await Promise.all(
    accounts.map((a) => collectOne(a, { fetch, now, displayDir })),
  );
  return { dir, displayDir, accounts: results, error: null };
}

async function collectOne(account, { fetch, now, displayDir }) {
  const base = {
    email: account.email,
    authMode: account.authMode,
    displayDir,
    plan: null,
    windows: [],
    period: null,
    onDemand: null,
    prepaidBalance: null,
    error: null,
  };

  // A locally-expired token cannot succeed; skip the request rather than spend a round
  // trip on a guaranteed 401. Refreshing it here would rotate the stored refresh token
  // and could break the real Grok CLI session, so we never do.
  if (account.expired) {
    return { ...base, error: 'login expired — run `grok login`' };
  }

  try {
    const raw = await fetch(account.accessToken);
    const parsed = parseBilling(raw);
    if (parsed.windows.length === 0) {
      return { ...base, error: 'no credit usage reported for this account', raw };
    }
    return {
      ...base,
      windows: parsed.windows,
      period: parsed.period,
      onDemand: parsed.onDemand,
      prepaidBalance: parsed.prepaidBalance,
      raw,
    };
  } catch (err) {
    return { ...base, error: errMessage(err) };
  }
}

export function formatGrok(section, { now = new Date() } = {}) {
  const lines = ['Grok usage'];
  if (section.loading && !section.accounts?.length) return [...lines, ...indent(['— loading…'])];
  if (section.error) return [...lines, ...indent([`— ${section.error}`])];

  for (const a of section.accounts) {
    const who = a.email || a.displayDir || 'Grok';
    const mode = a.authMode ? `  (${a.authMode})` : '';
    lines.push(...indent([`${who}${mode}`]));

    if (a.error) {
      lines.push(...indent([`— ${a.error}`], 4));
      continue;
    }
    const width = Math.max(...a.windows.map((w) => w.label.length), 1);
    for (const w of a.windows) {
      const reset = resetTime(w.resetsAt, now);
      lines.push(
        ...indent(
          [
            `${w.label.padEnd(width)}  ${bar(w.percent)} ${percent(w.percent)}${
              reset ? `  resets ${reset}` : ''
            }`,
          ],
          4,
        ),
      );
    }
    if (a.onDemand && (a.onDemand.used !== null || a.onDemand.cap !== null)) {
      const used = a.onDemand.used ?? 0;
      const cap = a.onDemand.cap;
      const capPart = cap !== null && cap > 0 ? ` / ${cap}` : '';
      lines.push(...indent([`On-demand  ${used}${capPart}`], 4));
    }
  }
  return lines;
}

/** Section counts as usable if at least one account returned live usage windows. */
export function grokOk(section) {
  return !section.error && !section.loading && section.accounts.some((a) => !a.error && a.windows.length > 0);
}

/** Drop `raw` from the default JSON: it may grow new unreleased keys. */
export function grokJson(section, { includeRaw = false } = {}) {
  if (section.error) return { dir: section.dir, displayDir: section.displayDir, error: section.error, accounts: [] };
  return {
    dir: section.dir,
    displayDir: section.displayDir,
    accounts: section.accounts.map(({ raw, ...rest }) => (includeRaw ? { ...rest, raw } : rest)),
  };
}

