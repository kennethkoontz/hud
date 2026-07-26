import os from 'node:os';
import { codexHome, readCodexCredentials } from '../codex/auth.js';
import { fetchUsage, parseUsage } from '../codex/usage.js';
import { bar, indent, percent, resetTime, tildify } from '../render.js';
import { errMessage } from '../util.js';

/**
 * Collect Codex / ChatGPT plan usage from the local Codex CLI auth file.
 * Credentials are read, never written or refreshed.
 */
export async function collectCodex({
  home = os.homedir(),
  env = process.env,
  io,
  fetch = fetchUsage,
} = {}) {
  const { dir, credentials, error } = readCodexCredentials({ home, env, io });
  const displayDir = tildify(dir, home);
  if (error) return { dir, displayDir, email: null, plan: null, windows: [], error };

  try {
    const raw = await fetch(credentials.accessToken, { accountId: credentials.accountId });
    const parsed = parseUsage(raw);
    if (parsed.windows.length === 0 && !parsed.credits) {
      return {
        dir,
        displayDir,
        email: parsed.email,
        plan: parsed.plan,
        windows: [],
        credits: parsed.credits,
        error: 'no usage windows reported for this account',
        raw,
      };
    }
    return {
      dir,
      displayDir,
      email: parsed.email,
      plan: parsed.plan,
      planType: parsed.planType,
      windows: parsed.windows,
      credits: parsed.credits,
      limitReached: parsed.limitReached,
      allowed: parsed.allowed,
      authMode: credentials.authMode,
      error: null,
      raw,
    };
  } catch (err) {
    return {
      dir,
      displayDir,
      email: null,
      plan: null,
      windows: [],
      error: errMessage(err),
    };
  }
}

export function formatCodex(section, { now = new Date() } = {}) {
  const lines = ['Codex usage'];
  if (section.loading && !section.windows?.length && !section.error) {
    return [...lines, ...indent(['— loading…'])];
  }
  if (section.error && !section.windows?.length) {
    return [...lines, ...indent([`— ${section.error}`])];
  }

  const who = section.email || section.displayDir || 'Codex';
  const plan = section.plan ? ` — ${section.plan}` : '';
  lines.push(...indent([`${who}${plan}`]));
  if (section.displayDir) lines.push(...indent([section.displayDir], 4));

  if (section.error) {
    lines.push(...indent([`— ${section.error}`], 4));
  }

  if (section.windows?.length) {
    const width = Math.max(...section.windows.map((w) => w.label.length), 1);
    for (const w of section.windows) {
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
  }

  if (section.credits) {
    const bal = section.credits.unlimited
      ? 'unlimited'
      : section.credits.balance != null
        ? section.credits.balance
        : '—';
    lines.push(...indent([`Credits  ${bal}`], 4));
  }

  if (section.limitReached) {
    lines.push(...indent(['— usage limit reached'], 4));
  }

  return lines;
}

export function codexOk(section) {
  return (
    !section.error &&
    !section.loading &&
    ((section.windows && section.windows.length > 0) || Boolean(section.credits))
  );
}

export function codexJson(section, { includeRaw = false } = {}) {
  if (section.error && !section.windows?.length) {
    return {
      dir: section.dir,
      displayDir: section.displayDir,
      error: section.error,
    };
  }
  const { raw, ...rest } = section;
  return includeRaw ? { ...rest, raw } : rest;
}

export { codexHome };
