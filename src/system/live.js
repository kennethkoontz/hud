import os from 'node:os';
import { run } from '../util.js';

/** `df -k <path>` → bytes. Uses the Capacity column macOS reports rather than
 * computing used/total, which is wrong on APFS volumes that share space. */
export function parseDf(stdout) {
  const lines = stdout.trim().split('\n');
  if (lines.length < 2) return null;
  const cols = lines[lines.length - 1].trim().split(/\s+/);
  const blocks = Number(cols[1]);
  const used = Number(cols[2]);
  const available = Number(cols[3]);
  const capacity = Number(String(cols[4]).replace('%', ''));
  if (!Number.isFinite(available)) return null;
  return {
    mountedOn: cols[cols.length - 1] ?? null,
    totalBytes: Number.isFinite(blocks) ? blocks * 1024 : null,
    usedBytes: Number.isFinite(used) ? used * 1024 : null,
    freeBytes: available * 1024,
    percentUsed: Number.isFinite(capacity) ? capacity : null,
  };
}

/** `pmset -g batt` → percent, charging state, time remaining. */
export function parseBattery(stdout) {
  const m = stdout.match(/(\d+)%;\s*([^;]+);\s*([^\n]*)/);
  if (!m) return null;
  const remaining = m[3].trim().match(/^(\d+:\d+)\s+remaining/);
  return {
    percent: Number(m[1]),
    state: m[2].trim(),
    timeRemaining: remaining ? remaining[1] : null,
    onAcPower: /AC Power/.test(stdout),
  };
}

/** `vm_stat` → bytes in use. macOS "memory used" is active + wired + compressed. */
export function parseVmStat(stdout) {
  const pageSize = Number(stdout.match(/page size of (\d+) bytes/)?.[1] ?? 4096);
  const pages = (label) => {
    const m = stdout.match(new RegExp(`${label}:\\s+(\\d+)`));
    return m ? Number(m[1]) : 0;
  };
  const active = pages('Pages active');
  const wired = pages('Pages wired down');
  const compressed = pages('Pages occupied by compressor');
  const free = pages('Pages free') + pages('Pages speculative');
  return {
    usedBytes: (active + wired + compressed) * pageSize,
    freeBytes: free * pageSize,
    compressedBytes: compressed * pageSize,
  };
}

/** `pmset -g therm` — absent or "no warning recorded" on most healthy machines. */
export function parseThermal(stdout) {
  const level = stdout.match(/CPU_Speed_Limit\s*=\s*(\d+)/);
  if (level) return `CPU speed limit ${level[1]}%`;
  if (/No thermal warning level has been recorded/.test(stdout)) return 'nominal';
  const warn = stdout.match(/Thermal.*?=\s*(\d+)/);
  return warn ? `level ${warn[1]}` : null;
}

export async function collectLive({ exec = run, platform = process.platform, home = os.homedir() } = {}) {
  const totalMem = os.totalmem();
  const live = {
    platform,
    loadAverage: os.loadavg().map((n) => Math.round(n * 100) / 100),
    cpus: os.cpus().length,
    uptimeSeconds: os.uptime(),
    memory: { totalBytes: totalMem, usedBytes: totalMem - os.freemem(), freePercent: null, compressedBytes: null },
    disk: null,
    battery: null,
    thermal: null,
  };
  if (platform !== 'darwin') return live;

  const [df, batt, vm, level, therm] = await Promise.all([
    // $HOME, not `/`: on modern macOS `/` is the sealed read-only system volume and
    // reports a capacity that has nothing to do with the space you can actually use.
    exec('df', ['-k', home], { timeout: 3000 }),
    exec('pmset', ['-g', 'batt'], { timeout: 3000 }),
    exec('vm_stat', [], { timeout: 3000 }),
    exec('sysctl', ['-n', 'kern.memorystatus_level'], { timeout: 3000 }),
    exec('pmset', ['-g', 'therm'], { timeout: 3000 }),
  ]);

  if (df.ok) live.disk = parseDf(df.stdout);
  if (batt.ok) live.battery = parseBattery(batt.stdout);
  if (vm.ok) {
    const m = parseVmStat(vm.stdout);
    live.memory.usedBytes = m.usedBytes;
    live.memory.compressedBytes = m.compressedBytes;
  }
  if (level.ok) {
    const n = Number(level.stdout.trim());
    if (Number.isFinite(n)) live.memory.freePercent = n;
  }
  if (therm.ok) live.thermal = parseThermal(therm.stdout);
  return live;
}
