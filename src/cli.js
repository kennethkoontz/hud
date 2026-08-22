import os from 'node:os';
import { readSectionCache, writeSectionCache } from './cache.js';
import { claudeJson, claudeOk, collectClaude, formatClaude } from './sections/claude.js';
import { collectGitHub, formatGitHub, githubOk } from './sections/github.js';
import { collectCodex, formatCodex, codexJson, codexOk } from './sections/codex.js';
import { collectGrok, formatGrok, grokJson, grokOk } from './sections/grok.js';
import { collectSystem, formatSystem, systemOk } from './sections/system.js';
import { discoverConfigDirs } from './claude/profiles.js';
import {
  clearFrame,
  createTheme,
  enterScreen,
  leaveScreen,
  renderTui,
  wantColor,
} from './tui.js';
import { errMessage, withTimeout } from './util.js';

const SECTIONS = ['claude', 'codex', 'grok', 'github', 'system'];
// The system budget has to clear a cold disk survey (see src/system/disk.js); the warm
// path returns from cache in milliseconds, which is the case AC-4 cares about.
const TIMEOUTS = { claude: 12000, codex: 12000, grok: 12000, github: 12000, system: 90000 };
const DEFAULT_INTERVAL_SEC = 30;

const HELP = `hud — Claude + Codex + Grok quota, GitHub activity, and machine stats in one view.

Usage:
  hud [section] [options]

Sections:
  (none)          all five sections
  claude          Claude Code quota per account (session and weekly windows)
  codex           Codex / ChatGPT plan rate limits
  grok            Grok CLI credit usage (weekly window + product breakdown)
  github          your GitHub activity over a window
  system          machine stats: live snapshot, dev processes, disk hogs

By default, on an interactive terminal hud opens a live TUI and redraws every ${DEFAULT_INTERVAL_SEC}s.
Keys: q quit, r refresh now, j/k or arrows scroll, Ctrl+D/U half-page, PgUp/PgDn page, g/G top/bottom.
Pipes, --json, and --once print plain text once and exit.

Options:
  --once          print once as plain text and exit (implied by --json and non-TTY stdout)
  --interval <n>  redraw every n seconds in the TUI (default ${DEFAULT_INTERVAL_SEC})
  --json          structured output instead of the text report (implies --once)
  --no-color      disable colour in the TUI (also honours NO_COLOR)
  --days <n>      GitHub window in days (default 7)
  --all-profiles  list every Claude config dir, not one line per account
  --claude-dir <path>
                  add a Claude config dir discovery missed (repeatable)
  --refresh       bypass caches (disk survey + network section caches)
  --raw           include untouched Claude/Codex/Grok quota payloads in --json
  -h, --help      this text
  -V, --version   print the version

Environment:
  HUD_CLAUDE_CONFIG_DIRS   extra Claude config dirs, ':' or ',' separated
  GROK_HOME                Grok config dir (default ~/.grok)
  CODEX_HOME               Codex config dir (default ~/.codex)
  XDG_CACHE_HOME           cache dir (default ~/.cache); holds disk + section caches
  NO_COLOR                 disable TUI colour when set
  FORCE_COLOR              force TUI colour when set

Credentials are read, never written: Claude uses the Keychain entry Claude Code already
created, Codex reads ~/.codex/auth.json, Grok reads ~/.grok/auth.json, GitHub uses
\`gh auth token\`. Tokens are never refreshed (a refresh would rotate and could break the
real CLI session). hud writes nothing except its own cache under XDG_CACHE_HOME/hud.

Network sections (claude, codex, grok, github) are cached briefly so relaunch and TUI ticks
stay snappy; the TUI paints progressively as each section lands. Press r or pass --refresh
to force a live fetch.

Exit codes:
  0  at least one requested section reported
  1  every requested section failed
  2  bad usage (unknown flag or section)
`;

export function parseArgs(argv) {
  const opts = {
    section: null,
    json: false,
    help: false,
    version: false,
    days: 7,
    allProfiles: false,
    claudeDirs: [],
    refresh: false,
    raw: false,
    once: false,
    interval: DEFAULT_INTERVAL_SEC,
    color: null, // null = auto, true/false = forced
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--version' || a === '-V') opts.version = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--all-profiles') opts.allProfiles = true;
    else if (a === '--refresh') opts.refresh = true;
    else if (a === '--raw') opts.raw = true;
    else if (a === '--once') opts.once = true;
    else if (a === '--no-color' || a === '--no-colour') opts.color = false;
    else if (a === '--color' || a === '--colour') opts.color = true;
    else if (a === '--interval' || a === '-n' || a.startsWith('--interval=')) {
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[(i += 1)];
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 3600) {
        return { error: `--interval needs a whole number of seconds between 1 and 3600 (got ${v ?? 'nothing'})` };
      }
      opts.interval = n;
    } else if (a === '--days' || a.startsWith('--days=')) {
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[(i += 1)];
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        return { error: `--days needs a whole number of days between 1 and 365 (got ${v ?? 'nothing'})` };
      }
      opts.days = n;
    } else if (a === '--claude-dir' || a.startsWith('--claude-dir=')) {
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[(i += 1)];
      if (!v) return { error: '--claude-dir needs a path' };
      opts.claudeDirs.push(v);
    } else if (a.startsWith('-')) {
      return { error: `unknown option: ${a}` };
    } else if (opts.section === null && SECTIONS.includes(a)) {
      opts.section = a;
    } else if (opts.section === null) {
      return { error: `unknown section: ${a} (expected one of ${SECTIONS.join(', ')})` };
    } else {
      return { error: `unexpected argument: ${a}` };
    }
  }
  return { opts };
}

function extraDirsFromEnv(env) {
  return (env.HUD_CLAUDE_CONFIG_DIRS || '')
    .split(/[:,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** True when we should stay open in the TUI instead of printing once. */
export function shouldWatch(opts, { isTTY = false } = {}) {
  if (opts.once || opts.json || opts.help || opts.version) return false;
  return Boolean(isTTY);
}

const NETWORK = new Set(['claude', 'codex', 'grok', 'github']);

function loadingPlaceholder(name, opts) {
  if (name === 'claude') return { profiles: [], loading: true };
  if (name === 'codex') return { dir: null, displayDir: null, windows: [], loading: true };
  if (name === 'grok') return { dir: null, displayDir: null, accounts: [], loading: true };
  if (name === 'github') return { days: opts.days, loading: true };
  return { loading: true };
}

function annotateCached(data, savedAt) {
  return { ...data, cached: true, cachedAt: savedAt, loading: false };
}

function sanitizeForCache(name, data) {
  if (!data || data.loading) return null;
  if (name === 'claude') return claudeJson(data, { includeRaw: false });
  if (name === 'codex') return codexJson(data, { includeRaw: false });
  if (name === 'grok') return grokJson(data, { includeRaw: false });
  if (name === 'github') {
    // Drop nothing credential-shaped; github section never carries a token.
    const { loading, cached, cachedAt, ...rest } = data;
    return rest;
  }
  return null;
}

/**
 * Resolve `true` if `signal` aborts before `jobs` settle, `false` otherwise.
 * Used so quit isn't held hostage to in-flight collection; the remaining jobs
 * settle (or time out) in the background.
 */
export function waitForAbort(jobs, signal) {
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(true), { once: true });
    Promise.all(jobs).then(() => resolve(false));
  });
}

/**
 * Collect wanted sections. Network sections use a short disk cache and optional
 * stale-while-revalidate. `onUpdate(partial)` fires after the cache seed and again
 * each time a live fetch settles — the TUI paints progressively off that.
 *
 * `signal`: when it aborts mid-collection (quit / SIGINT), resolves immediately with
 * whatever has settled so far. The remaining jobs settle in the background; their only
 * side effects are the cache-seeded paints (guarded off after quit) and writes to hud's
 * own cache dir.
 */
export async function collectAll(
  opts,
  { home, env, refresh = false, diskRefresh = false, onUpdate, signal, now = Date.now } = {},
) {
  const extraDirs = [...extraDirsFromEnv(env), ...opts.claudeDirs];
  const wanted = opts.section ? [opts.section] : SECTIONS;
  const results = {};
  const clock = typeof now === 'function' ? now : () => now;

  const emit = () => onUpdate?.({ ...results });

  const cacheOpts = (name) => ({
    home,
    env,
    now: clock(),
    variant: name === 'github' ? `d${opts.days}` : name === 'claude' && opts.allProfiles ? 'all' : undefined,
  });

  const sectionUsable = (name, data) => {
    if (!data || data.loading) return false;
    if (name === 'claude') return claudeOk(data);
    if (name === 'codex') return codexOk(data);
    if (name === 'grok') return grokOk(data);
    if (name === 'github') return githubOk(data);
    return !data.error;
  };

  /** Only seed/retain cache entries that actually have live numbers — never a cached 429. */
  const goodHit = (name) => {
    const hit = readSectionCache(name, cacheOpts(name));
    if (!hit || !sectionUsable(name, hit.data)) return null;
    return hit;
  };

  // 1) Synchronous cache seed so the first paint can happen before any await.
  for (const name of wanted) {
    if (!NETWORK.has(name)) continue;
    const hit = goodHit(name);
    if (!hit) {
      results[name] = loadingPlaceholder(name, opts);
      continue;
    }
    results[name] = annotateCached(hit.data, hit.savedAt);
  }
  emit();

  // 2) Kick off live work. Fresh *good* cache → skip network unless --refresh / r.
  const jobs = [];

  const runNetwork = (name, fetcher) => {
    if (!wanted.includes(name)) return;
    const hit = goodHit(name);
    if (!refresh && hit?.fresh) return; // already seeded, still fresh
    jobs.push(
      (async () => {
        const data = await fetcher();
        // On rate-limit / outage, keep the last good cache instead of blanking the panel.
        if (!sectionUsable(name, data)) {
          const fallback = hit || goodHit(name);
          if (fallback) {
            const why =
              data.error ||
              data.profiles?.find((p) => p.error)?.error ||
              data.accounts?.find((a) => a.error)?.error ||
              'fetch failed';
            results[name] = {
              ...annotateCached(fallback.data, fallback.savedAt),
              staleError: why,
            };
            emit();
            return;
          }
        }
        results[name] = { ...data, cached: false, loading: false };
        const clean = sanitizeForCache(name, results[name]);
        // Never persist a failure payload — that would sticky-cache a 429 for the whole TTL.
        if (clean && sectionUsable(name, data)) writeSectionCache(name, clean, cacheOpts(name));
        emit();
      })(),
    );
  };

  runNetwork('claude', () =>
    withTimeout(
      collectClaude({ home, env, extraDirs, allProfiles: opts.allProfiles }),
      TIMEOUTS.claude,
      (e) => ({ profiles: [], error: e ? errMessage(e) : 'timed out reading Claude quota' }),
    ),
  );
  runNetwork('codex', () =>
    withTimeout(collectCodex({ home, env }), TIMEOUTS.codex, (e) => ({
      dir: null,
      displayDir: null,
      windows: [],
      error: e ? errMessage(e) : 'timed out reading Codex usage',
    })),
  );
  runNetwork('grok', () =>
    withTimeout(collectGrok({ home, env }), TIMEOUTS.grok, (e) => ({
      dir: null,
      displayDir: null,
      accounts: [],
      error: e ? errMessage(e) : 'timed out reading Grok usage',
    })),
  );
  runNetwork('github', () =>
    withTimeout(collectGitHub({ days: opts.days }), TIMEOUTS.github, (e) => ({
      days: opts.days,
      error: e ? errMessage(e) : 'timed out talking to GitHub',
    })),
  );

  if (wanted.includes('system')) {
    jobs.push(
      (async () => {
        const configDirs = discoverConfigDirs({ home, env, extraDirs }).map((d) => d.dir);
        const data = await withTimeout(
          collectSystem({ home, env, configDirs, refresh: diskRefresh }),
          TIMEOUTS.system,
          (e) => ({
            live: {
              platform: process.platform,
              loadAverage: os.loadavg(),
              cpus: os.cpus().length,
              uptimeSeconds: os.uptime(),
              memory: {
                totalBytes: os.totalmem(),
                usedBytes: os.totalmem() - os.freemem(),
                freePercent: null,
                compressedBytes: null,
              },
              disk: null,
              battery: null,
              thermal: null,
            },
            processes: { error: e ? errMessage(e) : 'timed out' },
            disk: { targets: [], cached: false, savedAt: null },
          }),
        );
        results.system = data;
        emit();
      })(),
    );
  }

  if (signal) {
    // Quit (q / SIGINT) before or while collecting: hand back what has settled so far.
    const aborted = signal.aborted || (await waitForAbort(jobs, signal));
    if (aborted) return results;
  }
  await Promise.all(jobs);
  return results;
}

function renderText(results, { home }) {
  const blocks = [];
  if (results.claude) blocks.push(formatClaude(results.claude).join('\n'));
  if (results.codex) blocks.push(formatCodex(results.codex).join('\n'));
  if (results.grok) blocks.push(formatGrok(results.grok).join('\n'));
  if (results.github) blocks.push(formatGitHub(results.github).join('\n'));
  if (results.system) blocks.push(formatSystem(results.system, { home }).join('\n'));
  return blocks.join('\n\n');
}

function renderJson(results, opts) {
  const payload = {};
  if (results.claude) payload.claude = claudeJson(results.claude, { includeRaw: opts.raw });
  if (results.codex) payload.codex = codexJson(results.codex, { includeRaw: opts.raw });
  if (results.grok) payload.grok = grokJson(results.grok, { includeRaw: opts.raw });
  if (results.github) payload.github = results.github;
  if (results.system) payload.system = results.system;
  return JSON.stringify(opts.section ? payload[opts.section] : payload, null, 2);
}

function exitCodeFor(results) {
  const ok =
    (results.claude ? claudeOk(results.claude) : false) ||
    (results.codex ? codexOk(results.codex) : false) ||
    (results.grok ? grokOk(results.grok) : false) ||
    (results.github ? githubOk(results.github) : false) ||
    (results.system ? systemOk(results.system) : false);
  return ok ? 0 : 1;
}

function defaultSleep(ms, { signal } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);
    const onAbort = () => {
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function termSize(stdout) {
  return {
    width: Number(stdout?.columns) > 0 ? stdout.columns : 100,
    height: Number(stdout?.rows) > 0 ? stdout.rows : 40,
  };
}

/**
 * Parse one raw-mode key event from `s` starting at `i`.
 * Returns { kind, n } where n is how many chars consumed, or null if incomplete/unknown ESC.
 */
export function parseKey(s, i = 0) {
  if (i >= s.length) return null;
  const ch = s[i];
  if (ch === 'q' || ch === 'Q' || ch === '\x03') return { kind: 'quit', n: 1 };
  if (ch === 'r' || ch === 'R' || ch === ' ') return { kind: 'refresh', n: 1 };
  if (ch === 'j') return { kind: 'scroll', delta: 1, n: 1 };
  if (ch === 'k') return { kind: 'scroll', delta: -1, n: 1 };
  if (ch === 'g') return { kind: 'scroll', to: 'home', n: 1 };
  if (ch === 'G') return { kind: 'scroll', to: 'end', n: 1 };
  // Ctrl+F / Ctrl+B — page down / page up (emacs-ish, works without CSI).
  if (ch === '\x06') return { kind: 'scroll', to: 'pageDown', n: 1 };
  if (ch === '\x02') return { kind: 'scroll', to: 'pageUp', n: 1 };
  // Ctrl+D / Ctrl+U — half-page down / up (vim-ish).
  if (ch === '\x04') return { kind: 'scroll', to: 'halfDown', n: 1 };
  if (ch === '\x15') return { kind: 'scroll', to: 'halfUp', n: 1 };
  if (ch !== '\x1b') return { kind: 'other', n: 1 };

  const rest = s.slice(i);
  // Incomplete escape — wait for more bytes (caller should buffer).
  if (rest.length === 1) return { kind: 'incomplete', n: 0 };
  // SS3 arrows (application cursor keys): ESC O A/B/C/D
  if (rest.startsWith('\x1bOA')) return { kind: 'scroll', delta: -1, n: 3 };
  if (rest.startsWith('\x1bOB')) return { kind: 'scroll', delta: 1, n: 3 };
  if (rest.startsWith('\x1bOH')) return { kind: 'scroll', to: 'home', n: 3 };
  if (rest.startsWith('\x1bOF')) return { kind: 'scroll', to: 'end', n: 3 };
  // CSI sequences: ESC [ ...
  if (rest[1] === '[') {
    if (rest.length === 2) return { kind: 'incomplete', n: 0 };
    if (rest.startsWith('\x1b[A')) return { kind: 'scroll', delta: -1, n: 3 };
    if (rest.startsWith('\x1b[B')) return { kind: 'scroll', delta: 1, n: 3 };
    if (rest.startsWith('\x1b[5~')) return { kind: 'scroll', to: 'pageUp', n: 4 };
    if (rest.startsWith('\x1b[6~')) return { kind: 'scroll', to: 'pageDown', n: 4 };
    if (rest.startsWith('\x1b[H') || rest.startsWith('\x1b[1~')) {
      return { kind: 'scroll', to: 'home', n: rest.startsWith('\x1b[1~') ? 4 : 3 };
    }
    if (rest.startsWith('\x1b[F') || rest.startsWith('\x1b[4~')) {
      return { kind: 'scroll', to: 'end', n: rest.startsWith('\x1b[4~') ? 4 : 3 };
    }
    // Mouse wheel (1000/1006 reporting). xterm button 64=up, 65=down.
    // SGR: ESC [ < btn ; x ; y M/m
    const sgr = rest.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
    if (sgr) {
      const btn = Number(sgr[1]);
      const n = sgr[0].length;
      if (btn === 64) return { kind: 'scroll', delta: -3, n };
      if (btn === 65) return { kind: 'scroll', delta: 3, n };
      return { kind: 'other', n };
    }
    // Consume unknown CSI through final byte (0x40–0x7E) so we don't desync.
    for (let j = 2; j < rest.length; j += 1) {
      const c = rest.charCodeAt(j);
      if (c >= 0x40 && c <= 0x7e) return { kind: 'other', n: j + 1 };
    }
    return { kind: 'incomplete', n: 0 };
  }
  // Lone ESC or unknown — drop the ESC.
  return { kind: 'other', n: 1 };
}

/**
 * Attach raw-mode key handlers. Returns a cleanup fn.
 * q / Ctrl+C → onQuit; r → onRefresh; j/k/arrows/Ctrl+D/U/PgUp/PgDn/g/G → onScroll.
 * Injectable stdin for tests.
 */
export function attachKeys(stdin, { onQuit, onRefresh, onScroll } = {}) {
  if (!stdin || typeof stdin.on !== 'function') return () => {};
  const wasRaw = Boolean(stdin.isRaw);
  if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
    try {
      stdin.setRawMode(true);
    } catch {
      /* non-TTY duplex mocks */
    }
  }
  if (typeof stdin.resume === 'function') stdin.resume();

  let buf = '';
  const onData = (chunk) => {
    buf += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    let i = 0;
    while (i < buf.length) {
      const key = parseKey(buf, i);
      if (!key || key.kind === 'incomplete') break;
      i += key.n;
      if (key.kind === 'quit') onQuit?.();
      else if (key.kind === 'refresh') onRefresh?.();
      else if (key.kind === 'scroll') onScroll?.(key);
    }
    buf = buf.slice(i);
    // Guard against a stuck partial escape eating memory.
    if (buf.length > 64) buf = '';
  };
  stdin.on('data', onData);
  return () => {
    stdin.off?.('data', onData);
    if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
      try {
        stdin.setRawMode(wasRaw);
      } catch {
        /* ignore */
      }
    }
    if (typeof stdin.pause === 'function') stdin.pause();
  };
}

/**
 * @param {string[]} argv
 * @param {object} [deps]
 */
export async function main(
  argv,
  {
    env = process.env,
    out = console.log,
    err = console.error,
    version = '0.1.0',
    stdout = process.stdout,
    stdin = process.stdin,
    home: homeOverride = os.homedir(),
    sleep = defaultSleep,
    signal,
    now = () => new Date(),
  } = {},
) {
  const { opts, error } = parseArgs(argv);
  if (error) {
    err(`hud: ${error}`);
    err('Try `hud --help`.');
    return 2;
  }
  if (opts.help) {
    out(HELP.trimEnd());
    return 0;
  }
  if (opts.version) {
    out(version);
    return 0;
  }

  const home = homeOverride;
  const watch = shouldWatch(opts, { isTTY: Boolean(stdout?.isTTY) });
  const theme = createTheme({
    color: wantColor({ env, isTTY: Boolean(stdout?.isTTY), flag: opts.color }),
  });

  // stop = quit the loop; wake = abort the current sleep (r / resize) without quitting.
  let stop = signal;
  let controller = null;
  let wakeController = null;
  // --refresh on the CLI, or `r` in the TUI, bypasses section + disk caches once.
  let forceNetwork = Boolean(opts.refresh);
  let scrollOffset = 0;
  let lastResults = null;
  const cleanups = [];

  /** Fresh per-sleep controller so `r` can abort the wait without killing the loop. */
  const armWake = () => {
    wakeController = new AbortController();
    if (stop?.aborted) wakeController.abort();
    else if (stop) {
      const onStop = () => wakeController.abort();
      stop.addEventListener('abort', onStop, { once: true });
      return () => stop.removeEventListener('abort', onStop);
    }
    return () => {};
  };

  const paint = (results) => {
    // A job that settles after quit must not repaint into the restored terminal.
    if (!watch || stop?.aborted) return;
    lastResults = results;
    const { width, height } = termSize(stdout);
    clearFrame(stdout);
    const frame = renderTui(results, {
      home,
      width,
      height,
      interval: opts.interval,
      now: now(),
      theme,
      version,
      scrollOffset,
    });
    scrollOffset = frame.scroll;
    if (typeof stdout.write === 'function') stdout.write(`${frame.text}\n`);
    else out(frame.text);
  };

  const applyScroll = (key) => {
    const { height } = termSize(stdout);
    const page = Math.max(1, height - 4);
    const half = Math.max(1, Math.floor(page / 2));
    if (key.to === 'home') scrollOffset = 0;
    else if (key.to === 'end') scrollOffset = Number.MAX_SAFE_INTEGER;
    else if (key.to === 'pageUp') scrollOffset -= page;
    else if (key.to === 'pageDown') scrollOffset += page;
    else if (key.to === 'halfUp') scrollOffset -= half;
    else if (key.to === 'halfDown') scrollOffset += half;
    else scrollOffset += Number(key.delta) || 0;
    if (scrollOffset < 0) scrollOffset = 0;
    if (lastResults) paint(lastResults);
  };

  if (watch) {
    // Always own the stop controller so q / signals can abort even if the caller
    // also handed us an external signal (tests chain onto it below).
    controller = new AbortController();
    stop = controller.signal;
    if (signal) {
      if (signal.aborted) controller.abort();
      else {
        const relay = () => controller.abort();
        signal.addEventListener('abort', relay, { once: true });
        cleanups.push(() => signal.removeEventListener('abort', relay));
      }
    }
    const quit = () => {
      controller.abort();
      wakeController?.abort();
    };

    if (typeof process !== 'undefined' && process.on) {
      const onSig = () => quit();
      process.on('SIGINT', onSig);
      process.on('SIGTERM', onSig);
      cleanups.push(() => {
        process.off('SIGINT', onSig);
        process.off('SIGTERM', onSig);
      });
    }

    cleanups.push(
      attachKeys(stdin, {
        onQuit: quit,
        onRefresh: () => {
          forceNetwork = true;
          wakeController?.abort();
        },
        onScroll: applyScroll,
      }),
    );

    if (typeof process !== 'undefined' && process.on) {
      // Resize: repaint with the new geometry (clamps scroll) without a network round-trip.
      const onWinch = () => {
        if (lastResults) paint(lastResults);
        wakeController?.abort();
      };
      process.on('SIGWINCH', onWinch);
      cleanups.push(() => process.off('SIGWINCH', onWinch));
    }

    enterScreen(stdout);
    // Enable SGR mouse wheel reports so trackpads can scroll; leaveScreen clears the alt buffer.
    if (typeof stdout.write === 'function') stdout.write('\x1b[?1006h\x1b[?1000h');
    cleanups.push(() => {
      if (typeof stdout.write === 'function') stdout.write('\x1b[?1000l\x1b[?1006l');
    });
    cleanups.push(() => leaveScreen(stdout));
  }

  let code = 1;
  try {
    while (true) {
      if (stop?.aborted) break;

      const forced = forceNetwork;
      forceNetwork = false;
      // `r` busts network section caches only; `--refresh` also rescans disk (slow).
      const results = await collectAll(opts, {
        home,
        env,
        refresh: forced,
        diskRefresh: forced && opts.refresh,
        onUpdate: watch ? paint : undefined,
        // Quitting mid-tick must not hold the exit hostage to in-flight fetches/scans.
        signal: watch ? stop : undefined,
      });
      code = exitCodeFor(results);
      if (stop?.aborted) break; // quit while collecting: tear down now, partial frame is the last paint

      if (opts.json) {
        out(renderJson(results, opts));
      } else if (watch) {
        paint(results); // final frame (onUpdate may have painted already)
      } else {
        out(renderText(results, { home }));
      }

      if (!watch) break;

      const disarm = armWake();
      await sleep(opts.interval * 1000, { signal: wakeController?.signal || stop });
      disarm();
      if (stop?.aborted) break;
    }
  } finally {
    while (cleanups.length) {
      try {
        cleanups.pop()();
      } catch {
        /* best-effort restore */
      }
    }
  }

  return code;
}
