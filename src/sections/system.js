import os from 'node:os';
import { bytes, duration, indent, tildify } from '../render.js';
import { collectDisk } from '../system/disk.js';
import { collectLive } from '../system/live.js';
import { collectProcesses } from '../system/processes.js';
import { run } from '../util.js';

export async function collectSystem({
  home = os.homedir(),
  env = process.env,
  configDirs = [],
  exec = run,
  refresh = false,
  platform = process.platform,
} = {}) {
  const [live, processes, disk] = await Promise.all([
    collectLive({ exec, platform }),
    collectProcesses({ exec }),
    collectDisk({ home, env, configDirs, exec, refresh }),
  ]);
  return { live, processes, disk };
}

export function formatSystem(section, { home = os.homedir() } = {}) {
  const lines = ['Machine'];
  const { live, processes, disk } = section;

  if (live.platform !== 'darwin') {
    lines.push(...indent([`— limited stats: ${live.platform} is not macOS, only load/memory/uptime are read`]));
  }

  const mem = live.memory;
  const memPart = `${bytes(mem.usedBytes)} / ${bytes(mem.totalBytes)}${
    mem.freePercent !== null ? ` (${mem.freePercent}% free)` : ''
  }`;
  lines.push(...indent([`Load     ${live.loadAverage.join('  ')}   (${live.cpus} cores)`]));
  lines.push(...indent([`Memory   ${memPart}`]));
  if (live.disk) {
    const where = live.disk.mountedOn ? ` on ${live.disk.mountedOn}` : '';
    const used = live.disk.percentUsed !== null ? ` (${live.disk.percentUsed}% used)` : '';
    lines.push(...indent([`Disk     ${bytes(live.disk.freeBytes)} free${where}${used}`]));
  }
  if (live.battery) {
    const t = live.battery.timeRemaining ? `, ${live.battery.timeRemaining} left` : '';
    lines.push(...indent([`Battery  ${live.battery.percent}% ${live.battery.state}${t}`]));
  }
  lines.push(...indent([`Uptime   ${duration(live.uptimeSeconds)}${live.thermal ? `   Thermal: ${live.thermal}` : ''}`]));

  lines.push('');
  if (processes.error) {
    lines.push(...indent([`Processes — ${processes.error}`]));
  } else {
    const fam = processes.families
      .map((f) => `${f.label} ${f.count}x ${bytes(f.rssBytes)}`)
      .join('   ');
    lines.push(...indent([`Dev processes  ${fam || 'none running'}`]));
    lines.push(...indent([`Top CPU     ${processes.topByCpu.map((p) => `${p.name} ${p.cpu.toFixed(0)}%`).join('  ')}`], 4));
    lines.push(...indent([`Top memory  ${processes.topByMemory.map((p) => `${p.name} ${bytes(p.rssBytes)}`).join('  ')}`], 4));
  }

  lines.push('');
  const age = disk.cached ? ` (cached${ageSuffix(disk.savedAt)})` : '';
  lines.push(...indent([`Disk usage${age}`]));
  if (!disk.targets?.length) {
    lines.push(...indent(['— nothing measurable'], 4));
  } else {
    const width = Math.max(...disk.targets.map((t) => t.label.length));
    for (const t of disk.targets) {
      const value = t.bytes === null ? t.note ?? 'not measured' : bytes(t.bytes);
      const note = t.bytes !== null && t.note ? `  (${t.note})` : '';
      lines.push(...indent([`${t.label.padEnd(width)}  ${String(value).padStart(6)}${note}`], 4));
    }
    lines.push(...indent([`measured under ${tildify(home, home)}; run with --refresh to rescan`], 4));
  }
  return lines;
}

function ageSuffix(savedAt) {
  if (typeof savedAt !== 'number') return '';
  return `, ${duration((Date.now() - savedAt) / 1000)} old`;
}

export function systemOk(section) {
  return Boolean(section?.live);
}
