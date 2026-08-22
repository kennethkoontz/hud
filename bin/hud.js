#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { main } from '../src/cli.js';
import { errMessage } from '../src/util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let version = '0.0.0';
try {
  version = JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version;
} catch {
  /* version is cosmetic */
}

try {
  process.exitCode = await main(process.argv.slice(2), { version });
} catch (err) {
  // Never dump a stack: an unexpected throw still gets one clear line.
  console.error(`hud: ${errMessage(err)}`);
  process.exitCode = 1;
}

// TTY writes are synchronous, so by now the terminal restore (mouse off, cursor shown,
// alt buffer left) has already been delivered. A hard exit also reaps any in-flight
// fetch or disk survey a quit abandoned, so the shell prompt returns immediately
// instead of the event loop draining those handles (up to ~60s on a cold tick).
if (process.stdout.isTTY) process.exit(process.exitCode);
