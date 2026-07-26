# hud

A terminal dashboard for the things you actually want to check before starting work:
Claude, Codex, and Grok quota, what you shipped on GitHub lately, and what your machine is
doing about it.

`hud` reads credentials that already exist on your machine — the Keychain entry Claude Code
created, `~/.codex/auth.json`, `~/.grok/auth.json`, and the token from `gh auth token` —
strictly read-only. It never writes to those locations, never refreshes or rotates a token,
and never prints or logs one. The only thing it writes anywhere is its own disk-usage cache.

```
 HUD  v0.1.0                                    updated 14:32:01  ·  every 30s
────────────────────────────────────────────────────────────────────────────
╭ Claude quota ────────────────────────────────────────────────────────────╮
│ you@example.com — Claude Max                                             │
│ ~/.claude                                                                │
│ Current session           █░░░░░░░░░░░░░░░░░░░   2%  Sun 04:00           │
│ Current week (all models) █░░░░░░░░░░░░░░░░░░░   4%  Mon 04:00           │
╰──────────────────────────────────────────────────────────────────────────╯
╭ Codex usage ─────────────────────────────────────────────────────────────╮
│ you@example.com — ChatGPT Plus                                           │
│ ~/.codex                                                                 │
│ Current week              ███████░░░░░░░░░░░░░  37%  Wed 00:00           │
╰──────────────────────────────────────────────────────────────────────────╯
╭ Grok usage ──────────────────────────────────────────────────────────────╮
│ you@example.com  (oidc)                                                  │
│ Current week              ████████░░░░░░░░░░░░  42%  Wed 00:00           │
│ API                       ██████░░░░░░░░░░░░░░  30%  Wed 00:00           │
│ Grok Build                ██░░░░░░░░░░░░░░░░░░  12%  Wed 00:00           │
╰──────────────────────────────────────────────────────────────────────────╯
╭ GitHub · 7d · @example-user ──────────╮ ╭ Machine ───────────────────────╮
│          20        12        13       │ │ Load    1.90  1.84  2.13 (10)  │
│       Commits  PRs open  PRs merged   │ │ Memory  ██████░░░░░░  69% free │
│           0         0                 │ │ Disk    ████████████  96% used │
│       Reviews    Issues               │ │ Battery ███████░░░░░  73% chg  │
╰───────────────────────────────────────╯ ╰────────────────────────────────╯
╭ Processes ───────────────────────────────────────────────────────────────╮
│ Claude Code 7× 2.2G   Docker 8× 541M   node 13× 587M                     │
│ CPU  claude 25%  claude 21%  WindowServer 19%                            │
╰──────────────────────────────────────────────────────────────────────────╯
 q quit   r refresh   j/k scroll   Ctrl+C exit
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
hud                 live TUI dashboard (all sections, redraws every 30s)
hud claude          Claude Code quota only
hud codex           Codex / ChatGPT plan usage only
hud grok            Grok credit usage only
hud github          GitHub activity only
hud system          machine stats only
hud --once          plain-text snapshot, then exit
```

On an interactive terminal, `hud` opens a full-screen TUI: boxed panels, colour meters,
GitHub big numbers, and heat-coloured bars. Keys: `q` quit, `r` (or space) refresh now,
`j`/`k` or arrow keys scroll, `Ctrl+D`/`Ctrl+U` half-page, `PgUp`/`PgDn` page, `g`/`G`
top/bottom. The mouse wheel also scrolls. Ctrl+C also quits. Pipes, `--json`, and `--once`
print a single plain-text
snapshot and exit — scripts keep working the way they used to.

| Flag | Effect |
| --- | --- |
| `--once` | plain text once and exit (implied by `--json` and non-TTY stdout) |
| `--interval <n>`, `-n <n>` | redraw every `n` seconds in the TUI (default 30, max 3600) |
| `--json` | structured output; implies `--once` |
| `--no-color` | disable TUI colour (also honours `NO_COLOR`) |
| `--days <n>` | GitHub window in days (default 7, max 365) |
| `--all-profiles` | one line per Claude config dir instead of one per account |
| `--claude-dir <path>` | add a Claude config dir that discovery missed (repeatable) |
| `--refresh` | bypass caches (disk survey + network section caches) |
| `--raw` | include untouched Claude/Codex/Grok quota payloads in `--json` |
| `-h`, `--help` | usage |
| `-V`, `--version` | version |

Environment: `HUD_CLAUDE_CONFIG_DIRS` (extra config dirs, `:` or `,` separated),
`CODEX_HOME` (Codex config dir; default `~/.codex`), `GROK_HOME` (Grok config dir; default
`~/.grok`), `XDG_CACHE_HOME` (cache dir; default `~/.cache` — holds the disk survey cache
and short-lived network section caches so relaunch stays snappy), `NO_COLOR` / `FORCE_COLOR`.

The live TUI paints progressively: machine stats appear almost immediately, then quota
and GitHub fill in as each request finishes. Network sections are cached for a couple of
minutes (press `r` or pass `--refresh` for a live fetch).

Exit codes: `0` at least one requested section reported, `1` every requested section failed,
`2` bad usage. In the TUI the exit code is from the last completed frame.

Plain-text mode (`--once`, pipes) still emits no ANSI, so logs and scripts stay clean.
The live TUI uses colour and the alternate screen buffer; both are restored on exit.

## The sections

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

### Codex usage

ChatGPT plan rate limits for the Codex CLI (primary/secondary windows, percent used, reset
time). Auth is read from `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`). Requires a
ChatGPT login (`codex login`); pure API-key mode has no plan windows on this endpoint.

See `src/codex/usage.js` for the billing endpoint (recovered from the installed `codex`
binary) and `src/codex/auth.js` for the auth-file shape.

### Grok usage

The same credits view the `/usage` slash command shows inside the Grok CLI: weekly credit
percent used, per-product breakdown (API, Grok Build, …), and when the billing window
resets. Auth is read from `$GROK_HOME/auth.json` (default `~/.grok/auth.json`). Like Claude,
expired tokens are reported with `run grok login` and are never refreshed by `hud`.

See `src/grok/usage.js` for the billing endpoint (recovered from the installed `grok`
binary) and `src/grok/auth.js` for the auth-file shape.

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
plus counts and total memory for Claude Code, Codex, Grok, node, and Docker); and a bounded disk survey.

The disk survey is the only slow part, so it is bounded and cached:

- fixed target list — each Claude config dir, `~/.treehouse`, `~/Library/Caches`, the Docker
  disk image, and `node_modules` directories under `~/workspace`. Never a whole-home or
  whole-filesystem scan.
- `du -x` stays on one filesystem; the `node_modules` search is capped at depth 4 and 300
  directories.
- a per-target timeout, after which that target reports `not measured` instead of hanging.
- results cached for 12 hours under `$XDG_CACHE_HOME/hud` (default `~/.cache/hud`).

A cold scan can take under a minute on a machine with a large cache directory; every run
after that returns from cache in about a second. `--refresh` forces a rescan with a longer
budget.

## Tests

```sh
node --test
```

The suite is fixture-driven: no network, no credentials, no Keychain access. It passes with
an empty `HOME` and an empty `PATH`.

## Layout

```
bin/hud.js            entry point
src/cli.js            argument parsing, section fan-out, exit codes
src/render.js         bars, percentages, sizes, times
src/claude/           config-dir discovery, Keychain naming, quota fetch and parse
src/codex/            auth.json read, ChatGPT plan usage fetch and parse
src/grok/             auth.json read, billing fetch and parse
src/system/           live snapshot, process aggregation, bounded disk survey
src/sections/         one collect + format pair per section (GitHub lives here entirely)
test/                 fixture-driven tests
```
