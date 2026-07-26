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
