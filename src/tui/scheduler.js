import { BACKOFF_CEILING_MS, CLOCK_JUMP_MS } from './config.js';

/**
 * How long to wait before the next attempt: the healthy cadence while a source is
 * working, doubling per consecutive failure up to the ceiling. The ceiling can never
 * pull a retry in ahead of the healthy cadence, which is what keeps a 30-minute disk
 * survey from being re-run every five minutes just because it failed once.
 *
 * `2 ** 1024` is Infinity rather than an overflow, so a source that has been failing for
 * days still clamps rather than wrapping to something small.
 */
export function backoffDelay(failures, intervalMs, { ceiling = BACKOFF_CEILING_MS } = {}) {
  if (failures <= 0) return intervalMs;
  return Math.min(intervalMs * 2 ** (failures - 1), Math.max(ceiling, intervalMs));
}

/**
 * Per-source refresh timing. Holds no timers and does no I/O: the caller ticks it with a
 * clock reading, starts whatever it names, and reports the outcome. That keeps the whole
 * of the refresh policy — cadence, backoff, clock-jump recovery — testable with a fake
 * clock and no network.
 *
 * Wall-clock time is the only clock. A monotonic clock would survive an NTP step but not
 * a laptop sleep (on macOS it stops while suspended), and the sleep case is the one that
 * actually happens. Both show up here the same way: the gap between two ticks is far
 * larger than a tick is allowed to be, which means every source is refetched at once.
 */
export function createScheduler({ sources, now, jumpMs = CLOCK_JUMP_MS, backoff = {} } = {}) {
  const state = new Map();
  for (const s of sources) {
    state.set(s.key, {
      key: s.key,
      intervalMs: s.intervalMs,
      data: null,
      error: null,
      failures: 0,
      inFlight: false,
      lastOkAt: null,
      lastAttemptAt: null,
      dueAt: now, // everything is due on the first tick
      startedAt: null,
      forcedAt: null,
    });
  }
  let lastSeen = now;

  const get = (key) => {
    const s = state.get(key);
    if (!s) throw new Error(`unknown source: ${key}`);
    return s;
  };

  /**
   * Timestamps recorded before a clock step are meaningless against the new clock. Make
   * everything due immediately, and pull any future-dated timestamp back to now so a
   * backward step cannot render a negative age.
   */
  function rebase(at) {
    for (const s of state.values()) {
      s.dueAt = at;
      if (s.lastOkAt !== null && s.lastOkAt > at) s.lastOkAt = at;
      if (s.lastAttemptAt !== null && s.lastAttemptAt > at) s.lastAttemptAt = at;
    }
  }

  /**
   * When a fetch lands, decide when the next one is due. A force that arrived *after* this
   * fetch started asked for data newer than what just landed, so it is honoured now rather
   * than discarded; anything else waits for `normal`.
   */
  function settleDueAt(s, at, normal) {
    const forcedMidFlight = s.forcedAt !== null && s.startedAt !== null && s.forcedAt >= s.startedAt;
    s.forcedAt = null;
    return forcedMidFlight ? at : normal;
  }

  return {
    /** Sources that should be fetched at `at`. Never names one already in flight. */
    due(at) {
      const gap = at - lastSeen;
      const jumped = gap < 0 || gap > jumpMs;
      if (jumped) rebase(at);
      lastSeen = at;
      const keys = [];
      for (const s of state.values()) {
        if (!s.inFlight && s.dueAt <= at) keys.push(s.key);
      }
      return { keys, jumped };
    },

    start(key, at) {
      const s = get(key);
      s.inFlight = true;
      s.startedAt = at;
      s.lastAttemptAt = at;
    },

    succeed(key, data, at) {
      const s = get(key);
      s.inFlight = false;
      s.data = data;
      s.error = null;
      s.failures = 0;
      s.lastOkAt = at;
      s.lastAttemptAt = at;
      s.dueAt = settleDueAt(s, at, at + s.intervalMs);
    },

    /** Keeps `data`: the last good value stays on screen, marked stale, with this reason. */
    fail(key, reason, at) {
      const s = get(key);
      s.inFlight = false;
      s.error = reason;
      s.failures += 1;
      s.lastAttemptAt = at;
      s.dueAt = settleDueAt(s, at, at + backoffDelay(s.failures, s.intervalMs, backoff));
    },

    /**
     * The `r` key. Clears backoff so a deliberate retry is not held off by past failures.
     *
     * A source that is mid-fetch cannot be dispatched again here — `due` refuses to run two
     * of anything at once — so the request is recorded instead of dropped. The disk survey
     * takes half a minute, which is exactly when someone reaches for `r`, and silently
     * eating the keypress leaves them waiting out the full interval for a refresh they
     * already asked for. `settleDueAt` redeems the request the moment the fetch lands.
     */
    forceAll(at) {
      for (const s of state.values()) {
        s.failures = 0;
        s.dueAt = at;
        if (s.inFlight) s.forcedAt = at;
      }
      lastSeen = at;
    },

    get,

    /** Plain copies for the layout; the layout never mutates scheduler state. */
    snapshot() {
      return Object.fromEntries([...state.entries()].map(([k, s]) => [k, { ...s }]));
    },
  };
}
