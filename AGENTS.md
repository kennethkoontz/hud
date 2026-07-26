# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

## Facts that are not derivable from any public documentation

These were recovered by reading the strings of installed CLI binaries. They are transcribed
with their derivations in the source — go there, not to memory:

- Claude Code quota endpoint, headers, and response shape: `src/claude/usage.js`.
- Claude Code Keychain item naming per config directory: `src/claude/keychain.js`.
- Grok CLI billing endpoint, headers, and credits response shape: `src/grok/usage.js`
  (from `~/.grok/bin/grok` strings; auth file shape in `src/grok/auth.js`).
- Codex / ChatGPT plan usage endpoint and response shape: `src/codex/usage.js`
  (from `codex` binary strings + `~/.codex/auth.json`; auth in `src/codex/auth.js`).

If a CLI changes any of these, re-derive from the bundle rather than guessing. They are
undocumented and unversioned; there is no public spec to check against.

## Ground rules for this tool

- **Read-only against other tools' state.** Never write to the Keychain, to any Claude,
  Codex, or Grok config dir, or to `gh` config. Never refresh or rotate an OAuth token —
  refresh tokens usually rotate, and a refresh outside the real CLI can invalidate the
  user's session. The only writable location is the tool's own cache (`$XDG_CACHE_HOME/hud`).
- **Never print, log, or persist a token.** Errors carry `err.message` only, never a request
  config or a credentials object. `src/util.js:errMessage` exists for this.
- **This repo is public.** No personal emails, machine-specific absolute paths, account
  identifiers, or real config-dir names in code, tests, fixtures, or docs. Fixtures use
  `example.com` and `/home/dev`. Sweep before committing.

## The dashboard (`src/tui.js` + `src/cli.js`)

Bare `hud` on a TTY is a live full-screen TUI; pipes, `--once`, `--json`, and section
subcommands stay one-shot. `src/cli.js:shouldWatch` is the only place that decides.

- Layout/colour live in `src/tui.js` (`renderTui`, theme, box drawing). The watch loop,
  progressive collection, key bindings, and section network cache live in `src/cli.js`.
- Network sections (claude, codex, grok, github) use a short disk cache under
  `$XDG_CACHE_HOME/hud` (`src/cache.js`) so relaunch and ticks stay snappy; never cache
  credentials or `raw` payloads.
- Measure and truncate with `visibleWidth` / `truncate` in `src/tui.js` — never bake ANSI
  into a string before measuring it.
- **Restoring the terminal matters.** `leaveScreen` must run on quit paths; verify by
  running `bin/hud.js` under a real TTY and checking `stty -a` still reports `icanon` and
  `echo` afterwards.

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
