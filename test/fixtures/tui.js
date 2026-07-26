/** A fully-populated dashboard state. Nothing here is real: example.com and /home/dev only. */

export const NOW = Date.parse('2030-03-04T14:05:06Z');

export function source(key, over = {}) {
  return {
    key,
    intervalMs: 1000,
    data: null,
    error: null,
    failures: 0,
    inFlight: false,
    lastOkAt: null,
    lastAttemptAt: null,
    dueAt: NOW,
    ...over,
  };
}

export const CLAUDE_DATA = {
  profiles: [
    {
      dir: '/home/dev/.claude',
      displayDir: '~/.claude',
      email: 'you@example.com',
      accountUuid: null,
      organizationName: null,
      duplicatesHidden: 0,
      plan: 'Claude Max',
      windows: [
        { key: 'five_hour', label: 'Current session', percent: 22, resetsAt: '2030-03-04T18:00:00Z' },
        { key: 'seven_day', label: 'Current week (all models)', percent: 93, resetsAt: '2030-03-09T04:00:00Z' },
      ],
      extraUsage: { enabled: true, utilization: 12, usedCredits: 1234, monthlyLimit: 10000, currency: 'USD' },
      error: null,
    },
    {
      dir: '/home/dev/.claude-work',
      displayDir: '~/.claude-work',
      email: 'work@example.com',
      accountUuid: null,
      organizationName: null,
      duplicatesHidden: 1,
      plan: 'Claude Team',
      windows: [],
      extraUsage: null,
      error: 'login expired — run `claude` with that config dir and `/login`',
    },
  ],
};

export const GITHUB_DATA = {
  days: 7,
  login: 'example-user',
  commits: 20,
  prsOpened: 12,
  prsMerged: 13,
  reviews: 4,
  issues: 0,
  contributionsCollection: { commits: 0, pullRequests: 0, reviews: 0, issues: 0, restricted: 31 },
};

export const SYSTEM_DATA = {
  live: {
    platform: 'darwin',
    loadAverage: [1.9, 1.84, 2.13],
    cpus: 10,
    uptimeSeconds: 831000,
    memory: { totalBytes: 34359738368, usedBytes: 17072282828, freePercent: 69, compressedBytes: 0 },
    disk: { mountedOn: '/System/Volumes/Data', totalBytes: 994662584320, usedBytes: 0, freeBytes: 40371086950, percentUsed: 96 },
    battery: { percent: 73, state: 'charging', timeRemaining: '1:05', onAcPower: true },
    thermal: 'nominal',
  },
  processes: {
    total: 480,
    families: [
      { key: 'claude', label: 'Claude Code', count: 7, rssBytes: 2362232012, cpu: 40 },
      { key: 'docker', label: 'Docker', count: 8, rssBytes: 567279616, cpu: 3 },
      { key: 'node', label: 'node', count: 13, rssBytes: 615514112, cpu: 8 },
    ],
    topByCpu: [
      { pid: 1, name: 'claude', cpu: 25.4, rssBytes: 616562688 },
      { pid: 2, name: 'claude', cpu: 21.1, rssBytes: 512000000 },
      { pid: 3, name: 'WindowServer', cpu: 19, rssBytes: 400000000 },
    ],
    topByMemory: [
      { pid: 4, name: 'Virtualization.VirtualMachine', cpu: 2, rssBytes: 1503238553 },
      { pid: 5, name: 'ExampleBrowser', cpu: 1, rssBytes: 999292928 },
      { pid: 1, name: 'claude', cpu: 25.4, rssBytes: 616562688 },
    ],
  },
};

export const DISK_DATA = {
  savedAt: NOW - 21 * 60 * 1000,
  cached: true,
  targets: [
    { label: '~/Library/Caches', path: '/home/dev/Library/Caches', bytes: 47781833113, note: null },
    { label: 'node_modules under ~/workspace', path: '/home/dev/workspace', bytes: 43380019200, note: 'partial' },
    { label: 'Docker disk image', path: '/home/dev/Docker.raw', bytes: 17179869184, note: null },
    { label: 'Claude config .claude', path: '/home/dev/.claude', bytes: 229638144, note: null },
    { label: '~/.treehouse', path: '/home/dev/.treehouse', bytes: 98304, note: null },
  ],
};

/** A healthy dashboard: every source succeeded a few seconds ago. */
export function healthyView(over = {}) {
  return {
    home: '/home/dev',
    days: 7,
    version: '0.1.0',
    sources: {
      claude: source('claude', { data: CLAUDE_DATA, lastOkAt: NOW - 12000 }),
      github: source('github', { data: GITHUB_DATA, lastOkAt: NOW - 120000 }),
      system: source('system', { data: SYSTEM_DATA, lastOkAt: NOW - 1000 }),
      disk: source('disk', { data: DISK_DATA, lastOkAt: NOW - 5000 }),
    },
    ...over,
  };
}
