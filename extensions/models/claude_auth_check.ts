/**
 * @puddleworks/claude-auth-check — Headless Claude Code auth and runner check
 *
 * Report whether the claude CLI is installed, its version, and whether and how it is signed in, never showing a credential, with an optional one-word live prompt.
 *
 * Output: One item when claude is on PATH: where claude is (path), its
 * version, whether it is signed in (true, false, or unknown when claude auth
 * status does not exist), how (subscription login, ANTHROPIC_API_KEY or
 * CLAUDE_CODE_OAUTH_TOKEN), which of those two variables are set (names only),
 * the live result (not-run, answered, or an error kind: timeout, not-signed-
 * in, network, other) and a one-line text answer. No item when claude is not
 * on PATH. No email, organisation name or id from claude auth status is
 * recorded, and anything that looks like a token or key is removed from every
 * recorded string.
 *
 * Out of scope:
 * - Installing, updating or signing in to Claude Code
 * - Changing credentials, environment variables or Claude Code settings
 * - Other agent CLIs (Codex, Amp)
 *
 * claude is started with the caller's environment minus swamp's sign-in
 * secrets, so Claude Code (and its hooks and MCP servers) never gets them
 * (CAC-FIX a, docs/adr/0001).
 *
 * @module
 */
import { z } from "npm:zod@4";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  live: z.boolean().default(false).describe(
    "Also send one prompt asking for a single word, with a 60 second timeout, and report whether it was answered or the kind of error. Off by default.",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** How long `--version` and `auth status` may each take, in milliseconds. */
export const QUICK_TIMEOUT_MS = 4_000;
/** How long the live prompt may take, in milliseconds: the spec's 60 seconds. */
export const LIVE_TIMEOUT_MS = 60_000;
/** The prompt the live check sends. */
export const LIVE_PROMPT = "Reply with the single word OK.";
/** The environment variables a credential can come from. Only their names are recorded. */
export const CREDENTIAL_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;

/**
 * swamp's sign-in secrets: never given to claude, and removed from every
 * recorded string if claude prints one. This covers every answer to Y133
 * (SIGNIN-VARS): `SWAMP_API_KEY_FILE` holds the path of a key file.
 * `SWAMP_NESTED_GATE_PASS` is the signed pass swamp sets for the extensions it
 * runs; it holds no key, but with it a claude hook or MCP server could run
 * swamp without signing in while the check runs (F1).
 */
export const SWAMP_SIGN_IN_SECRETS: readonly string[] = [
  "SWAMP_API_KEY",
  "SWAMP_API_KEY_FILE",
  "SWAMP_SIGNIN_TOKEN",
  "SWAMP_NESTED_GATE_PASS",
];

/**
 * swamp's sign-in folder variables. They hold where settings live, not
 * secrets, so claude keeps them like any other variable: `XDG_CONFIG_HOME`
 * may be where claude's own settings are.
 */
export const SIGN_IN_FOLDERS: readonly string[] = [
  "SWAMP_CONFIG_DIR",
  "SWAMP_HOME",
  "XDG_CONFIG_HOME",
];

/**
 * The environment claude runs with: the caller's, without
 * {@link SWAMP_SIGN_IN_SECRETS}. Everything claude needs for its own sign-in,
 * such as `HOME`, `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`, is kept.
 */
export function claudeEnv(
  caller: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(caller).filter(([k]) => !SWAMP_SIGN_IN_SECRETS.includes(k)),
  );
}

/** What one run finds out about the claude CLI. */
export const ItemSchema = z.object({
  path: z.string().describe(
    "Where claude is on PATH, with the home folder written ~",
  ),
  version: z.string().nullable().describe(
    "The version claude --version reports, or null",
  ),
  signedIn: z.union([z.boolean(), z.literal("unknown")]).describe(
    "Whether claude auth status says it is signed in; unknown when that can't be told",
  ),
  authStatus: z.enum(["ok", "unavailable", "timeout"]).describe(
    "Whether claude auth status answered; unavailable when this CLI has no such command",
  ),
  method: z.string().nullable().describe(
    "How it is signed in: subscription login, ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, or as reported",
  ),
  envCredentials: z.array(z.enum(CREDENTIAL_VARIABLES)).describe(
    "Which credential variables are set, by name only",
  ),
  live: z.enum([
    "not-run",
    "answered",
    "timeout",
    "not-signed-in",
    "network",
    "other",
  ]).describe(
    "The live check: not run, answered, or the kind of error",
  ),
  text: z.string().describe("The answer in one line"),
});
/** What one run finds out about the claude CLI. */
export type Item = z.infer<typeof ItemSchema>;

/**
 * One run's result. One item when claude is on PATH: where claude is (path),
 * its version, whether it is signed in (true, false, or unknown when claude
 * auth status does not exist), how (subscription login, ANTHROPIC_API_KEY or
 * CLAUDE_CODE_OAUTH_TOKEN), which of those two variables are set (names only),
 * the live result (not-run, answered, or an error kind: timeout, not-signed-
 * in, network, other) and a one-line text answer. No item when claude is not
 * on PATH. No email, organisation name or id from claude auth status is
 * recorded, and anything that looks like a token or key is removed from every
 * recorded string.
 */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(ItemSchema),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** What `run` reads from outside, swappable in tests. */
export interface RunDeps {
  /** Looks up an environment variable; by default the process environment. */
  env?: (name: string) => string | undefined;
  /** The whole environment claude's is made from; by default the process environment. */
  environment?: () => Record<string, string>;
  /** The time limit of each quick command, in milliseconds. */
  quickTimeoutMs?: number;
  /** The time limit of the live prompt, in milliseconds. */
  liveTimeoutMs?: number;
}

const REDACTED = "<redacted>";

/** Shapes of text that are a credential, each replaced whole. */
const CREDENTIAL_SHAPES: RegExp[] = [
  // Anthropic, OpenAI-style and GitHub keys and tokens.
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  // JSON Web Tokens. The first part is `eyJ` and at most 1024 more
  // characters, so a long run of token characters holding many `eyJ` is read
  // in linear time (F9). The other two parts are unbounded but still linear:
  // each ends at the first character it can't take.
  /\beyJ[A-Za-z0-9_-]{5,1024}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
  // Email addresses. The parts are bounded at the longest an address may
  // have (64 before the @, 255 after), so a long run of address characters
  // with no @ is read in linear time (F9).
  /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,}/g,
];

/** Bearer and Basic credentials: the scheme stays, the value goes. */
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;

/**
 * A name that says token, key, secret or password, then a value: the name
 * stays, the value goes. The match starts at the word itself, so whatever
 * comes before it in the name may be any length (F10). After the word, the
 * rest of the name is at most 64 characters, and spaces are read as 64 on
 * each side of an optional quote before the separator (128 with no quote),
 * and 64 after it, so a long line is read in linear time, not quadratic (F8).
 */
const NAMED_VALUE =
  /((?:token|key|secret|passw(?:or)?d)[A-Za-z0-9_-]{0,64}\s{0,64}["']?\s{0,64}[:=]\s{0,64}["']?)[^\s"',;]+/gi;

/** Any long unbroken run of token characters. Not applied to paths. */
const LONG_RUN = /[A-Za-z0-9_\-+/=.]{32,}/g;

/**
 * Remove whatever looks like a credential from text: the exact values given
 * (the credential variables' and swamp's secrets' values, 6 characters or
 * more, each plain and JSON-escaped, every place they appear, removed as one
 * stretch where they overlap or touch), known key and token shapes, the value
 * of a Bearer or Basic header or after a name like token or key, email
 * addresses and, unless `longRuns` is false, any run of 32 or more token
 * characters.
 */
export function redact(
  text: string,
  secrets: string[],
  longRuns = true,
): string {
  // Every place each value appears, plain and as JSON writes it escaped (F3),
  // is marked first and the marks replaced once, so values that hold,
  // overlap or touch one another go as one stretch, with no tail left (F5).
  const forms = secrets.filter((s) => s.length >= 6).flatMap((s) => {
    const escaped = JSON.stringify(s).slice(1, -1);
    return escaped === s ? [s] : [s, escaped];
  });
  const mark = new Uint8Array(text.length);
  for (const form of forms) {
    // Each form marks only what it hasn't marked yet, so marking is linear
    // in the text. Finding the places is too for a value that doesn't overlap
    // itself; one that does can take up to text × value (F13).
    let upTo = 0;
    for (
      let at = text.indexOf(form);
      at >= 0;
      at = text.indexOf(form, at + 1)
    ) {
      mark.fill(1, Math.max(at, upTo), at + form.length);
      upTo = at + form.length;
    }
  }
  const parts: string[] = [];
  let from = 0;
  for (let at = mark.indexOf(1); at >= 0; at = mark.indexOf(1, from)) {
    parts.push(text.slice(from, at), REDACTED);
    const end = mark.indexOf(0, at);
    from = end < 0 ? text.length : end;
  }
  parts.push(text.slice(from));
  let out = parts.join("");
  for (const shape of CREDENTIAL_SHAPES) out = out.replace(shape, REDACTED);
  out = out.replace(AUTH_SCHEME, `$1 ${REDACTED}`);
  out = out.replace(NAMED_VALUE, `$1${REDACTED}`);
  if (longRuns) out = out.replace(LONG_RUN, REDACTED);
  return out;
}

interface Exec {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const MAX_OUTPUT = 64 * 1024;

async function readAll(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<string> {
  const reader = stream.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size < MAX_OUTPUT) {
        chunks.push(value);
        size += value.length;
      }
    }
  } catch {
    // Cancelled at the time limit: keep what was read.
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all.subarray(0, MAX_OUTPUT));
}

/**
 * Run one command and collect its output, for at most `timeoutMs`. At the
 * limit the command is killed and its output streams are cancelled, so a
 * child process that still holds them open can't keep the check waiting.
 */
async function exec(
  path: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs: number,
  stdin?: string,
): Promise<Exec> {
  let child: Deno.ChildProcess;
  try {
    // swamp-quality-ignore deno-command
    child = new Deno.Command(path, {
      args,
      // Only what claudeEnv gives: no swamp sign-in secret (ADR 0001).
      env,
      clearEnv: true,
      stdin: stdin === undefined ? "null" : "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
  } catch (error) {
    return { code: null, stdout: "", stderr: String(error), timedOut: false };
  }
  const stop = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
    stop.abort();
  }, timeoutMs);
  try {
    if (stdin !== undefined) {
      const writer = child.stdin.getWriter();
      await writer.write(new TextEncoder().encode(stdin)).catch(() => {});
      await writer.close().catch(() => {});
    }
    const [stdout, stderr, status] = await Promise.all([
      readAll(child.stdout, stop.signal),
      readAll(child.stderr, stop.signal),
      child.status,
    ]);
    return { code: timedOut ? null : status.code, stdout, stderr, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

/** The first executable file named claude on PATH, following symlinks. */
async function findClaude(path: string | undefined): Promise<string | null> {
  for (const dir of (path ?? "").split(":")) {
    if (!dir) continue;
    const candidate = `${dir.replace(/\/+$/, "")}/claude`;
    try {
      const info = await Deno.stat(candidate);
      if (info.isFile && info.mode !== null && (info.mode & 0o111) !== 0) {
        return candidate;
      }
    } catch {
      // Not there, or not readable: try the next folder.
    }
  }
  return null;
}

const METHODS: Record<string, string> = {
  "claude.ai": "subscription login",
  "api_key": "ANTHROPIC_API_KEY",
  "oauth_token": "CLAUDE_CODE_OAUTH_TOKEN",
};

const NOT_SIGNED_IN =
  /not logged in|\/login|invalid api key|invalid x-api-key|authenticat|unauthori[sz]ed|\b401\b|\b403\b|oauth token has expired|credit balance/i;
const NETWORK =
  /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up|getaddrinfo/i;

/** The kind of answer the live prompt got. */
function classifyLive(result: Exec): Item["live"] {
  if (result.timedOut) return "timeout";
  if (result.code === 0 && result.stdout.trim() !== "") return "answered";
  const said = `${result.stdout}\n${result.stderr}`;
  if (NOT_SIGNED_IN.test(said)) return "not-signed-in";
  if (NETWORK.test(said)) return "network";
  return "other";
}

/** Sign-in as claude auth status --json tells it: only loggedIn and authMethod are read. */
function readAuth(
  result: Exec,
  secrets: string[],
): Pick<Item, "signedIn" | "authStatus" | "method"> {
  if (result.timedOut) {
    return { signedIn: "unknown", authStatus: "timeout", method: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return { signedIn: "unknown", authStatus: "unavailable", method: null };
  }
  const status = parsed as { loggedIn?: unknown; authMethod?: unknown };
  if (typeof status?.loggedIn !== "boolean") {
    return { signedIn: "unknown", authStatus: "unavailable", method: null };
  }
  if (!status.loggedIn) {
    return { signedIn: false, authStatus: "ok", method: null };
  }
  const raw = typeof status.authMethod === "string" ? status.authMethod : "";
  const method = METHODS[raw] ??
    (raw ? redact(raw, secrets).slice(0, 80) : null);
  return { signedIn: true, authStatus: "ok", method };
}

const LIVE_WORDS: Record<Item["live"], string> = {
  "not-run": "live check not run",
  "answered": "live check answered",
  "timeout": "live check failed: timeout",
  "not-signed-in": "live check failed: not signed in",
  "network": "live check failed: network",
  "other": "live check failed: other error",
};

/** The one-line answer, made only of fields that are already redacted and fixed words. */
function describe(item: Omit<Item, "text">): string {
  const version = item.version === null
    ? "Claude Code (version unknown)"
    : `Claude Code ${item.version}`;
  const signIn = item.signedIn === true
    ? `signed in by ${item.method ?? "an unknown method"}`
    : item.signedIn === false
    ? "not signed in"
    : item.authStatus === "timeout"
    ? "sign-in unknown (claude auth status timed out)"
    : "sign-in unknown (claude auth status is not available)";
  const env = item.envCredentials.length
    ? `; credentials in the environment: ${item.envCredentials.join(", ")}`
    : "";
  return `${version} at ${item.path}: ${signIn}${env}; ${
    LIVE_WORDS[item.live]
  }.`;
}

/**
 * Report whether the claude CLI is installed, its version, and whether and how it is signed in, never showing a credential, with an optional one-word live prompt.
 *
 * Runs only `claude --version`, `claude auth status --json` and, when `live`
 * is true, one `claude -p` prompt that saves no session. Changes nothing.
 * Returns no item when claude is not on PATH.
 */
export async function run(
  args: RunArgs,
  _settings: GlobalArgs,
  deps: RunDeps = {},
): Promise<Item[]> {
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const quick = deps.quickTimeoutMs ?? QUICK_TIMEOUT_MS;
  const claude = await findClaude(env("PATH"));
  if (claude === null) return [];

  // Read now, for this run only; never kept.
  const childEnv = claudeEnv(
    (deps.environment ?? (() => Deno.env.toObject()))(),
  );
  const secrets = [...CREDENTIAL_VARIABLES, ...SWAMP_SIGN_IN_SECRETS].map((
    name,
  ) => env(name) ?? "").filter((v) => v !== "");
  const envCredentials = CREDENTIAL_VARIABLES.filter((name) =>
    (env(name) ?? "") !== ""
  );

  const home = (env("HOME") ?? "").replace(/\/+$/, "");
  const shown = home && claude.startsWith(`${home}/`)
    ? `~${claude.slice(home.length)}`
    : claude;
  const path = redact(shown, secrets, false);

  const versionRun = await exec(claude, ["--version"], childEnv, quick);
  const firstLine = versionRun.code === 0
    ? versionRun.stdout.split("\n")[0].trim()
    : "";
  const version = firstLine === ""
    ? null
    : (firstLine.match(/^\d+(?:\.\d+)+/)?.[0] ??
      redact(firstLine, secrets).slice(0, 80));

  const auth = readAuth(
    await exec(claude, ["auth", "status", "--json"], childEnv, quick),
    secrets,
  );

  let live: Item["live"] = "not-run";
  if (args.live) {
    live = classifyLive(
      await exec(
        claude,
        [
          "-p",
          "--no-session-persistence",
          "--tools",
          "",
          "--output-format",
          "text",
        ],
        childEnv,
        deps.liveTimeoutMs ?? LIVE_TIMEOUT_MS,
        LIVE_PROMPT,
      ),
    );
  }

  const item = { path, version, ...auth, envCredentials, live };
  return [{ ...item, text: describe(item) }];
}

/** What the run method calls. Tests swap `run` here to check the wiring without the real behaviour. */
export const behaviour = { run };

interface MethodContext {
  globalArgs: GlobalArgs;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The `@puddleworks/claude-auth-check` model: one `run` method that writes one result. */
export const model = {
  type: "@puddleworks/claude-auth-check",
  version: "2026.12.23.1",
  globalArguments: GlobalArgsSchema,
  // Moves existing instances' typeVersion along; the model has no settings.
  upgrades: [
    {
      toVersion: "2026.12.23.1",
      description:
        "claude no longer gets swamp's sign-in secrets (CAC-FIX a); no settings changed",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    result: {
      description:
        "One item when claude is on PATH: where claude is (path), its version, " +
        "whether it is signed in (true, false, or unknown when claude auth " +
        "status does not exist), how (subscription login, ANTHROPIC_API_KEY or " +
        "CLAUDE_CODE_OAUTH_TOKEN), which of those two variables are set (names " +
        "only), the live result (not-run, answered, or an error kind: timeout, " +
        "not-signed-in, network, other) and a one-line text answer. No item " +
        "when claude is not on PATH. No email, organisation name or id from " +
        "claude auth status is recorded, and anything that looks like a token " +
        "or key is removed from every recorded string.",
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        "Report whether the claude CLI is installed, its version, and whether and how it is signed in, never showing a credential, with an optional one-word live prompt.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        const items = await behaviour.run(args, context.globalArgs);
        const result: Result = { args, items, ranAt: new Date().toISOString() };
        const handle = await context.writeResource("result", "result", result);
        return { dataHandles: [handle] };
      },
    },
  },
};
