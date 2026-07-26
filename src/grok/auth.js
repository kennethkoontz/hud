import fs from 'node:fs';
import path from 'node:path';

/**
 * Grok CLI credentials live in `$GROK_HOME/auth.json` (default `~/.grok/auth.json`).
 * Shape recovered from the installed CLI + docs: a map of
 * `"${oidc_issuer}::${oidc_client_id}"` → session object.
 * We only ever read the file.
 */

export const nodeIo = {
  readFile(p) {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  },
  exists(p) {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  },
};

/** Resolve the Grok config directory. `GROK_HOME` overrides the default `~/.grok`. */
export function grokHome({ home, env = process.env } = {}) {
  if (env.GROK_HOME && String(env.GROK_HOME).trim()) return path.resolve(String(env.GROK_HOME).trim());
  return path.join(home, '.grok');
}

/**
 * Parse auth.json into a list of credential handles.
 * The access token is returned only as `accessToken` for the immediate fetch and is never
 * logged; callers must not put it on a thrown Error or into formatted output.
 */
export function readGrokCredentials({ home, env = process.env, io = nodeIo, now = () => Date.now() } = {}) {
  const dir = grokHome({ home, env });
  const authPath = path.join(dir, 'auth.json');
  if (!io.exists(authPath)) {
    return { dir, accounts: [], error: 'no Grok auth file — run `grok login`' };
  }
  const raw = io.readFile(authPath);
  if (raw == null) return { dir, accounts: [], error: 'cannot read Grok auth.json' };

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { dir, accounts: [], error: 'Grok auth.json is not valid JSON' };
  }

  const accounts = [];
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [slot, entry] of Object.entries(parsed)) {
      const account = normalizeEntry(entry, slot, now);
      if (account) accounts.push(account);
    }
  }

  if (accounts.length === 0) {
    return { dir, accounts: [], error: 'Grok auth.json has no usable credentials — run `grok login`' };
  }
  return { dir, accounts, error: null };
}

function normalizeEntry(entry, slot, now) {
  if (!entry || typeof entry !== 'object') return null;
  const accessToken = typeof entry.key === 'string' && entry.key.trim() ? entry.key.trim() : null;
  if (!accessToken) return null;

  const expiresAt =
    typeof entry.expires_at === 'string' && entry.expires_at ? Date.parse(entry.expires_at) : null;
  const expired = Number.isFinite(expiresAt) ? expiresAt <= now() : false;

  return {
    slot,
    email: typeof entry.email === 'string' && entry.email ? entry.email : null,
    authMode: typeof entry.auth_mode === 'string' ? entry.auth_mode : null,
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
    expired,
    accessToken,
  };
}
