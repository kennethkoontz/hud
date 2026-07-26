/**
 * Every timing and threshold knob the dashboard has, in one place.
 * Nothing else in src/tui/ hardcodes a duration.
 */

/** How often each source is refetched when it is healthy. */
export const INTERVALS = {
  system: 2_000, // load, memory, battery, process table — all local reads
  claude: 60_000, // one HTTPS request per configured account
  github: 300_000, // two HTTPS requests; the commit-search API allows 30/minute
  disk: 30 * 60_000, // `du` over a fixed target list — the only expensive one
};

/**
 * Disk survey cache TTL while the dashboard is open. `collectDisk` defaults to 12h for
 * the one-shot report (`hud --once`, `hud system`), which is right for a command you run
 * a few times a day. A dashboard left open all day is the case the 30-minute figure in
 * the brief describes, so the TUI passes its own TTL rather than changing the default.
 * The cache file, the merge-stale behaviour and `--refresh` semantics are unchanged.
 */
export const DISK_TTL_MS = INTERVALS.disk;

/** A refresh that has not finished within this is abandoned and counts as a failure. */
export const TIMEOUTS = {
  system: 15_000,
  claude: 20_000,
  github: 20_000,
  disk: 120_000,
};

/**
 * Failure backoff doubles the source's *own* cadence per consecutive failure, so a broken
 * section is never retried faster than a healthy one and a fast section stops pounding a
 * dead endpoint every two seconds. The ceiling bounds how long a network that came back
 * waits to be noticed — except for a source whose healthy cadence is already slower.
 */
export const BACKOFF_CEILING_MS = 5 * 60_000;

/** How often the loop wakes to check timers and repaint. */
export const TICK_MS = 250;

/**
 * A tick that arrives this much later (or earlier) than the wall clock should allow means
 * the machine slept or the clock was stepped. Everything is refetched immediately rather
 * than waiting out a timer that was set against the old clock.
 */
export const CLOCK_JUMP_MS = 5_000;

/** Quota utilisation (percent) at which a window is worth pointing at. */
export const QUOTA_WARN = 75;
export const QUOTA_DANGER = 90;

/**
 * Terminal widths below which optional detail is dropped rather than truncated.
 * Detail disappears in order of how little it is missed.
 */
export const WIDTH = {
  detail: 68, // reset times, config-dir paths, the near-limit marker
  meter: 52, // the [####----] bars
};
