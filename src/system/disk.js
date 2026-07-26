import fs from 'node:fs';
import path from 'node:path';
import { run } from '../util.js';

export const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
/** How long a survey that left targets unmeasured is trusted before it is worth redoing. */
export const PARTIAL_TTL_MS = 5 * 60 * 1000;
// A cache directory of tens of GB takes ~25s to walk, so the cold-run budget has to clear
// that or the biggest target — the one the captain most wants to see — is never measured.
// This cost is paid once per TTL; --refresh doubles it for a deliberate rescan.
const PER_TARGET_TIMEOUT = 30000;
const FIND_TIMEOUT = 8000;
const NODE_MODULES_TIMEOUT = 30000;
const MAX_NODE_MODULES_DIRS = 300;

/** `du -s -x -k` output → `{ path: bytes }`. Sizes are 1K blocks. */
export function parseDu(stdout) {
  const out = {};
  for (const line of stdout.split('\n')) {
    const m = line.match(/^(\d+)\s+(.*)$/);
    if (m) out[m[2].trim()] = Number(m[1]) * 1024;
  }
  return out;
}

export function cacheFile(home, env = process.env) {
  const base = env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(base, 'hud', 'disk.json');
}

/** True if any target came back unmeasured, so the survey is worth repeating sooner. */
export function isPartial(cache) {
  return Boolean(cache?.targets?.some((t) => t.bytes === null));
}

/**
 * A survey that measured everything is good for the full TTL. One that did not is only
 * good for `partialTtlMs`: a `du` that times out writes `bytes: null`, and on a *cold*
 * cache there is no earlier figure for `mergeStale` to fall back on, so caching that for
 * the full TTL freezes "not measured" over the two targets the survey exists to report.
 */
export function isFresh(cache, { ttlMs = DEFAULT_TTL_MS, partialTtlMs = PARTIAL_TTL_MS, now = Date.now() } = {}) {
  if (!cache || typeof cache.savedAt !== 'number') return false;
  const age = now - cache.savedAt;
  return age < (isPartial(cache) ? Math.min(partialTtlMs, ttlMs) : ttlMs);
}

/**
 * A target that timed out this run must not overwrite a good number from the last one:
 * caching the failure would hide the biggest disk consumer for a whole TTL. Keep the
 * previous figure and say it is old.
 */
export function mergeStale(fresh, previous = []) {
  const prior = new Map(previous.map((t) => [t.label, t]));
  return fresh.map((t) => {
    if (t.bytes !== null) return t;
    const p = prior.get(t.label);
    if (!p || typeof p.bytes !== 'number') return t;
    return { ...p, bytes: p.bytes, note: `previous measurement — ${t.note ?? 'not measured'} this run` };
  });
}

function readCache(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeCache(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  } catch {
    /* a cache we cannot write is not an error worth surfacing */
  }
}

async function measure(label, targetPath, exec, timeout = PER_TARGET_TIMEOUT) {
  const res = await exec('du', ['-s', '-x', '-k', targetPath], { timeout });
  if (!res.ok) {
    const why = res.reason === 'timed out' ? 'not measured (timed out)' : 'not measured';
    // du exits non-zero on permission warnings but still prints a total; use it if present.
    const parsed = parseDu(res.stdout);
    const bytes = parsed[targetPath] ?? Object.values(parsed)[0];
    if (typeof bytes === 'number') return { label, path: targetPath, bytes, note: 'some paths unreadable' };
    return { label, path: targetPath, bytes: null, note: why };
  }
  const parsed = parseDu(res.stdout);
  const bytes = parsed[targetPath] ?? Object.values(parsed)[0] ?? null;
  return { label, path: targetPath, bytes, note: null };
}

async function measureNodeModules(root, exec, timeout = NODE_MODULES_TIMEOUT) {
  const label = 'node_modules under ~/workspace';
  const found = await exec('find', [root, '-maxdepth', '4', '-type', 'd', '-name', 'node_modules', '-prune', '-print'], {
    timeout: FIND_TIMEOUT,
  });
  const dirs = found.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  if (dirs.length === 0) {
    const note = found.ok ? null : 'not measured (search timed out)';
    return { label, path: root, bytes: found.ok ? 0 : null, count: 0, note };
  }
  const capped = dirs.slice(0, MAX_NODE_MODULES_DIRS);
  const res = await exec('du', ['-s', '-x', '-k', ...capped], { timeout });
  const parsed = parseDu(res.stdout);
  const bytes = Object.values(parsed).reduce((a, b) => a + b, 0);
  const notes = [];
  if (!res.ok && bytes === 0) return { label, path: root, bytes: null, count: capped.length, note: 'not measured (timed out)' };
  if (!res.ok) notes.push('partial');
  if (dirs.length > capped.length) notes.push(`first ${capped.length} of ${dirs.length} dirs`);
  return { label, path: root, bytes, count: capped.length, note: notes.length ? notes.join(', ') : null };
}

/**
 * Bounded disk survey of the places that actually grow. Never scans the whole home or
 * filesystem: fixed target list, `-x` to stay on one filesystem, capped find depth, and a
 * per-target timeout after which that target reports "not measured" instead of hanging.
 */
export async function collectDisk({
  home,
  env = process.env,
  configDirs = [],
  exec = run,
  refresh = false,
  ttlMs = DEFAULT_TTL_MS,
  now = () => Date.now(),
} = {}) {
  const file = cacheFile(home, env);
  const previous = readCache(file);
  if (!refresh && isFresh(previous, { ttlMs, now: now() })) return { ...previous, cached: true };

  const exists = (p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  };

  const simple = [
    ...configDirs.map((d) => [`Claude config ${path.basename(d)}`, d]),
    ['~/.treehouse', path.join(home, '.treehouse')],
    ['~/Library/Caches', path.join(home, 'Library', 'Caches')],
    ['Docker disk image', dockerImage(home, exists)],
  ].filter(([, p]) => p && exists(p));

  // A first-ever survey gets the same generous budget as `--refresh`. `du` over a large
  // cache directory measures within a few seconds of PER_TARGET_TIMEOUT, so the normal
  // budget is a coin toss — and losing it costs nothing when `mergeStale` can fall back on
  // an earlier figure, but leaves the target permanently unmeasured when it cannot.
  const budget = refresh || !previous ? PER_TARGET_TIMEOUT * 2 : PER_TARGET_TIMEOUT;
  const workspace = path.join(home, 'workspace');
  const jobs = simple.map(([label, p]) => measure(label, p, exec, budget));
  if (exists(workspace)) jobs.push(measureNodeModules(workspace, exec, budget));

  const targets = mergeStale(await Promise.all(jobs), previous?.targets ?? []);
  targets.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1));
  const result = { savedAt: now(), targets };
  writeCache(file, result);
  return { ...result, cached: false };
}

function dockerImage(home, exists) {
  const candidates = [
    path.join(home, 'Library', 'Containers', 'com.docker.docker', 'Data', 'vms', '0', 'data', 'Docker.raw'),
    path.join(home, 'Library', 'Containers', 'com.docker.docker', 'Data', 'vms', '0', 'Docker.raw'),
    path.join(home, '.docker', 'desktop', 'vms', '0', 'data', 'Docker.raw'),
  ];
  return candidates.find(exists) ?? null;
}
