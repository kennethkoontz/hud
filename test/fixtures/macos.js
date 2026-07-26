/** Verbatim-shaped output from the macOS commands the system section parses.
 * Values are synthetic; no path or identifier here comes from a real machine. */

export const DF = `Filesystem   1024-blocks      Used Available Capacity iused     ifree %iused  Mounted on
/dev/disk3s5   971350180 891614544  39412444    96% 12778051 394124440    3%   /System/Volumes/Data
`;

export const BATT_CHARGING = `Now drawing from 'AC Power'
 -InternalBattery-0 (id=1234567)\t63%; charging; 1:07 remaining present: true
`;

export const BATT_DISCHARGING = `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=1234567)\t41%; discharging; 2:15 remaining present: true
`;

export const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                              100000.
Pages active:                            200000.
Pages inactive:                          300000.
Pages speculative:                         5000.
Pages throttled:                              0.
Pages wired down:                         50000.
Pages purgeable:                           1000.
Pages occupied by compressor:             25000.
`;

export const THERM_NOMINAL = `Note: No thermal warning level has been recorded
Note: No performance warning level has been recorded
`;

export const THERM_LIMITED = `Note: No thermal warning level has been recorded
CPU_Scheduler_Limit \t= 100
CPU_Speed_Limit \t= 75
`;

export const PS = `  501   0.0  12000 /usr/libexec/example --flag
  777  35.5 590000 /home/dev/.local/share/claude/versions/1.0.0 --resume
  778   4.0 120000 node /home/dev/workspace/app/server.js
  779   1.5  90000 /Applications/Docker.app/Contents/MacOS/com.docker.backend
  780   0.5  40000 bun /home/dev/workspace/tool/index.ts
this line is not a process
`;

export const DU = `2048\t/home/dev/.claude
1024000\t/home/dev/Library/Caches
`;
