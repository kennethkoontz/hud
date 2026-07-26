import fs from 'node:fs';

const ALT_ON = '\x1b[?1049h';
const ALT_OFF = '\x1b[?1049l';
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const CLEAR = '\x1b[2J\x1b[H';

/** Row `n`, column 1, then the text, then erase whatever the old frame left after it. */
const at = (row, text) => `\x1b[${row};1H${text}\x1b[K`;

/**
 * Owns the terminal: alternate screen, cursor visibility, raw-mode input, resize, and the
 * signal handlers that put all of it back.
 *
 * Restoring is the one thing here that must never be skipped — a terminal left in raw
 * mode with a hidden cursor is unusable and the captain has no obvious way to fix it. So
 * `restore()` is idempotent, is wired to every exit path including `uncaughtException`,
 * and writes with `fs.writeSync` rather than `stdout.write`: a stream write queued during
 * `process.on('exit')` is not guaranteed to reach the terminal before the process goes.
 */
export function createTerminal({
  stdout = process.stdout,
  stdin = process.stdin,
  onKey = () => {},
  onResize = () => {},
  onSignal = () => {},
  onFatal = () => {},
} = {}) {
  let active = false;
  let lastFrame = [];
  const listeners = [];

  const track = (target, event, fn) => {
    target.on(event, fn);
    listeners.push([target, event, fn]);
  };

  function writeSync(text) {
    try {
      fs.writeSync(typeof stdout.fd === 'number' ? stdout.fd : 1, text);
    } catch {
      /* a terminal that will not take a write is already gone; never throw from here */
    }
  }

  function handleKey(chunk) {
    const key = String(chunk);
    // Raw mode means the tty no longer turns Ctrl-C into SIGINT; it arrives as a byte.
    if (key === '\x03') onSignal('SIGINT');
    else onKey(key);
  }

  function size() {
    return { width: stdout.columns || 80, height: stdout.rows || 24 };
  }

  function start() {
    if (active) return;
    active = true;
    lastFrame = [];
    writeSync(ALT_ON + HIDE_CURSOR + CLEAR);

    if (stdin.isTTY && typeof stdin.setRawMode === 'function') stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    track(stdin, 'data', handleKey);
    track(stdout, 'resize', () => {
      // A diff against a frame laid out for a different width produces garbage; throw the
      // old frame away and repaint every row.
      lastFrame = [];
      writeSync(CLEAR);
      onResize(size());
    });

    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) track(process, sig, () => onSignal(sig));
    track(process, 'uncaughtException', onFatal);
    track(process, 'unhandledRejection', onFatal);
    // Last resort: whatever else ends the process, the terminal still gets put back.
    track(process, 'exit', restore);
  }

  /** Paint `lines`, writing only the rows that changed since the last frame. */
  function render(lines) {
    if (!active) return;
    const out = [];
    const rows = Math.max(lines.length, lastFrame.length);
    for (let i = 0; i < rows; i += 1) {
      const next = lines[i] ?? '';
      if (lastFrame[i] === next) continue;
      out.push(at(i + 1, next));
    }
    if (out.length) writeSync(out.join(''));
    lastFrame = lines.slice();
  }

  function restore() {
    if (!active) return;
    active = false;
    writeSync(SHOW_CURSOR + ALT_OFF);
    try {
      if (stdin.isTTY && typeof stdin.setRawMode === 'function') stdin.setRawMode(false);
    } catch {
      /* the tty may already be gone (SIGHUP); the escape codes above are what matter */
    }
    for (const [target, event, fn] of listeners.splice(0)) target.removeListener(event, fn);
    try {
      stdin.pause();
      stdin.unref?.();
    } catch {
      /* nothing left to release */
    }
  }

  return { start, render, restore, size, get active() { return active; } };
}
