/**
 * Tests for @puddleworks/claude-auth-check.
 *
 * Run with the "Test it" command in README.md.
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { assertSpyCallArgs, stub } from "jsr:@std/testing@1.0.21/mock";
import {
  behaviour,
  type GlobalArgs,
  GlobalArgsSchema,
  model,
  ResultSchema,
  RunArgsSchema,
} from "./claude_auth_check.ts";

/** Values for the required inputs. */
const REQUIRED = {};

/**
 * Placeholders that only need to pass the schema: these tests stub `run`.
 * Tests of the real behaviour call `run` with working settings of their own.
 */
const SETTINGS: GlobalArgs = {};

Deno.test("model type matches the app spec", () => {
  assertEquals(model.type, "@puddleworks/claude-auth-check");
});

Deno.test("run arguments are exactly the specification inputs", () => {
  assertEquals(Object.keys(RunArgsSchema.shape).sort(), ["live"]);
});

Deno.test("run arguments apply the specification defaults", () => {
  assertEquals(RunArgsSchema.parse(REQUIRED), { live: false });
});

Deno.test("run arguments reject values of the wrong type", () => {
  const wrong: Array<[string, unknown]> = [
    ["live", "yes"],
  ];
  for (const [name, value] of wrong) {
    assertEquals(
      RunArgsSchema.safeParse({ ...REQUIRED, [name]: value }).success,
      false,
      name,
    );
  }
});

Deno.test("run writes one result resource with the arguments it ran with", async () => {
  using runStub = stub(behaviour, "run", () => Promise.resolve([]));
  const args = RunArgsSchema.parse(REQUIRED);
  const writes: Array<{ specName: string; data: Record<string, unknown> }> = [];
  const out = await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (specName, name, data) => {
      // swamp keeps `latest` for a data item's newest version.
      if (name === "latest") throw new Error("the name latest is swamp's own");
      writes.push({ specName, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(out.dataHandles.length, 1);
  assertSpyCallArgs(runStub, 0, [args, SETTINGS]);
  assertEquals(writes.length, 1);
  assertEquals(writes[0].specName, "result");
  assertEquals(writes[0].data.args, args);
  assertEquals(ResultSchema.safeParse(writes[0].data).success, true);
});

// ---------------------------------------------------------------------------
// The behaviour. These tests call `run` directly with a fake `claude`: a shell
// script in a temp directory, first on the PATH given through `env`. Each fake
// logs its arguments to args.log beside it and prints the fixtures written for
// that test.
// ---------------------------------------------------------------------------

import { assert, assertFalse, assertMatch } from "jsr:@std/assert@1.0.19";
import { parse as parseYaml } from "jsr:@std/yaml@1.0.12";
import {
  claudeEnv,
  type Item,
  redact,
  run,
  SIGN_IN_FOLDERS,
  SWAMP_SIGN_IN_SECRETS,
} from "./claude_auth_check.ts";

/** What one call of the fake prints, keyed by the command it answers. */
interface Reply {
  out?: string;
  err?: string;
  code?: number;
  /** Seconds the fake sleeps first, in a child of its shell (not exec'd). */
  sleep?: number;
}

interface FakeOptions {
  version?: Reply;
  auth?: Reply;
  live?: Reply;
  /** Make the fake a symlink to the script, as installers do. */
  symlink?: boolean;
  /** Leave the execute bit off. */
  notExecutable?: boolean;
}

const SIGNED_IN_SUBSCRIPTION = JSON.stringify({
  loggedIn: true,
  authMethod: "claude.ai",
  apiProvider: "firstParty",
  email: "someone@example.com",
  orgName: "someone@example.com's Organization",
  orgId: "0f6e1c1e-1111-2222-3333-444455556666",
});

/** Temp folders the tests made, removed when the test module ends. */
const TEMP_DIRS: string[] = [];

/** Make a temp folder that is removed when the test module ends. */
async function tempDir(prefix: string): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix });
  TEMP_DIRS.push(dir);
  return dir;
}

globalThis.addEventListener("unload", () => {
  for (const dir of TEMP_DIRS) {
    try {
      Deno.removeSync(dir, { recursive: true });
    } catch {
      // Already gone.
    }
  }
});

/** Write a fake `claude` and return the PATH directory it is in. */
async function fakeClaude(
  opts: FakeOptions,
): Promise<{ bin: string; dir: string }> {
  const dir = await tempDir("fake-claude-");
  const bin = `${dir}/bin`;
  await Deno.mkdir(bin);
  // What the fake records of its own calls; not part of what it answers.
  await Deno.mkdir(`${dir}/rec`);
  const write = async (name: string, reply: Reply | undefined) => {
    if (!reply) return;
    if (reply.out !== undefined) {
      await Deno.writeTextFile(`${dir}/${name}.out`, reply.out);
    }
    if (reply.err !== undefined) {
      await Deno.writeTextFile(`${dir}/${name}.err`, reply.err);
    }
    await Deno.writeTextFile(`${dir}/${name}.code`, String(reply.code ?? 0));
    if (reply.sleep) {
      await Deno.writeTextFile(`${dir}/${name}.sleep`, String(reply.sleep));
    }
  };
  await write("version", opts.version ?? { out: "2.1.341 (Claude Code)\n" });
  await write("auth", opts.auth ?? { out: SIGNED_IN_SUBSCRIPTION });
  await write("live", opts.live ?? { out: "OK\n" });
  const script = `#!/bin/sh
D='${dir}'
echo "$*" >> "$D/args.log"
N=$(cat "$D/rec/calls" 2>/dev/null || echo 0)
# Names only, never values: lines that don't start "export " are parts of a value.
export -p | while IFS= read -r l; do
  case $l in "export "*) n=\${l#export }; echo "\${n%%=*}" ;; esac
done > "$D/rec/env.$N.log"
echo $((N + 1)) > "$D/rec/calls"
case "$1" in
  --version) K=version ;;
  auth) K=auth ;;
  -p) K=live; cat > /dev/null ;;
  *) echo "unexpected call: $*" >&2; exit 64 ;;
esac
if [ -f "$D/$K.sleep" ]; then sleep "$(cat "$D/$K.sleep")"; fi
[ -f "$D/$K.out" ] && cat "$D/$K.out"
[ -f "$D/$K.err" ] && cat "$D/$K.err" >&2
exit "$(cat "$D/$K.code" 2>/dev/null || echo 0)"
`;
  const target = opts.symlink ? `${dir}/versions-2.1.341` : `${bin}/claude`;
  await Deno.writeTextFile(target, script);
  await Deno.chmod(target, opts.notExecutable ? 0o644 : 0o755);
  if (opts.symlink) await Deno.symlink(target, `${bin}/claude`);
  return { bin, dir };
}

/** An env lookup with only the variables given. */
function envOf(
  vars: Record<string, string>,
): (name: string) => string | undefined {
  return (name) => vars[name];
}

async function argsLog(dir: string): Promise<string[]> {
  try {
    return (await Deno.readTextFile(`${dir}/args.log`)).trim().split("\n")
      .filter((l) => l);
  } catch {
    return [];
  }
}

/**
 * Made-up credentials, built from parts so no credential-shaped text sits in
 * this file for scanners to flag. None of them is real.
 */
function fixture(...parts: string[]): string {
  return parts.join("");
}

const HOME = "/home/someone";

async function runWith(
  opts: FakeOptions,
  live: boolean,
  extra: Record<string, string> = {},
  limits: { quickTimeoutMs?: number; liveTimeoutMs?: number } = {},
) {
  const fake = await fakeClaude(opts);
  const items = await run({ live }, {}, {
    env: envOf({ PATH: `/nonexistent-dir:${fake.bin}`, HOME, ...extra }),
    ...limits,
  });
  return { items, fake, args: await argsLog(fake.dir) };
}

// AC1 ------------------------------------------------------------------------

Deno.test("AC1: reports installed, version and subscription sign-in without running a prompt", async () => {
  const { items, fake, args } = await runWith({}, false);
  assertEquals(items.length, 1);
  const item = items[0];
  assertEquals(item.path, `${fake.bin}/claude`);
  assertEquals(item.version, "2.1.341");
  assertEquals(item.signedIn, true);
  assertEquals(item.authStatus, "ok");
  assertEquals(item.method, "subscription login");
  assertEquals(item.envCredentials, []);
  assertEquals(item.live, "not-run");
  assertEquals(args, ["--version", "auth status --json"]);
  assertMatch(
    item.text,
    /^Claude Code 2\.1\.341 at .*: signed in by subscription login; live check not run\.$/,
  );
});

Deno.test("AC1: an API key from the environment is named, never shown", async () => {
  const key = fixture("sk", "-ant-api03-", "A".repeat(40));
  const { items } = await runWith(
    {
      auth: {
        out: JSON.stringify({
          loggedIn: true,
          authMethod: "api_key",
          apiProvider: "firstParty",
        }),
      },
    },
    false,
    { ANTHROPIC_API_KEY: key },
  );
  assertEquals(items[0].method, "ANTHROPIC_API_KEY");
  assertEquals(items[0].envCredentials, ["ANTHROPIC_API_KEY"]);
  assertFalse(JSON.stringify(items).includes(key));
  assertMatch(
    items[0].text,
    /credentials in the environment: ANTHROPIC_API_KEY/,
  );
});

Deno.test("AC1: an OAuth token from the environment is named, never shown", async () => {
  const token = fixture("sk", "-ant-oat01-", "b".repeat(40));
  const { items } = await runWith(
    {
      auth: {
        out: JSON.stringify({
          loggedIn: true,
          authMethod: "oauth_token",
          apiProvider: "firstParty",
        }),
      },
    },
    false,
    { CLAUDE_CODE_OAUTH_TOKEN: token, ANTHROPIC_API_KEY: "" },
  );
  assertEquals(items[0].method, "CLAUDE_CODE_OAUTH_TOKEN");
  assertEquals(items[0].envCredentials, ["CLAUDE_CODE_OAUTH_TOKEN"]);
  assertFalse(JSON.stringify(items).includes(token));
});

Deno.test("AC1: signed out is reported as signed out", async () => {
  const { items } = await runWith(
    {
      auth: {
        out: JSON.stringify({ loggedIn: false, authMethod: "none" }),
        code: 1,
      },
    },
    false,
  );
  assertEquals(items[0].signedIn, false);
  assertEquals(items[0].authStatus, "ok");
  assertEquals(items[0].method, null);
  assertMatch(items[0].text, /: not signed in;/);
});

Deno.test("AC1: a claude installed as a symlink is found", async () => {
  const { items } = await runWith({ symlink: true }, false);
  assertEquals(items.length, 1);
  assertEquals(items[0].version, "2.1.341");
});

Deno.test("AC1: the path under HOME is written with ~ and long path parts are kept", async () => {
  const home = await tempDir("home-");
  const bin = `${home}/.nvm/versions/node/v22.11.0/bin`;
  await Deno.mkdir(bin, { recursive: true });
  const fake = await fakeClaude({});
  await Deno.copyFile(`${fake.bin}/claude`, `${bin}/claude`);
  await Deno.chmod(`${bin}/claude`, 0o755);
  const items = await run({ live: false }, {}, {
    env: envOf({ PATH: bin, HOME: home }),
  });
  assertEquals(items[0].path, "~/.nvm/versions/node/v22.11.0/bin/claude");
  assertMatch(
    items[0].text,
    / at ~\/\.nvm\/versions\/node\/v22\.11\.0\/bin\/claude: /,
  );
});

Deno.test("AC1: the recipe runs the quick check only, and answers with each item's text", async () => {
  const wf = parseYaml(
    await Deno.readTextFile(
      new URL(
        "../../workflows/workflow-claude-auth-check-recipe.yaml",
        import.meta.url,
      ),
    ),
  ) as {
    tags: { puddlerouterRecipe: string };
    jobs: Array<
      {
        steps: Array<
          { task: { methodName: string; inputs: Record<string, unknown> } }
        >;
      }
    >;
  };
  const task = wf.jobs[0].steps[0].task;
  assertEquals(task.methodName, "run");
  assertEquals(task.inputs, {});
  const tag = JSON.parse(wf.tags.puddlerouterRecipe);
  assertEquals(tag.inputs, {});
  assertEquals(tag.each, { path: "items", line: "{text}" });
  assertEquals(tag.template, "{lines}");
  const pattern = new RegExp(tag.pattern, "i");
  for (const phrase of ["is claude code signed in", "check claude auth"]) {
    assert(pattern.test(phrase), phrase);
  }
  const manifest = parseYaml(
    await Deno.readTextFile(new URL("../../manifest.yaml", import.meta.url)),
  ) as { labels: string[] };
  assert(manifest.labels.includes("effects-read"));
});

// AC2 ------------------------------------------------------------------------

Deno.test("AC2: no claude on PATH gives no item, so the recipe says it is not installed", async () => {
  const empty = await tempDir("empty-");
  const items = await run({ live: true }, {}, {
    env: envOf({ PATH: `${empty}:/nonexistent`, HOME }),
  });
  assertEquals(items, []);
  const wf = parseYaml(
    await Deno.readTextFile(
      new URL(
        "../../workflows/workflow-claude-auth-check-recipe.yaml",
        import.meta.url,
      ),
    ),
  ) as { tags: { puddlerouterRecipe: string } };
  assertEquals(
    JSON.parse(wf.tags.puddlerouterRecipe).empty,
    "Claude Code is not installed.",
  );
});

Deno.test("AC2: a claude file without the execute bit is not taken as installed", async () => {
  const { items, args } = await runWith({ notExecutable: true }, false);
  assertEquals(items, []);
  assertEquals(args, []);
});

Deno.test("AC2: no PATH at all gives no item", async () => {
  assertEquals(await run({ live: false }, {}, { env: envOf({ HOME }) }), []);
});

// AC3 ------------------------------------------------------------------------

Deno.test("AC3: with live on, an answered prompt is reported as answered", async () => {
  const { items, args } = await runWith({}, true);
  assertEquals(items[0].live, "answered");
  assertEquals(args.length, 3);
  assertMatch(
    args[2],
    /^-p --no-session-persistence --tools {2}--output-format text$/,
  );
  assertMatch(items[0].text, /live check answered\.$/);
});

Deno.test("AC3: a prompt that runs past the time limit is a timeout, and the check ends promptly", async () => {
  const started = Date.now();
  const { items } = await runWith(
    { live: { out: "OK\n", sleep: 5 } },
    true,
    {},
    { liveTimeoutMs: 300 },
  );
  assertEquals(items[0].live, "timeout");
  assert(Date.now() - started < 2500, `took ${Date.now() - started} ms`);
});

Deno.test("AC3: a sign-in error is reported as not-signed-in", async () => {
  const { items } = await runWith({
    live: { err: "Invalid API key · Please run /login\n", code: 1 },
  }, true);
  assertEquals(items[0].live, "not-signed-in");
  assertMatch(items[0].text, /live check failed: not signed in\.$/);
});

Deno.test("AC3: a network error is reported as network", async () => {
  const { items } = await runWith(
    {
      live: {
        err: "API Error: getaddrinfo ENOTFOUND api.anthropic.com\n",
        code: 1,
      },
    },
    true,
  );
  assertEquals(items[0].live, "network");
});

Deno.test("AC3: any other failure is reported as other", async () => {
  const { items } = await runWith({
    live: { err: "something else broke\n", code: 2 },
  }, true);
  assertEquals(items[0].live, "other");
});

Deno.test("AC3: an empty answer is not counted as answered", async () => {
  const { items } = await runWith({ live: { out: "" } }, true);
  assertEquals(items[0].live, "other");
});

Deno.test("AC3: the live time limit defaults to 60 seconds", async () => {
  const { LIVE_TIMEOUT_MS } = await import("./claude_auth_check.ts");
  assertEquals(LIVE_TIMEOUT_MS, 60_000);
});

// AC4 ------------------------------------------------------------------------

const SECRETS = [
  fixture("sk", "-ant-oat01-", "Zx9yW8vU7tS6rQ5pO4nM3lK2jI1hG0fE"),
  fixture("sk", "-ant-api03-", "Qw3rTy7uI9oP1aS5dF7gH9jK2lZ4xC6v"),
  fixture(
    "ey",
    "JhbGciOiJIUzI1NiJ9.",
    "ey",
    "JzdWIiOiIxMjM0NTY3ODkwIn0.",
    "dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  ),
  fixture("gh", "p_", "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jL5"),
  "someone@example.com",
  "plain-secret-value-xyz",
  "s3cr3tPassw0rd",
];

Deno.test("AC4: no recorded output holds a token, key or email the fake CLI prints", async () => {
  const leak = SECRETS.join(fixture(" tok", "en: ", "abc123def456 "));
  const { items } = await runWith(
    {
      version: { out: `2.1.341 (Claude Code) ${leak}\n` },
      auth: {
        out: JSON.stringify({
          loggedIn: true,
          authMethod: `weird-method ${leak} key=s3cr3tPassw0rd`,
          apiProvider: leak,
          email: SECRETS[4],
          token: SECRETS[0],
        }),
      },
      live: {
        err: `Invalid API key ${leak} Authorization: Bearer ${SECRETS[1]}\n`,
        code: 1,
      },
    },
    true,
    {
      ANTHROPIC_API_KEY: "plain-secret-value-xyz",
      CLAUDE_CODE_OAUTH_TOKEN: SECRETS[0],
    },
  );
  const recorded = JSON.stringify(items);
  for (const secret of SECRETS) assertFalse(recorded.includes(secret), secret);
  assertFalse(recorded.includes("abc123def456"));
});

Deno.test("AC4: a version line that is not a version is recorded redacted", async () => {
  const { items } = await runWith({
    version: { out: `claude token=${SECRETS[0]}\n` },
  }, false);
  assertFalse(JSON.stringify(items).includes(SECRETS[0]));
  assert(items[0].version === null || !items[0].version.includes("sk-ant"));
});

Deno.test("AC4: redact removes what looks like a credential", () => {
  const must = [
    ...SECRETS.slice(0, 5),
    fixture("Bear", "er ", "abcdefghijklmnop"),
    "token: 123456",
    "api_key=xyz",
    fixture("x-api-", "key: ", "1234abcd"),
    "password=hunter2",
    "a".repeat(40),
  ];
  for (const text of must) {
    const out = redact(`before ${text} after`, ["plain-secret-value-xyz"]);
    assertMatch(out, /<redacted>/, text);
    assertMatch(out, /^before /, text);
  }
  assertFalse(
    redact("x plain-secret-value-xyz y", ["plain-secret-value-xyz"]).includes(
      "plain-secret",
    ),
  );
});

Deno.test("AC4: redact keeps what is not a credential", () => {
  const keep = [
    "2.1.341 (Claude Code)",
    "subscription login",
    "firstParty",
    "~/.local/bin/claude",
    "claude.ai",
    "Not logged in",
  ];
  for (const text of keep) assertEquals(redact(text, []), text);
});

// AC5 ------------------------------------------------------------------------

/** Names, sizes and contents of every file under dir, but args.log. */
async function snapshot(dir: string): Promise<string> {
  const lines: string[] = [];
  const walk = async (d: string) => {
    for await (const e of Deno.readDir(d)) {
      const p = `${d}/${e.name}`;
      if (e.name === "args.log" || e.name === "rec") continue;
      if (e.isDirectory) await walk(p);
      else if (e.isSymlink) lines.push(`${p} -> ${await Deno.readLink(p)}`);
      else lines.push(`${p} ${await Deno.readTextFile(p)}`);
    }
  };
  await walk(dir);
  return lines.sort().join("\n");
}

Deno.test("AC5: it runs only the read commands and changes no file", async () => {
  for (const live of [false, true]) {
    const fake = await fakeClaude({});
    const before = await snapshot(fake.dir);
    await run({ live }, {}, { env: envOf({ PATH: fake.bin, HOME }) });
    assertEquals(await snapshot(fake.dir), before);
    const expected = ["--version", "auth status --json"];
    if (live) {
      expected.push(
        "-p --no-session-persistence --tools  --output-format text",
      );
    }
    assertEquals(await argsLog(fake.dir), expected);
  }
});

Deno.test("AC5: the code sets no environment variable and writes no file", async () => {
  const source = await Deno.readTextFile(
    new URL("./claude_auth_check.ts", import.meta.url),
  );
  for (
    const call of [
      "Deno.env.set",
      "Deno.env.delete",
      "Deno.writeFile",
      "Deno.writeTextFile",
      "Deno.remove",
      "Deno.mkdir",
      "Deno.rename",
      "Deno.chmod",
      "Deno.create",
      "Deno.open",
    ]
  ) {
    assertFalse(source.includes(call), call);
  }
});

// The spec's assumption and the edges ------------------------------------------

Deno.test("assumption: no auth status command is reported as unknown, not signed out", async () => {
  const { items } = await runWith({
    auth: { err: "error: unknown command 'auth'\n", code: 1 },
  }, false);
  assertEquals(items[0].signedIn, "unknown");
  assertEquals(items[0].authStatus, "unavailable");
  assertEquals(items[0].method, null);
  assertMatch(
    items[0].text,
    /sign-in unknown \(claude auth status is not available\)/,
  );
});

Deno.test("assumption: auth status output that is not JSON is unknown", async () => {
  const { items } = await runWith(
    { auth: { out: "Logged in somehow\n" } },
    false,
  );
  assertEquals(items[0].signedIn, "unknown");
  assertEquals(items[0].authStatus, "unavailable");
});

Deno.test("a slow auth status is unknown with a timeout", async () => {
  const { items } = await runWith(
    { auth: { out: SIGNED_IN_SUBSCRIPTION, sleep: 5 } },
    false,
    {},
    { quickTimeoutMs: 300 },
  );
  assertEquals(items[0].signedIn, "unknown");
  assertEquals(items[0].authStatus, "timeout");
});

Deno.test("a failing --version still gives one item, with no version", async () => {
  const { items } = await runWith(
    { version: { err: "boom\n", code: 1 } },
    false,
  );
  assertEquals(items.length, 1);
  assertEquals(items[0].version, null);
  assertMatch(items[0].text, /^Claude Code \(version unknown\) at /);
});

Deno.test("items match the result schema", async () => {
  const { items } = await runWith({}, true);
  const parsed = ResultSchema.safeParse({
    args: { live: true },
    items,
    ranAt: new Date().toISOString(),
  });
  assert(parsed.success);
  const item: Item = items[0];
  assertEquals(Object.keys(item).sort(), [
    "authStatus",
    "envCredentials",
    "live",
    "method",
    "path",
    "signedIn",
    "text",
    "version",
  ]);
});

Deno.test("the app has no settings, as the spec says", () => {
  assertEquals(Object.keys(GlobalArgsSchema.shape), []);
});

// CAC-FIX a (Y136): claude never gets swamp's sign-in ----------------------

/** Canary values, made from parts: nothing real is read or sent. */
const swampCanary = (k: string) =>
  ["cnry136", k.toLowerCase().replaceAll("_", "")].join("");

/** The names one call of the fake was started with: it records names only. */
async function envNames(dir: string, call: number): Promise<string[]> {
  return (await Deno.readTextFile(`${dir}/rec/env.${call}.log`)).split("\n")
    .filter((n) => n !== "");
}

Deno.test("CAC-FIX a: the swamp sign-in secrets and the folders it keeps are pinned", () => {
  assertEquals([...SWAMP_SIGN_IN_SECRETS], [
    "SWAMP_API_KEY",
    "SWAMP_API_KEY_FILE",
    "SWAMP_SIGNIN_TOKEN",
    "SWAMP_NESTED_GATE_PASS",
  ]);
  assertEquals([...SIGN_IN_FOLDERS], [
    "SWAMP_CONFIG_DIR",
    "SWAMP_HOME",
    "XDG_CONFIG_HOME",
  ]);
});

Deno.test("CAC-FIX a: claude's environment is the caller's without swamp's secrets, folders and claude's own sign-in kept", () => {
  const caller: Record<string, string> = {
    PATH: "/bin",
    HOME,
    ANTHROPIC_API_KEY: "a1",
    CLAUDE_CODE_OAUTH_TOKEN: "a2",
    CLAUDE_CONFIG_DIR: "/c",
    OTHER: "o",
    ...Object.fromEntries(
      SWAMP_SIGN_IN_SECRETS.map((k) => [k, swampCanary(k)]),
    ),
    ...Object.fromEntries(SIGN_IN_FOLDERS.map((k) => [k, `/f/${k}`])),
  };
  const before = { ...caller };
  const env = claudeEnv(caller);
  for (const k of SWAMP_SIGN_IN_SECRETS) assertFalse(k in env, k);
  const kept = Object.keys(caller).filter((k) =>
    !SWAMP_SIGN_IN_SECRETS.includes(k)
  );
  assertEquals(Object.keys(env).sort(), kept.sort());
  for (const k of kept) assertEquals(env[k], caller[k], k);
  assertEquals(caller, before, "the caller's environment isn't changed");
});

Deno.test("CAC-FIX a: every claude call, quick and live, starts without swamp's secrets and with the rest", async () => {
  const fake = await fakeClaude({});
  const caller: Record<string, string> = {
    // Only the fake's folder and the shell's own: the fake is the only claude.
    PATH: `${fake.bin}:/usr/bin:/bin`,
    HOME,
    ANTHROPIC_API_KEY: fixture("sk", "-ant-", "c".repeat(30)),
    OTHER_SETTING: "kept",
    ...Object.fromEntries(
      SWAMP_SIGN_IN_SECRETS.map((k) => [k, swampCanary(k)]),
    ),
    ...Object.fromEntries(SIGN_IN_FOLDERS.map((k) => [k, `/f/${k}`])),
  };
  const items = await run({ live: true }, {}, {
    env: envOf(caller),
    environment: () => ({ ...caller }),
  });
  assertEquals(items.length, 1);
  assertEquals(await argsLog(fake.dir), [
    "--version",
    "auth status --json",
    "-p --no-session-persistence --tools  --output-format text",
  ]);
  for (const call of [0, 1, 2]) {
    const got = await envNames(fake.dir, call);
    assert(got.length > 0, `${call} recorded no names`);
    for (const k of SWAMP_SIGN_IN_SECRETS) {
      assertFalse(got.includes(k), `${call} ${k}`);
    }
    for (
      const k of [
        "PATH",
        "HOME",
        "ANTHROPIC_API_KEY",
        "OTHER_SETTING",
        ...SIGN_IN_FOLDERS,
      ]
    ) {
      assert(got.includes(k), `${call} ${k}`);
    }
  }
});

Deno.test("CAC-FIX a: a swamp secret value claude prints is never recorded", async () => {
  const caller: Record<string, string> = {
    HOME,
    ...Object.fromEntries(
      SWAMP_SIGN_IN_SECRETS.map((k) => [k, swampCanary(k)]),
    ),
  };
  const said = SWAMP_SIGN_IN_SECRETS.map(swampCanary).join(" ");
  const fake = await fakeClaude({
    version: { out: `build ${said}\n` },
    live: { err: `failed ${said}\n`, code: 1 },
  });
  caller.PATH = `${fake.bin}:/usr/bin:/bin`;
  const items = await run({ live: true }, {}, {
    env: envOf(caller),
    environment: () => ({ ...caller }),
  });
  const all = JSON.stringify(items);
  for (const v of SWAMP_SIGN_IN_SECRETS.map(swampCanary)) {
    assertFalse(all.includes(v), `${v} recorded: ${all}`);
  }
  assert(all.includes("<redacted>"), all);
});

Deno.test("CAC-FIX a: claude is started in one place, with an emptied environment", async () => {
  const source = await Deno.readTextFile(
    new URL("./claude_auth_check.ts", import.meta.url),
  );
  assertEquals(source.match(/new\s+Deno\.Command\b/g)?.length, 1);
  assertEquals(source.match(/Deno\.run\b/g), null);
  assertMatch(source, /clearEnv: true/);
});

Deno.test("the version is newer than the published 2026.12.10.1", async () => {
  const manifest = parseYaml(
    await Deno.readTextFile(new URL("../../manifest.yaml", import.meta.url)),
  ) as { version: string };
  assertEquals(model.version, manifest.version);
  assert(manifest.version > "2026.12.10.1", manifest.version);
});

Deno.test("existing instances upgrade to this version, with no settings changed", () => {
  const last = model.upgrades.at(-1)!;
  assertEquals(last.toVersion, model.version);
  const old = { kept: true };
  assertEquals(last.upgradeAttributes(old), { kept: true });
});

Deno.test("F3: redact hides a value that holds another whole, longest first, in either order", () => {
  const short = fixture("cnry", "136", "short");
  const long = `${short}${fixture("_", "tail")}`;
  for (const secrets of [[short, long], [long, short]]) {
    const out = redact(`a ${long} b ${short} c`, secrets, false);
    assertEquals(out, "a <redacted> b <redacted> c");
  }
});

Deno.test("F3: redact hides a value written with JSON escapes", () => {
  const value = fixture("cnry", '"136', "\\", "q");
  const escaped = JSON.stringify(value).slice(1, -1);
  assert(escaped !== value);
  const out = redact(`{"error":"bad ${escaped} here"}`, [value], false);
  assertFalse(out.includes(escaped), out);
  assertEquals(out, '{"error":"bad <redacted> here"}');
});

Deno.test("F4: with no environment given, run reads the real process environment and still strips swamp's secrets", async () => {
  const fake = await fakeClaude({});
  const names = [...SWAMP_SIGN_IN_SECRETS, "PATH", "CAC_FIX_KEPT"];
  const saved = Object.fromEntries(names.map((k) => [k, Deno.env.get(k)]));
  try {
    for (const k of SWAMP_SIGN_IN_SECRETS) Deno.env.set(k, swampCanary(k));
    Deno.env.set("CAC_FIX_KEPT", "kept");
    Deno.env.set("PATH", `${fake.bin}:/usr/bin:/bin`);
    const items = await run({ live: true }, {});
    assertEquals(items.length, 1);
    for (const call of [0, 1, 2]) {
      const got = await envNames(fake.dir, call);
      for (const k of SWAMP_SIGN_IN_SECRETS) {
        assertFalse(got.includes(k), `${call} ${k}`);
      }
      assert(got.includes("CAC_FIX_KEPT"), `${call} kept`);
      assert(got.includes("PATH"), `${call} PATH`);
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
});

Deno.test("F5: secrets that overlap or touch, printed back to back, leave no tail", () => {
  const a = fixture("cnry", "136", "head");
  const b = a.slice(-6) + fixture("_", "tail");
  const c = fixture("cnry", "136", "next");
  for (const secrets of [[a, b, c], [c, b, a]]) {
    // a and b overlap by six characters; c touches b's end.
    const out = redact(`x ${a}${b.slice(6)}${c} y`, secrets, false);
    assertEquals(out, "x <redacted> y");
  }
});

Deno.test("F7: a value with a quote or backslash printed plain, or printed twice, is removed each time", () => {
  for (
    const value of [fixture("cnry", '"136', "q"), fixture("cnry", "\\136", "b")]
  ) {
    assertEquals(
      redact(`plain ${value} again ${value} end`, [value], false),
      "plain <redacted> again <redacted> end",
    );
  }
});

Deno.test("F7: a value of 6 characters is removed, one of 5 is kept", () => {
  assertEquals(redact("a q1w2e3 b", ["q1w2e3"], false), "a <redacted> b");
  assertEquals(redact("a q1w2e b", ["q1w2e"], false), "a q1w2e b");
});

Deno.test("F8, F9: redact reads 64 KiB of any one shape in linear time", () => {
  const n = 64 * 1024;
  const fill = (s: string) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
  // On deno 2.9.7 the unbounded email pattern took about 5 s on each of the
  // first two, and the unbounded JWT header about 2.5 s on the third.
  const lines = [
    fill("a."),
    fill("a-"),
    fill("eyJ-"),
    "a@" + fill("a-"),
    `key${" ".repeat(n)}x`,
    fill("token-"),
  ];
  for (const text of lines) {
    for (const longRuns of [true, false]) {
      const at = performance.now();
      redact(text, [fixture("cnry", "136", "value")], longRuns);
      const ms = performance.now() - at;
      assert(ms < 1000, `${Math.round(ms)} ms on ${text.slice(0, 8)}…`);
    }
  }
});

Deno.test("F12: a check whose claude prints 64 KiB of address characters ends promptly", async () => {
  // 64,000 characters: under the 64 KiB cap, so the JSON still parses.
  const flood = "a.".repeat(32_000);
  const at = performance.now();
  const { items } = await runWith(
    {
      // Not a version, so redact reads the whole line; and an unknown method.
      version: { out: `${flood}\n` },
      auth: { out: JSON.stringify({ loggedIn: true, authMethod: flood }) },
    },
    false,
  );
  const ms = performance.now() - at;
  const recorded = JSON.stringify(items);
  // The flood reached redact twice: its long run is gone, removed whole.
  assertEquals(items[0].version, "<redacted>");
  assertEquals(items[0].method, "<redacted>");
  assertFalse(recorded.includes("a.".repeat(16)));
  assert(ms < 3000, `${Math.round(ms)} ms`);
});

Deno.test("F10, F11: a named value is removed whatever the length of the name before the word", () => {
  const cases: [string, string][] = [
    ["MY_SERVICE_API_KEY=hunter2Zq", "MY_SERVICE_API_KEY=<redacted>"],
    ["token_id: hunter2Zq", "token_id: <redacted>"],
    // 64 characters after the word, the most it reads.
    [`token${"x".repeat(64)}=hunter2Zq`, `token${"x".repeat(64)}=<redacted>`],
    // 64 and 65 characters before it, with quotes and a space around the colon.
    ...[64, 65].map((k): [string, string] => [
      `{"${"a".repeat(k)}_token": "hunter2Zq"}`,
      `{"${"a".repeat(k)}_token": "<redacted>"}`,
    ]),
  ];
  for (const [text, want] of cases) assertEquals(redact(text, [], false), want);
});

Deno.test("F11: overlapping places of one value are removed as one stretch", () => {
  assertEquals(redact("aaaaaaa", ["aaaaaa"], false), "<redacted>");
});

Deno.test("F14: each pattern's bound is exact, with the long-run rule off", () => {
  const r = (t: string) => redact(t, [], false);
  const a = (k: number) => "a".repeat(k);
  // Email: at most 64 before the @; a longer local part keeps its head.
  assertEquals(r(`x ${a(64)}@example.com y`), "x <redacted> y");
  assertEquals(r(`x ${a(65)}@example.com y`), "x a<redacted> y");
  // Email: at most 255 before the last dot after the @.
  assertEquals(r(`x u@${"b".repeat(255)}.com y`), "x <redacted> y");
  const far = `x u@${"b".repeat(256)}.com y`;
  assertEquals(r(far), far);
  // JWT: eyJ and at most 1024 more before the first dot.
  assertEquals(r(`x eyJ${a(1024)}.bbbbb.ccccc y`), "x <redacted> y");
  const jwt = `x eyJ${a(1025)}.bbbbb.ccccc y`;
  assertEquals(r(jwt), jwt);
  // Named value: spaces are read as 64 on each side of an optional quote
  // before the separator (128 with no quote), and 64 after it.
  for (const k of [64, 65]) {
    const sp = " ".repeat(k);
    const after = `token=${sp}hunter2Zq`;
    assertEquals(r(after), k === 64 ? `token=${sp}<redacted>` : after);
    const before = `token${sp}": "hunter2Zq"`;
    assertEquals(r(before), k === 64 ? `token${sp}": "<redacted>"` : before);
  }
});
