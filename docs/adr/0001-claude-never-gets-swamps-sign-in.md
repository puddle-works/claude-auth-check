# 0001. Claude Code never gets swamp's sign-in

## Status

Accepted, 23 Dec 2026, for version 2026.12.23.1. Mark's answer Y136 CAC-FIX (a),
taken under AUTO-REC.

## Context

Version 2026.12.10.1 starts `claude` with the whole environment of the process
it runs in. That process is swamp, so `claude` inherited swamp's sign-in
variables when they were set: `SWAMP_API_KEY`, `SWAMP_SIGNIN_TOKEN` and, under
some setups, `SWAMP_API_KEY_FILE`. Claude Code then hands its environment to the
hooks and MCP servers it starts. None of them needs swamp's sign-in.

@puddleworks/existing-work (#696) and @puddleworks/serve-schedule (#606) split
swamp's sign-in variables into secrets and folders. Which variables swamp's own
reads get is still open with Mark as Y133. That question doesn't matter here,
because `claude` should get none of the secrets under any answer.

## Decision

- `SWAMP_SIGN_IN_SECRETS` lists the secrets: `SWAMP_API_KEY`,
  `SWAMP_API_KEY_FILE` and `SWAMP_SIGNIN_TOKEN`. That is every secret any Y133
  option names. A test pins the list.
- `claudeEnv` gives `claude` the caller's environment minus those names, read
  once per run. Every `claude` call (`--version`, `auth status`, the live
  prompt) starts with that environment and `clearEnv`, so nothing else is added.
  `claude` is started in one place.
- Everything else is kept, so Claude Code's own sign-in works as before: `HOME`,
  `PATH`, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CONFIG_DIR`
  and all other variables. The folders in `SIGN_IN_FOLDERS` (`SWAMP_CONFIG_DIR`,
  `SWAMP_HOME`, `XDG_CONFIG_HOME`) are kept: they aren't secrets, and
  `XDG_CONFIG_HOME` may hold Claude Code's own settings. This is a list of names
  to remove, not a list to keep, so a variable Claude Code needs that this
  extension doesn't know about still reaches it.
- swamp's secret values join the credential variables' values that `redact`
  removes from every recorded string, in case `claude` prints one.
- The tests use a stand-in `claude` that records the names of the variables it
  was started with, never their values, on a PATH whose only `claude` is the
  stand-in. Canary values only; nothing calls a provider.

## Consequences

- The model gains a no-op `upgrades` entry to 2026.12.23.1, so existing
  instances move to the new version; it has no settings to change.
- Claude Code, its hooks and its MCP servers no longer see swamp's sign-in.
- The environment is read with `Deno.env.toObject()`, which needs permission to
  read every variable, as swamp's extension runner gives.
- Other tokens in the environment that aren't swamp's sign-in, such as a
  `SWAMP_SERVER_TOKEN` or `GITHUB_TOKEN`, still reach Claude Code as before.
  Removing them would be a separate decision.
