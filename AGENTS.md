# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

## Facts that are not derivable from any public documentation

These were recovered by reading the strings of the installed Claude Code binary
(`~/.local/bin/claude` → a bun-compiled Mach-O; `strings` it and grep the embedded JS).
They are transcribed with their derivations in the source — go there, not to memory:

- Quota endpoint, headers, and response shape: `src/claude/usage.js`.
- Keychain item naming per config directory: `src/claude/keychain.js`.

If Claude Code changes either, re-derive from the bundle rather than guessing. Both are
undocumented and unversioned; there is no public spec to check against.

## Ground rules for this tool

- **Read-only against other tools' state.** Never write to the Keychain, to any Claude
  config dir, or to `gh` config. Never refresh or rotate an OAuth token — refresh tokens
  usually rotate, and a refresh outside Claude Code can invalidate the user's real session.
  The only writable location is the tool's own cache (`$XDG_CACHE_HOME/hud`).
- **Never print, log, or persist a token.** Errors carry `err.message` only, never a request
  config or a credentials object. `src/util.js:errMessage` exists for this.
- **This repo is public.** No personal emails, machine-specific absolute paths, account
  identifiers, or real config-dir names in code, tests, fixtures, or docs. Fixtures use
  `example.com` and `/home/dev`. Sweep before committing.

## The dashboard (`src/tui/`)

Bare `hud` on a TTY is a live full-screen dashboard; everything else is the one-shot report.
`src/cli.js:wantsDashboard` is the only place that decides.

- Cadences, timeouts, backoff and width thresholds are all in `src/tui/config.js`. Change
  refresh behaviour there, not in the loop.
- Only `screen.js` and `app.js` touch the terminal or the clock. `paint.js`, `layout.js` and
  `scheduler.js` are pure and are where the tests live — keep them that way, or the suite
  stops passing without a TTY.
- Lines are built as `{text, style}` segment arrays and coloured last (`paint.js`). Never
  bake ANSI into a string before measuring or clipping it: escape bytes count as visible
  width and truncation cuts them in half.
- **Restoring the terminal is the failure that matters.** `screen.js:restore` is idempotent,
  writes with `fs.writeSync` (a queued stream write can be lost during `process.on('exit')`),
  and is wired to `q`, Ctrl-C, SIGINT/SIGTERM/SIGHUP, `uncaughtException` and `exit`. Signal
  handlers must call `exit` themselves — handling a signal suppresses the default kill.
- Verify terminal restoration by running it, not by reading it: drive `bin/hud.js` under
  `script -q /dev/null` and check `stty -a` afterwards reports `icanon` and `echo`. To test
  SIGWINCH, resize from *outside* the pty's session (`stty -f <pty> rows R cols C`); a
  background job inside that session cannot do it.

## Testing

`node --test` (auto-discovery; `node --test test/` fails — Node reads that as a file path).

The suite must pass with no network, no credentials, and an empty `HOME`. Verify the real
condition, not just a green local run:

```sh
TMPH=$(mktemp -d); env -i PATH=/nonexistent HOME="$TMPH" "$(command -v node)" --test; rm -rf "$TMPH"
```

Every impure input is injectable at the module boundary (`exec`, `request`, `io`, `now`);
keep it that way, or the above stops working.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
