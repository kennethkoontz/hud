import os from 'node:os';
import { discoverConfigDirs } from '../claude/profiles.js';
import { collectClaude } from '../sections/claude.js';
import { collectGitHub } from '../sections/github.js';
import { collectDisk } from '../system/disk.js';
import { collectLive } from '../system/live.js';
import { collectProcesses } from '../system/processes.js';
import { errMessage } from '../util.js';
import { DISK_TTL_MS, INTERVALS, TICK_MS, TIMEOUTS } from './config.js';
import { layout } from './layout.js';
import { colorEnabled, paintLine } from './paint.js';
import { createScheduler } from './scheduler.js';
import { createTerminal } from './screen.js';

/**
 * One entry per refresh cadence. `system` pairs the two cheap local reads; `disk` is split
 * out from the one-shot report's Machine section because it costs seconds, not milliseconds,
 * and must not ride the 2-second timer.
 *
 * Every fetcher resolves — never rejects — and signals failure with a top-level `error`
 * string, which is the shape `collectGitHub` and `collectClaude` already use.
 */
export const FETCHERS = {
  system: async () => {
    const [live, processes] = await Promise.all([collectLive(), collectProcesses()]);
    return { live, processes };
  },
  claude: (ctx) =>
    collectClaude({ home: ctx.home, env: ctx.env, extraDirs: ctx.extraDirs, allProfiles: ctx.allProfiles }),
  github: (ctx) => collectGitHub({ days: ctx.days }),
  disk: (ctx) =>
    collectDisk({
      home: ctx.home,
      env: ctx.env,
      // Rediscovered per survey so a config dir added while the dashboard is open is picked up.
      configDirs: discoverConfigDirs({ home: ctx.home, env: ctx.env, extraDirs: ctx.extraDirs }).map((d) => d.dir),
      refresh: ctx.refresh,
      ttlMs: DISK_TTL_MS,
    }),
};

/**
 * The dashboard. Resolves with an exit code once the captain quits.
 *
 * The loop never awaits a fetch: a tick starts whatever the scheduler says is due and
 * repaints from whatever state exists right now, so a hung request costs a stale marker
 * and nothing else. Fetches are bounded by `TIMEOUTS`; failures back off in the scheduler.
 */
export function runTui({
  env = process.env,
  home = os.homedir(),
  version = '0.0.0',
  days = 7,
  allProfiles = false,
  extraDirs = [],
  refresh = false,
  stdout = process.stdout,
  stdin = process.stdin,
  clock = () => Date.now(),
  fetchers = FETCHERS,
  exit = (code) => process.exit(code),
  errorOut = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  return new Promise((resolve) => {
    const sources = Object.keys(fetchers).map((key) => ({ key, intervalMs: INTERVALS[key] }));
    const scheduler = createScheduler({ sources, now: clock() });
    const color = colorEnabled(env, Boolean(stdout.isTTY));

    let showHelp = false;
    // `--refresh` on the command line seeds the first survey; `r` sets it again.
    let forceDisk = refresh;
    let timer = null;
    let finished = false;

    const terminal = createTerminal({ stdout, stdin, onKey, onResize, onSignal, onFatal });

    function begin(key, at) {
      scheduler.start(key, at);
      const ctx = { env, home, days, allProfiles, extraDirs, refresh: key === 'disk' && forceDisk };
      if (key === 'disk') forceDisk = false;
      guard(key, ctx).then((result) => {
        const settledAt = clock();
        if (result && typeof result.error === 'string') scheduler.fail(key, result.error, settledAt);
        else scheduler.succeed(key, result, settledAt);
      });
    }

    /**
     * Bounded, always-resolving fetch. The timer is unref'd so a survey still running when
     * the captain quits cannot hold the process open waiting for a deadline it no longer needs.
     */
    function guard(key, ctx) {
      return new Promise((settle) => {
        const deadline = setTimeout(() => settle({ error: 'timed out' }), TIMEOUTS[key]);
        deadline.unref?.();
        const done = (value) => {
          clearTimeout(deadline);
          settle(value);
        };
        let started;
        try {
          started = Promise.resolve(fetchers[key](ctx));
        } catch (err) {
          done({ error: errMessage(err) });
          return;
        }
        started.then(done, (err) => done({ error: errMessage(err) }));
      });
    }

    function tick() {
      const at = clock();
      for (const key of scheduler.due(at).keys) begin(key, at);
      draw(at);
    }

    function draw(at = clock()) {
      if (!terminal.active) return;
      const { width, height } = terminal.size();
      const view = { sources: scheduler.snapshot(), home, days, version };
      const lines = layout(view, { width, height, now: at, showHelp });
      terminal.render(lines.map((line) => paintLine(line, { color, width })));
    }

    function onKey(key) {
      if (key === 'q' || key === 'Q') finish(0);
      else if (key === 'r' || key === 'R') {
        forceDisk = true;
        scheduler.forceAll(clock());
        tick();
      } else if (key === '?') {
        showHelp = !showHelp;
        draw();
      }
      // Anything else is ignored; this is a display, not a navigator.
    }

    function onResize() {
      draw();
    }

    function onSignal(sig) {
      // Ctrl-C is a documented quit key, so it exits 0 like `q`. SIGTERM and SIGHUP are
      // external terminations and use the conventional 128+signal codes — and they must
      // call exit explicitly, because handling the signal suppresses the default kill.
      if (sig === 'SIGINT') return finish(0);
      teardown();
      exit(sig === 'SIGTERM' ? 143 : 129);
      return undefined;
    }

    function onFatal(err) {
      teardown();
      errorOut(`hud: ${errMessage(err)}`); // one line, never a stack — bin/hud.js does the same
      exit(1);
    }

    function teardown() {
      if (finished) return;
      finished = true;
      if (timer) clearInterval(timer);
      timer = null;
      terminal.restore();
    }

    function finish(code) {
      teardown();
      resolve(code);
      // Everything this app writes goes out through fs.writeSync, so there is no buffered
      // output to lose. Exiting outright means an in-flight `du` cannot leave the captain
      // staring at a restored-but-unresponsive shell until it finishes.
      exit(code);
    }

    terminal.start();
    timer = setInterval(tick, TICK_MS);
    tick();
  });
}
