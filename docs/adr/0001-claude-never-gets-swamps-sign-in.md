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
  `SWAMP_API_KEY_FILE` and `SWAMP_SIGNIN_TOKEN`, which is every secret any Y133
  option names, and `SWAMP_NESTED_GATE_PASS`. swamp sets that last one for the
  extensions it runs, so `claude` got it in a real `swamp behavior run`. It is a
  signed pass with no key in it, but a claude hook or MCP server could use it to
  run swamp without signing in while the check runs (F1). A test pins the list.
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
  removes from every recorded string, in case `claude` prints one. Every place a
  value appears, plain and as JSON writes it escaped (F3), is marked first and
  the marks are replaced once, so values that hold, overlap or touch one another
  go as one stretch with no tail left (F5). `redact` takes time linear in the
  text for values that don't overlap themselves; a value that does (such as
  `aaaaaa` in a run of `a`) can take up to text × value to find, which needs a
  pathological credential, and `run` caps each output at 64 KiB (F13). Each
  value marks only what it hasn't marked yet. The patterns are linear because
  each bounds the runs it may have to give back: an email address is read as at
  most 64 characters before the `@`, and 255 after it up to the dot before its
  last label, which is unbounded (F9); a JSON Web Token as `eyJ` and at most
  1024 more characters before its first dot, while its second and third parts
  are unbounded runs that end at the first character they can't take; a named
  value such as `token=` from the word itself, then at most 64 characters of the
  rest of the name, and spaces as 64 on each side of an optional quote before
  the separator (128 with no quote), and 64 after it (F8, F10).
- The tests use a stand-in `claude` that records the names of the variables it
  was started with, never their values, on a PATH whose only `claude` is the
  stand-in. Canary values only; nothing calls a provider.

## Consequences

- The model gains a no-op `upgrades` entry to 2026.12.23.1, so existing
  instances move to the new version; it has no settings to change.
- Claude Code, its hooks and its MCP servers no longer get swamp's sign-in
  variables. That isn't all of swamp's sign-in (F2):
  - A stored `swamp auth login` keeps its sign-in in a file under the home
    folder. `HOME` is kept, so anything Claude Code runs can still read it.
  - `redact` removes only whole values, plain or JSON-escaped. Part of a value,
    another spelling of it (such as `\/` for `/`, or a `\u` escape), a value
    shorter than 6 characters, or a key read from the file `SWAMP_API_KEY_FILE`
    names can still reach the result if Claude Code prints it.
  - The patterns' bounds leave some text: the part of an email address more than
    64 characters before its `@`, and the whole of an address where no dot with
    at most 255 characters between it and the `@` is followed by two letters; a
    named value whose name runs on more than 64 characters after the word
    (`token_<65 characters>=value`); and a JSON Web Token with more than 1024
    characters between `eyJ` and its first dot, unless the rule for 32 or more
    token characters removes it, which it does everywhere but in the path.
- The environment is read with `Deno.env.toObject()`, which needs permission to
  read every variable, as swamp's extension runner gives.
- Other tokens in the environment that aren't swamp's sign-in, such as a
  `SWAMP_SERVER_TOKEN` or `GITHUB_TOKEN`, still reach Claude Code as before.
  Removing them would be a separate decision.
