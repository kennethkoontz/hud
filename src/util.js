import { execFile } from 'node:child_process';
import https from 'node:https';

/**
 * Run a command and always resolve. Never throws, never rejects, always bounded
 * by a timeout so a hung child process cannot wedge the dashboard.
 */
export function run(cmd, args, { timeout = 5000, env } = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env, windowsHide: true },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          // err.code is a number for a non-zero exit and a string like ETIMEDOUT otherwise.
          code: err && typeof err.code === 'number' ? err.code : err ? -1 : 0,
          reason: err ? errReason(err) : null,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
        });
      },
    );
  });
}

function errReason(err) {
  if (err.killed) return 'timed out';
  if (err.code === 'ENOENT') return 'not installed';
  if (typeof err.code === 'string') return err.code;
  return `exit ${err.code}`;
}

/**
 * Minimal JSON-over-HTTPS request. Rejects with a short Error; the error never
 * carries request options, so an Authorization header cannot leak into a log line.
 */
export function requestJson(url, { method = 'GET', headers = {}, body, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, timeout }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        raw += c;
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(raw);
        } catch {
          /* leave null; caller decides whether that is fatal */
        }
        resolve({ status: res.statusCode, json, raw, headers: res.headers ?? {} });
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', (err) => reject(new Error(err.message || 'network error')));
    if (body) req.end(body);
    else req.end();
  });
}

/** Resolve to `fallback` if `promise` has not settled within `ms`. */
export function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback()), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        resolve(fallback(err));
      },
    );
  });
}

/** Short, safe message for an unknown thrown value. Never stringifies objects wholesale. */
export function errMessage(err) {
  if (!err) return 'unknown error';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message || err.name || 'error';
  return 'unknown error';
}
