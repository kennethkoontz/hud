import { run } from '../util.js';

/**
 * Families worth aggregating: the agents and dev servers that actually cost something.
 * Matched against the full command line, most specific first.
 */
const FAMILIES = [
  {
    key: 'claude',
    label: 'Claude Code',
    match: (argv, name) => name === 'claude' || /[/.]claude\b/.test(argv) || /claude[-_]code/i.test(argv),
  },
  {
    key: 'grok',
    label: 'Grok',
    match: (argv, name) => name === 'grok' || /[/.]grok\b/.test(argv),
  },
  {
    key: 'codex',
    label: 'Codex',
    match: (argv, name) => name === 'codex' || /[/.]codex\b/.test(argv),
  },
  { key: 'docker', label: 'Docker', match: (argv, name) => /docker/i.test(name) || /com\.docker/.test(argv) },
  { key: 'node', label: 'node', match: (argv, name) => name === 'node' || name === 'bun' || name === 'deno' },
];

/** `ps -Ao pid=,pcpu=,rss=,args=` — three numeric columns then an unsplit command line. */
export function parsePs(stdout) {
  const procs = [];
  for (const line of stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+\.\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const argv = m[4].trim();
    if (!argv) continue;
    const exe = argv.split(' ')[0];
    procs.push({
      pid: Number(m[1]),
      cpu: Number(m[2]),
      rssBytes: Number(m[3]) * 1024,
      name: exe.slice(exe.lastIndexOf('/') + 1),
      argv,
    });
  }
  return procs;
}

export function classify(proc) {
  for (const f of FAMILIES) {
    if (f.match(proc.argv, proc.name)) return f.key;
  }
  return null;
}

export function summarise(procs, { top = 5 } = {}) {
  const families = new Map(FAMILIES.map((f) => [f.key, { key: f.key, label: f.label, count: 0, rssBytes: 0, cpu: 0 }]));
  for (const p of procs) {
    const key = classify(p);
    if (!key) continue;
    const f = families.get(key);
    f.count += 1;
    f.rssBytes += p.rssBytes;
    f.cpu += p.cpu;
  }
  const trim = (p) => ({ pid: p.pid, name: p.name, cpu: p.cpu, rssBytes: p.rssBytes });
  return {
    total: procs.length,
    families: [...families.values()].filter((f) => f.count > 0),
    topByCpu: [...procs].sort((a, b) => b.cpu - a.cpu).slice(0, top).map(trim),
    topByMemory: [...procs].sort((a, b) => b.rssBytes - a.rssBytes).slice(0, top).map(trim),
  };
}

export async function collectProcesses({ exec = run, top = 5 } = {}) {
  const res = await exec('ps', ['-Ao', 'pid=,pcpu=,rss=,args='], { timeout: 5000 });
  if (!res.ok) return { error: `process list unavailable (${res.reason})` };
  return summarise(parsePs(res.stdout), { top });
}
