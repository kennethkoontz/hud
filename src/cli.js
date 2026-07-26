import os from 'node:os';
import { claudeJson, claudeOk, collectClaude, formatClaude } from './sections/claude.js';
import { collectGitHub, formatGitHub, githubOk } from './sections/github.js';
import { collectSystem, formatSystem, systemOk } from './sections/system.js';
import { discoverConfigDirs } from './claude/profiles.js';
import { runTui } from './tui/app.js';
import { errMessage, withTimeout } from './util.js';

const SECTIONS = ['claude', 'github', 'system'];
// The system budget has to clear a cold disk survey (see src/system/disk.js); the warm
// path returns from cache in milliseconds, which is the case AC-4 cares about.
const TIMEOUTS = { claude: 12000, github: 12000, system: 90000 };

const HELP = `hud — Claude quota, GitHub activity, and machine stats in one view.

Usage:
  hud [section] [options]

  With no section on a terminal, hud opens a live dashboard that refreshes itself:
  machine stats every 2s, Claude quota every 60s, GitHub every 5m, disk usage every 30m.
  Keys: q (or Ctrl-C) quit, r refresh everything now, ? toggle the key line.
  Piped or redirected output falls back to the one-shot report.

Sections (always one-shot):
  claude          Claude Code quota per account (session and weekly windows)
  github          your GitHub activity over a window
  system          machine stats: live snapshot, dev processes, disk hogs

Options:
  --once          print all three sections once and exit, instead of the dashboard
  --json          structured output instead of the text report (implies --once)
  --days <n>      GitHub window in days (default 7)
  --all-profiles  list every Claude config dir, not one line per account
  --claude-dir <path>
                  add a Claude config dir discovery missed (repeatable)
  --refresh       rescan disk usage instead of using the cached figures
  --raw           include the untouched Claude quota payload in --json
  -h, --help      this text
  -V, --version   print the version

Environment:
  HUD_CLAUDE_CONFIG_DIRS   extra Claude config dirs, ':' or ',' separated
  XDG_CACHE_HOME           where the disk-usage cache lives (default ~/.cache)
  NO_COLOR                 turn off the dashboard's colour; one-shot output never has any

Credentials are read, never written: Claude quota uses the Keychain entry Claude Code
already created, GitHub uses \`gh auth token\`. hud writes nothing except its own cache.

Exit codes:
  0  at least one requested section reported
  1  every requested section failed
  2  bad usage (unknown flag or section)
`;

export function parseArgs(argv) {
  const opts = {
    section: null,
    json: false,
    once: false,
    help: false,
    version: false,
    days: 7,
    allProfiles: false,
    claudeDirs: [],
    refresh: false,
    raw: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--version' || a === '-V') opts.version = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--once') opts.once = true;
    else if (a === '--all-profiles') opts.allProfiles = true;
    else if (a === '--refresh') opts.refresh = true;
    else if (a === '--raw') opts.raw = true;
    else if (a === '--days' || a.startsWith('--days=')) {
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

/**
 * The dashboard is the default, but only when there is a terminal to draw on and nothing
 * asked for a single answer. Writing escape codes into a pipe or a log file helps nobody.
 */
export function wantsDashboard(opts, tty) {
  return Boolean(tty) && !opts.json && !opts.once && !opts.section;
}

function extraDirsFromEnv(env) {
  return (env.HUD_CLAUDE_CONFIG_DIRS || '')
    .split(/[:,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function main(
  argv,
  {
    env = process.env,
    out = console.log,
    err = console.error,
    version = '0.1.0',
    tty = Boolean(process.stdout.isTTY),
    tui = runTui,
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

  const home = os.homedir();
  const extraDirs = [...extraDirsFromEnv(env), ...opts.claudeDirs];

  if (wantsDashboard(opts, tty)) {
    return tui({
      env,
      home,
      version,
      days: opts.days,
      allProfiles: opts.allProfiles,
      extraDirs,
      refresh: opts.refresh,
    });
  }

  const wanted = opts.section ? [opts.section] : SECTIONS;

  const jobs = {};
  if (wanted.includes('claude')) {
    jobs.claude = withTimeout(
      collectClaude({ home, env, extraDirs, allProfiles: opts.allProfiles }),
      TIMEOUTS.claude,
      (e) => ({ profiles: [], error: e ? errMessage(e) : 'timed out reading Claude quota' }),
    );
  }
  if (wanted.includes('github')) {
    jobs.github = withTimeout(collectGitHub({ days: opts.days }), TIMEOUTS.github, (e) => ({
      days: opts.days,
      error: e ? errMessage(e) : 'timed out talking to GitHub',
    }));
  }
  if (wanted.includes('system')) {
    // Config-dir discovery is local and cheap; the disk survey needs it as a target list.
    const configDirs = discoverConfigDirs({ home, env, extraDirs }).map((d) => d.dir);
    jobs.system = withTimeout(
      collectSystem({ home, env, configDirs, refresh: opts.refresh }),
      TIMEOUTS.system,
      (e) => ({
        live: { platform: process.platform, loadAverage: os.loadavg(), cpus: os.cpus().length, uptimeSeconds: os.uptime(), memory: { totalBytes: os.totalmem(), usedBytes: os.totalmem() - os.freemem(), freePercent: null, compressedBytes: null }, disk: null, battery: null, thermal: null },
        processes: { error: e ? errMessage(e) : 'timed out' },
        disk: { targets: [], cached: false, savedAt: null },
      }),
    );
  }

  const keys = Object.keys(jobs);
  const settled = await Promise.all(keys.map((k) => jobs[k]));
  const results = Object.fromEntries(keys.map((k, i) => [k, settled[i]]));

  if (opts.json) {
    const payload = {};
    if (results.claude) payload.claude = claudeJson(results.claude, { includeRaw: opts.raw });
    if (results.github) payload.github = results.github;
    if (results.system) payload.system = results.system;
    out(JSON.stringify(opts.section ? payload[opts.section] : payload, null, 2));
  } else {
    const blocks = [];
    if (results.claude) blocks.push(formatClaude(results.claude).join('\n'));
    if (results.github) blocks.push(formatGitHub(results.github).join('\n'));
    if (results.system) blocks.push(formatSystem(results.system, { home }).join('\n'));
    out(blocks.join('\n\n'));
  }

  const ok =
    (results.claude ? claudeOk(results.claude) : false) ||
    (results.github ? githubOk(results.github) : false) ||
    (results.system ? systemOk(results.system) : false);
  return ok ? 0 : 1;
}
