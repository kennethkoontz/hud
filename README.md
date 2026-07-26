# hud

A terminal dashboard for the three things you actually want to check while you work: how much
Claude quota you have left, what you shipped on GitHub lately, and what your machine is doing
about it. Run `hud` and leave it open; it refreshes itself.

`hud` reads credentials that already exist on your machine — the Keychain entry Claude Code
created and the token from `gh auth token` — strictly read-only. It never writes to the
Keychain, never writes to any Claude config directory, never refreshes or rotates a token,
and never prints or logs one. The only thing it writes anywhere is its own disk-usage cache.

```
hud 0.1.0                                                                           14:05:06
────────────────────────────────────────────────────────────────────────────────────────────
Claude quota                                                                         12s ago
  you@example.com — Claude Max  (~/.claude)
    Current session            [####----------------]  22%  resets 18:00
    Current week (all models)  [###################-]  93%  near limit  resets Mon 04:00
    Extra usage                [##------------------]  12%  $12.34 of $100.00 used
  work@example.com — Claude Team  (~/.claude-work)
    — login expired — run `claude` with that config dir and `/login`

GitHub activity · last 7 days · example-user                                          2m ago
  Commits 20   PRs opened 12   PRs merged 13   Reviews 4   Issues 0

Machine                                                                               1s ago
  Load 1.90 1.84 2.13 (10c)   Mem 15.9G/32.0G (69% free)   Disk 37.6G free (96% used)
  Batt 73% charging 1:05   Up 9d 14h   Thermal nominal
  Dev Claude Code 7x 2.2G   Docker 8x 541M   node 13x 587M
  CPU claude 25%   claude 21%   WindowServer 19%
  Mem Virtualization.Virtua… 1.4G   ExampleBrowser 953M   claude 588M

Disk usage                                                                  measured 21m ago
  ~/Library/Caches                 44.5G
  node_modules under ~/workspace   40.4G
  Docker disk image                16.0G
  Claude config .claude             219M
  ~/.treehouse                     96.0K

? keys                                                                                q quit
```

## Install

Node.js 20.11 or newer. No runtime dependencies — standard library only.

```sh
git clone <this repo> && cd hud
npm link          # puts `hud` on your PATH
```

`npm link` needs no network. To undo it: `npm unlink -g hud`. If you would rather not link,
`node /path/to/hud/bin/hud.js` works identically, and so does an alias to it.

## Usage

```
hud                 live dashboard, all three sections (the default)
hud --once          print all three sections once and exit
hud claude          Claude Code quota, one line per account
hud github          your GitHub activity
hud system          machine stats
```

| Flag | Effect |
| --- | --- |
| `--once` | one-shot report instead of the dashboard |
| `--json` | structured output instead of text; works with every section, implies `--once` |
| `--days <n>` | GitHub window in days (default 7, max 365) |
| `--all-profiles` | one line per Claude config dir instead of one per account |
| `--claude-dir <path>` | add a Claude config dir that discovery missed (repeatable) |
| `--refresh` | rescan disk usage instead of reading the cache |
| `--raw` | include the untouched Claude quota payload in `--json` |
| `-h`, `--help` | usage |
| `-V`, `--version` | version |

Environment: `HUD_CLAUDE_CONFIG_DIRS` (extra config dirs, `:` or `,` separated),
`XDG_CACHE_HOME` (where the cache lives; default `~/.cache`), and `NO_COLOR` (turns off the
dashboard's colour).

Exit codes for the one-shot report: `0` at least one requested section reported, `1` every
requested section failed, `2` bad usage. The dashboard exits `0` for `q` and Ctrl-C, and
`128 + signal` for `SIGTERM` and `SIGHUP`.

## The dashboard

Bare `hud` opens a full-screen dashboard and keeps it up to date. It is a display, not a
browser: there is no navigation, no sorting, no paging, and nothing to click.

| Key | Effect |
| --- | --- |
| `q`, Ctrl-C | quit, restoring the terminal |
| `r` | refresh everything now, including a full disk rescan (as `--refresh` does) |
| `?` | show or hide the key line |

Any other key is ignored.

Each section refreshes on its own timer, and the display never waits on any of them:

| Section | Every | Why |
| --- | --- | --- |
| Machine | 2s | local reads, costs nothing |
| Claude quota | 60s | one HTTPS request per account |
| GitHub activity | 5m | two HTTPS requests, and the commit-search API allows 30/minute |
| Disk usage | 30m | a `du` survey that takes seconds, not milliseconds |

Those four numbers, the failure backoff and the near-limit thresholds all live in
`src/tui/config.js`.

When a refresh fails, the last good value stays on screen labelled `stale`, with its age and
a short reason (`stale 8m network error`). Retries then back off — each consecutive failure
doubles that section's own interval, up to five minutes — so a dead network is not hammered
and a network that comes back is picked up without a restart. A section that has never
succeeded says so instead of showing an empty box.

Leaving it open across a laptop sleep is fine. A gap between frames far larger than the tick
interval is treated as the clock having moved, and everything is refetched immediately rather
than waiting out a timer set against the old clock.

**Colour** is a nicety. `NO_COLOR`, a `dumb` terminal, or no terminal at all turns it off, and
nothing depends on it: a quota window near its limit is coloured *and* labelled `near limit`.

**Narrow or short terminals** degrade rather than corrupt. Reset times, config-dir paths and
meters drop out as the terminal narrows; sections shrink to a header plus a `… N more` line as
it shortens. Text is never wrapped by the terminal, and the frame is always exactly the size
of the window.

**Piped or redirected output** — anything where stdout is not a terminal — falls back to the
one-shot report, so `hud > today.txt` and `hud | grep` do the obvious thing. The one-shot
report emits no ANSI colour at all and is identical in a colour terminal, a pipe, and a log
file.

## The three sections

### Claude quota

The same numbers the `/usage` slash command shows inside an interactive Claude Code session:
plan, session and weekly windows, percent used, and when each window resets in local time.
This is quota, not token accounting — nothing here is derived from local transcripts.

It is multi-account. `hud` discovers every Claude Code config directory (the default
`~/.claude` plus sibling `~/.claude-*` directories carrying config-dir markers), matches each
one to *its own* Keychain entry, and labels it with the account email from that profile's own
`.claude.json`.

The Keychain item name is derived, not guessed: Claude Code names it
`Claude Code-credentials` when `CLAUDE_CONFIG_DIR` is unset, and
`Claude Code-credentials-<first 8 hex of sha256(config dir)>` when it is set. `hud` computes
that name from each directory and reads only the item that matches, so no profile is ever
matched to another account's credentials. See `src/claude/keychain.js`.

Failures are per-account: an expired login on one account prints one clear line and the other
accounts still report. `hud` deliberately does **not** refresh an expired token. OAuth refresh
tokens usually rotate, so refreshing outside Claude Code could invalidate the stored refresh
token and break your real session. Re-authenticate in Claude Code instead.

By default `hud` prints one line per *account*, not per directory: machines accumulate stale
and duplicate config dirs, and three lines for the same account is noise. Use
`--all-profiles` to see every directory.

### GitHub activity

Commits, PRs opened, PRs merged, reviews given, and issues opened for the authenticated user
over the window. Auth comes from `gh auth token`; if `gh` is missing or logged out you get one
actionable line, not a stack trace.

Two things worth knowing about the numbers:

- The counts come from GitHub's **search** APIs rather than `contributionsCollection`.
  `contributionsCollection` honours the "include private contributions on my profile" account
  setting, so with that setting off it reports zeros plus a `restrictedContributionsCount`.
  The search APIs honour the token's `repo` scope instead and can see private work. When
  contributions are restricted, `hud` says so in a note. `contributionsCollection` is still
  in `--json` if you want it.
- `/search/commits` indexes default-branch commits, so work living only on feature branches
  under-reports. The search API also has its own rate limit (30 requests/minute).

### Machine stats

**macOS only.** On other platforms `hud` prints load, memory and uptime from Node's own APIs
and says plainly that the rest is unavailable rather than crashing. Individual missing
commands degrade the same way.

Three parts: a live snapshot (load, memory, free space on the volume holding `$HOME`, battery,
uptime, thermal state); a dev-process footprint (top processes by CPU and by resident memory,
plus counts and total memory for Claude Code, node, and Docker); and a bounded disk survey.

The disk survey is the only slow part, so it is bounded and cached:

- fixed target list — each Claude config dir, `~/.treehouse`, `~/Library/Caches`, the Docker
  disk image, and `node_modules` directories under `~/workspace`. Never a whole-home or
  whole-filesystem scan.
- `du -x` stays on one filesystem; the `node_modules` search is capped at depth 4 and 300
  directories.
- a per-target timeout, after which that target reports `not measured` instead of hanging.
- results cached under `$XDG_CACHE_HOME/hud` (default `~/.cache/hud`) — for 12 hours in the
  one-shot report, and for 30 minutes in the dashboard, which is open long enough for the
  figures to go stale on you.

A cold scan can take under a minute on a machine with a large cache directory; every run
after that returns from cache in about a second. `--refresh`, and `r` in the dashboard, force
a rescan with a longer budget.

## Tests

```sh
node --test
```

The suite is fixture-driven: no network, no credentials, no Keychain access, no terminal. It
passes with an empty `HOME` and an empty `PATH`.

The dashboard is tested through its pure parts — the layout rendered to strings at a dozen
terminal sizes and every source state, the refresh scheduler driven by a fake clock including
a simulated sleep/wake jump, and the backoff arithmetic. The raw terminal itself is not
simulated; it is checked by running the thing.

## Layout

```
bin/hud.js            entry point
src/cli.js            argument parsing, dashboard-or-one-shot dispatch, exit codes
src/render.js         bars, percentages, sizes, times — plain text, no colour
src/claude/           config-dir discovery, Keychain naming, quota fetch and parse
src/system/           live snapshot, process aggregation, bounded disk survey
src/sections/         one collect + format pair per section (GitHub lives here entirely)
src/tui/              the dashboard: config (cadences), scheduler, layout, paint, screen, app
test/                 fixture-driven tests
```

Inside `src/tui/`, everything except `screen.js` and `app.js` is pure. `screen.js` owns the
terminal — alternate screen, cursor, raw mode, resize, and the restore wired to every exit
path. `app.js` is the loop that connects the scheduler to the collectors and the layout.
