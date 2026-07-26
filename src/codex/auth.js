import fs from 'node:fs';
import path from 'node:path';

/**
 * Codex CLI credentials live in `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`).
 * Shape recovered from the installed CLI: ChatGPT OAuth tokens and optional API key.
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

/** Resolve the Codex config directory. `CODEX_HOME` overrides the default `~/.codex`. */
export function codexHome({ home, env = process.env } = {}) {
  if (env.CODEX_HOME && String(env.CODEX_HOME).trim()) return path.resolve(String(env.CODEX_HOME).trim());
  return path.join(home, '.codex');
}

/**
 * Parse auth.json into a credential handle.
 * The access token is returned only as `accessToken` for the immediate fetch and is never
 * logged; callers must not put it on a thrown Error or into formatted output.
 */
export function readCodexCredentials({ home, env = process.env, io = nodeIo } = {}) {
  const dir = codexHome({ home, env });
  const authPath = path.join(dir, 'auth.json');
  if (!io.exists(authPath)) {
    return { dir, credentials: null, error: 'no Codex auth file — run `codex login`' };
  }
  const raw = io.readFile(authPath);
  if (raw == null) return { dir, credentials: null, error: 'cannot read Codex auth.json' };

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { dir, credentials: null, error: 'Codex auth.json is not valid JSON' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { dir, credentials: null, error: 'Codex auth.json is empty' };
  }

  const authMode = typeof parsed.auth_mode === 'string' ? parsed.auth_mode : null;
  const tokens = parsed.tokens && typeof parsed.tokens === 'object' ? parsed.tokens : null;
  const accessToken =
    tokens && typeof tokens.access_token === 'string' && tokens.access_token.trim()
      ? tokens.access_token.trim()
      : null;
  const accountId =
    tokens && typeof tokens.account_id === 'string' && tokens.account_id.trim()
      ? tokens.account_id.trim()
      : null;
  const apiKey =
    typeof parsed.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY.trim()
      ? parsed.OPENAI_API_KEY.trim()
      : null;

  // ChatGPT plan rate limits need the OAuth access token. API-key mode is usage-based
  // billing without this endpoint's windows.
  if (!accessToken) {
    if (apiKey || authMode === 'api_key') {
      return {
        dir,
        credentials: null,
        error: 'Codex is using an API key — ChatGPT plan usage is only available after `codex login`',
      };
    }
    return { dir, credentials: null, error: 'Codex auth.json has no access token — run `codex login`' };
  }

  return {
    dir,
    credentials: {
      accessToken,
      accountId,
      authMode,
      lastRefresh: typeof parsed.last_refresh === 'string' ? parsed.last_refresh : null,
    },
    error: null,
  };
}
