/**
 * Short-lived on-disk cache for network sections (claude / grok / github).
 * Lives under `$XDG_CACHE_HOME/hud` next to the disk survey cache. Never stores
 * tokens — callers must pass already-sanitized section payloads (no `raw`, no creds).
 */
import fs from 'node:fs';
import path from 'node:path';

/** Fresh enough to skip the network entirely. */
export const TTL_MS = {
  // Longer than the default TUI interval so watch mode does not re-hit the usage API
  // every tick (that endpoint 429s quickly, especially with several Claude accounts).
  claude: 5 * 60_000,
  codex: 2 * 60_000,
  grok: 2 * 60_000,
  github: 3 * 60_000,
};

/** Serve a stale entry while revalidating for up to this long (stale-while-revalidate). */
export const STALE_MS = {
  claude: 30 * 60_000,
  codex: 30 * 60_000,
  grok: 30 * 60_000,
  github: 60 * 60_000,
};

export function cacheDir(home, env = process.env) {
  const base = env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(base, 'hud');
}

export function sectionCacheFile(name, home, env = process.env, { variant } = {}) {
  const suffix = variant ? `-${variant}` : '';
  return path.join(cacheDir(home, env), `${name}${suffix}.json`);
}

export function readSectionCache(name, { home, env = process.env, now = Date.now(), io = fsIo, variant } = {}) {
  const file = sectionCacheFile(name, home, env, { variant });
  let raw;
  try {
    raw = io.readFile(file);
  } catch {
    return null;
  }
  if (raw == null) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.savedAt !== 'number' || parsed.data == null) {
    return null;
  }
  const age = now - parsed.savedAt;
  const ttl = TTL_MS[name] ?? 60_000;
  const staleFor = STALE_MS[name] ?? 30 * 60_000;
  if (age < 0) return null;
  if (age > staleFor) return null;
  return {
    data: parsed.data,
    savedAt: parsed.savedAt,
    ageMs: age,
    fresh: age < ttl,
  };
}

export function writeSectionCache(name, data, { home, env = process.env, now = Date.now(), io = fsIo, variant } = {}) {
  if (data == null) return false;
  // Refuse anything that looks like it still carries a credential field.
  if (containsForbiddenKeys(data)) return false;
  const dir = cacheDir(home, env);
  const file = sectionCacheFile(name, home, env, { variant });
  try {
    io.mkdirp(dir);
    io.writeFile(file, `${JSON.stringify({ savedAt: now, data })}\n`);
    return true;
  } catch {
    return false;
  }
}

const FORBIDDEN = new Set(['accessToken', 'refresh_token', 'refreshToken', 'Authorization', 'raw']);

function containsForbiddenKeys(value, depth = 0) {
  if (value == null || depth > 8) return false;
  if (Array.isArray(value)) return value.some((v) => containsForbiddenKeys(v, depth + 1));
  if (typeof value !== 'object') return false;
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN.has(k)) return true;
    if (containsForbiddenKeys(v, depth + 1)) return true;
  }
  return false;
}

export const fsIo = {
  readFile(p) {
    return fs.readFileSync(p, 'utf8');
  },
  writeFile(p, s) {
    fs.writeFileSync(p, s, { encoding: 'utf8', mode: 0o600 });
  },
  mkdirp(p) {
    fs.mkdirSync(p, { recursive: true, mode: 0o700 });
  },
  unlink(p) {
    fs.unlinkSync(p);
  },
};

/** Backoff ladder when the upstream Retry-After is missing or zero (common on the usage API). */
export const COOLDOWN_BACKOFF_MS = [60_000, 120_000, 300_000, 600_000, 900_000];

function cooldownFile(name, home, env) {
  return path.join(cacheDir(home, env), `${name}.cooldown.json`);
}

/**
 * Active rate-limit cooldown for a network resource (e.g. `claude-usage`).
 * Returns null when no cooldown is in effect.
 */
export function readCooldown(name, { home, env = process.env, now = Date.now(), io = fsIo } = {}) {
  let raw;
  try {
    raw = io.readFile(cooldownFile(name, home, env));
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.until !== 'number') return null;
  if (parsed.until <= now) return null;
  return {
    until: parsed.until,
    hits: typeof parsed.hits === 'number' ? parsed.hits : 1,
    remainingMs: parsed.until - now,
  };
}

/**
 * Record a rate-limit hit. Uses Retry-After seconds when > 0; otherwise walks the backoff ladder.
 * @returns {{ until: number, hits: number, delayMs: number }}
 */
export function noteCooldown(
  name,
  { home, env = process.env, now = Date.now(), retryAfterSec = null, io = fsIo } = {},
) {
  let prevHits = 0;
  try {
    const prev = JSON.parse(io.readFile(cooldownFile(name, home, env)));
    if (typeof prev?.hits === 'number') prevHits = prev.hits;
  } catch {
    /* first hit */
  }
  const hits = prevHits + 1;
  let delayMs;
  if (typeof retryAfterSec === 'number' && retryAfterSec > 0) {
    delayMs = Math.min(Math.max(retryAfterSec, 1) * 1000, 15 * 60_000);
  } else {
    delayMs = COOLDOWN_BACKOFF_MS[Math.min(hits - 1, COOLDOWN_BACKOFF_MS.length - 1)];
  }
  const until = now + delayMs;
  try {
    io.mkdirp(cacheDir(home, env));
    io.writeFile(
      cooldownFile(name, home, env),
      `${JSON.stringify({ until, hits, savedAt: now })}\n`,
    );
  } catch {
    /* best-effort */
  }
  return { until, hits, delayMs };
}

export function clearCooldown(name, { home, env = process.env, io = fsIo } = {}) {
  const file = cooldownFile(name, home, env);
  try {
    if (typeof io.unlink === 'function') io.unlink(file);
    else fs.unlinkSync(file);
  } catch {
    /* already gone */
  }
}
