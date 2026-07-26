import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { run } from '../util.js';

/**
 * How Claude Code names its Keychain item, transcribed from the installed CLI bundle.
 *
 *   service = `Claude Code-credentials`                       when CLAUDE_CONFIG_DIR is unset
 *   service = `Claude Code-credentials-<sha256(dir)[0:8]>`    when it is set
 *
 * The hash is taken over the NFC-normalised *string* the user put in CLAUDE_CONFIG_DIR,
 * not over a resolved realpath, so a dir referenced as `~/.claude-x` and as
 * `/home/you/.claude-x` produce two different items. We therefore derive both spellings
 * for a given directory and use the first that exists. Every candidate is computed from
 * that one directory, so a profile is only ever matched to its own credentials.
 */
const SERVICE_PREFIX = 'Claude Code-credentials';

export function serviceForConfigDirString(dirString) {
  const digest = crypto.createHash('sha256').update(dirString.normalize('NFC')).digest('hex').slice(0, 8);
  return `${SERVICE_PREFIX}-${digest}`;
}

/**
 * Ordered candidate service names for a config directory.
 * `isDefaultDir` means "the directory Claude Code uses when CLAUDE_CONFIG_DIR is unset".
 */
export function candidateServices(dir, { home, isDefaultDir }) {
  const names = [];
  if (isDefaultDir) names.push(SERVICE_PREFIX);
  const spellings = new Set([dir]);
  if (home && dir.startsWith(`${home}/`)) spellings.add(`~${dir.slice(home.length)}`);
  for (const s of spellings) names.push(serviceForConfigDirString(s));
  return names;
}

/** Mirrors the bundle's account-name derivation, including its fallback. */
export function keychainAccount(env = process.env, userInfo = () => os.userInfo()) {
  let user;
  try {
    user = env.USER || userInfo().username;
  } catch {
    user = 'claude-code-user';
  }
  return /^[a-zA-Z0-9._-]+$/.test(user || '') ? user : 'claude-code-user';
}

/** True if the item exists, without asking for the secret (no ACL prompt). */
async function serviceExists(service, account, exec) {
  const res = await exec('security', ['find-generic-password', '-a', account, '-s', service], { timeout: 5000 });
  return res.ok;
}

/**
 * Resolve which Keychain item belongs to this config dir, then read it.
 * Returns `{ service, credentials }` or `{ error }`. The raw secret is parsed and
 * discarded here; only the parsed object travels further, and it is never logged.
 */
export async function readCredentials(dir, { home, isDefaultDir, account, exec = run } = {}) {
  const candidates = candidateServices(dir, { home, isDefaultDir });
  let service = null;
  for (const c of candidates) {
    // eslint-disable-next-line no-await-in-loop -- at most 3 cheap probes, order matters
    if (await serviceExists(c, account, exec)) {
      service = c;
      break;
    }
  }
  if (!service) return { error: 'no Claude Code credentials in the Keychain for this config dir' };

  const res = await exec('security', ['find-generic-password', '-a', account, '-w', '-s', service], { timeout: 5000 });
  if (!res.ok) return { error: `Keychain read failed (${res.reason})` };
  let parsed;
  try {
    parsed = JSON.parse(res.stdout.trim());
  } catch {
    return { error: 'Keychain entry is not valid JSON' };
  }
  const oauth = parsed?.claudeAiOauth;
  if (!oauth?.accessToken) return { error: 'no Claude account token in this Keychain entry' };
  return {
    service,
    credentials: {
      accessToken: oauth.accessToken,
      expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null,
      subscriptionType: oauth.subscriptionType ?? null,
    },
  };
}

/** The directory Claude Code uses when CLAUDE_CONFIG_DIR is unset — the one and only
 * config dir whose Keychain item carries no hash suffix. */
export function standardConfigDir(home) {
  return path.join(home, '.claude').normalize('NFC');
}
