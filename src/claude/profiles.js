import fs from 'node:fs';
import path from 'node:path';
import { standardConfigDir } from './keychain.js';

/** Markers that distinguish a real Claude Code config dir from any other `~/.claude-*` dir. */
const CONFIG_MARKERS = ['.claude.json', 'settings.json', 'projects', 'statsig', 'history.jsonl'];

function looksLikeConfigDir(dir, io) {
  return CONFIG_MARKERS.some((m) => io.exists(path.join(dir, m)));
}

export const nodeIo = {
  exists: (p) => fs.existsSync(p),
  readDir: (p) => {
    try {
      return fs.readdirSync(p, { withFileTypes: true });
    } catch {
      return [];
    }
  },
  isDir: (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  readJson: (p) => {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return null;
    }
  },
  mtime: (p) => {
    try {
      return fs.statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  },
};

/**
 * Find every Claude Code config dir on this machine: the standard `~/.claude`, any
 * sibling `~/.claude-*` that carries config-dir markers, whatever CLAUDE_CONFIG_DIR
 * currently points at, and any explicit overrides.
 *
 * `extraDirs` comes from `--claude-dir` / `HUD_CLAUDE_CONFIG_DIRS` and is never filtered
 * by the marker check — an explicit override is the escape hatch for a dir discovery misses.
 */
export function discoverConfigDirs({ home, env = process.env, extraDirs = [], io = nodeIo } = {}) {
  const standard = standardConfigDir(home);
  const found = new Map();
  const add = (dir, { forced = false } = {}) => {
    const norm = path.resolve(dir).normalize('NFC');
    if (found.has(norm)) return;
    if (!io.isDir(norm)) return;
    if (!forced && !looksLikeConfigDir(norm, io)) return;
    found.set(norm, { dir: norm, isStandard: norm === standard });
  };

  add(standard, { forced: io.isDir(standard) });
  for (const entry of io.readDir(home)) {
    if (entry.isDirectory() && entry.name.startsWith('.claude-')) add(path.join(home, entry.name));
  }
  if (env.CLAUDE_CONFIG_DIR) add(env.CLAUDE_CONFIG_DIR, { forced: true });
  for (const d of extraDirs) add(d, { forced: true });

  return [...found.values()];
}

/**
 * Account identity for a config dir, read from its own `.claude.json`.
 * Claude Code stores that file at `<CLAUDE_CONFIG_DIR>/.claude.json`, or at
 * `~/.claude.json` when the variable is unset — so the standard dir has two possible homes.
 */
export function readIdentity({ dir, isStandard }, { home, io = nodeIo } = {}) {
  const candidates = isStandard
    ? [path.join(home, '.claude.json'), path.join(dir, '.claude.json')]
    : [path.join(dir, '.claude.json')];
  for (const file of candidates) {
    const json = io.readJson(file);
    const acct = json?.oauthAccount;
    if (!acct) continue;
    return {
      email: acct.emailAddress ?? null,
      accountUuid: acct.accountUuid ?? null,
      organizationName: acct.organizationName ?? null,
      organizationType: acct.organizationType ?? null,
      profileFetchedAt: typeof acct.profileFetchedAt === 'number' ? acct.profileFetchedAt : 0,
      identityFileMtime: io.mtime(file),
    };
  }
  return {
    email: null,
    accountUuid: null,
    organizationName: null,
    organizationType: null,
    profileFetchedAt: 0,
    identityFileMtime: 0,
  };
}

/**
 * One line per account, not one per directory. A machine accumulates stale or
 * duplicate config dirs; three lines for the same account is noise (and three
 * redundant API calls). Ranking uses only local metadata, so no Keychain item is
 * touched for a profile that loses.
 */
export function dedupeByAccount(profiles) {
  const groups = new Map();
  for (const p of profiles) {
    const key = p.accountUuid || p.email || p.dir;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const winners = [];
  for (const group of groups.values()) {
    const sorted = [...group].sort(
      (a, b) =>
        Number(b.isStandard) - Number(a.isStandard) ||
        b.profileFetchedAt - a.profileFetchedAt ||
        b.identityFileMtime - a.identityFileMtime ||
        a.dir.localeCompare(b.dir),
    );
    winners.push({ ...sorted[0], duplicatesHidden: sorted.length - 1 });
  }
  return winners;
}

export function buildProfiles({ home, env = process.env, extraDirs = [], allProfiles = false, io = nodeIo } = {}) {
  const dirs = discoverConfigDirs({ home, env, extraDirs, io });
  const profiles = dirs.map((d) => ({ ...d, ...readIdentity(d, { home, io }) }));
  return allProfiles ? profiles.map((p) => ({ ...p, duplicatesHidden: 0 })) : dedupeByAccount(profiles);
}
