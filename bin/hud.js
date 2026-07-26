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
