import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";

import type { SecretDefinitions } from "../../../config/types";
import { v } from "../../../validation/validation";
import { CliError } from "../../cli/errors";
import { gitWorkTree } from "../../cli/worktree.fixture";
import {
  adoptGeneratedSlot,
  guardedSecretPaths,
  localFolder,
  localSecretPaths,
  localSecretsExposure,
  readDeclaredProvided,
  readGenerated,
  readProvided,
  rotateGeneratedSlot,
  syncGenerated,
  writeGenerated,
  writeProvided,
} from "./local";

const DEFINITIONS: SecretDefinitions = { APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] } };

const dir = mkdtempSync(join(tmpdir(), "forge-local-secrets-"));
const config = join(dir, "wrangler.jsonc");
writeFileSync(config, "{}\n", "utf-8");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("syncGenerated", () => {
  it("generates both slots of a root into an owner-only generated.json beside the config", () => {
    const synced = syncGenerated(config, DEFINITIONS);
    const { dir: secrets, generated } = localSecretPaths(config);
    expect([synced.ok && synced.data.generated, statSync(secrets).mode & 0o777, statSync(generated).mode & 0o777]).toEqual([
      ["APP_KEY_A", "APP_KEY_B"],
      0o700,
      0o600,
    ]);
  });
});

const KEY_A = "0123456789abcdef".repeat(4);
const KEY_B = "fedcba9876543210".repeat(4);
const KEY_C = "a1b2c3d4e5f60718".repeat(4);
const STALE = "5a5a5a5a0f0f0f0f".repeat(4);
const TURNSTILE = "turnstile-dev-value-q7";
const ACCOUNT = "4242";
const VALUES = [KEY_A, KEY_B, KEY_C, STALE, TURNSTILE, ACCOUNT];

const ROOTS_AND_PROVIDED: SecretDefinitions = {
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: { kind: "provided", source: "the Turnstile widget's settings page", schema: v.pipe(v.string(), v.minLength(1)) },
  ACCOUNT_ID: { kind: "provided", source: "the provider's account page", schema: v.pipe(v.string(), v.regex(/^\d+$/)) },
};

const apps: string[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) {
    if (existsSync(app)) chmodSync(app, 0o700);
    rmSync(app, { recursive: true, force: true });
  }
});

/** A fresh app directory holding only a wrangler config, so each case starts with no `.forge/secrets`. */
function freshApp(): { app: string; config: string; secrets: string; generated: string; provided: string } {
  const app = mkdtempSync(join(tmpdir(), "forge-local-secrets-app-"));
  apps.push(app);
  const appConfig = join(app, "wrangler.jsonc");
  writeFileSync(appConfig, "{}\n", "utf-8");
  const secrets = join(app, ".forge", "secrets");
  return { app, config: appConfig, secrets, generated: join(secrets, "generated.json"), provided: join(secrets, "provided.json") };
}

function plant(path: string, content: string, mode = 0o600): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { encoding: "utf-8", mode });
  chmodSync(path, mode);
}

const modeOf = (path: string): number => statSync(path).mode & 0o777;
const leaked = (printed: string): string[] => VALUES.filter((value) => printed.includes(value));

describe("localSecretPaths", () => {
  it("puts the folder and both files in `.forge/secrets` beside the wrangler config", () => {
    const { app, config: appConfig } = freshApp();
    expect(localSecretPaths(appConfig)).toEqual({
      dir: join(app, ".forge/secrets"),
      generated: join(app, ".forge/secrets/generated.json"),
      provided: join(app, ".forge/secrets/provided.json"),
    });
  });

  it("resolves a relative config path against the working directory, to the same absolute paths", () => {
    const { app, config: appConfig } = freshApp();
    expect(localSecretPaths(relative(process.cwd(), appConfig))).toEqual(localSecretPaths(appConfig));
    expect(localSecretPaths(relative(process.cwd(), appConfig)).dir).toBe(join(app, ".forge/secrets"));
  });

  it("ignores every environment variable that could plausibly relocate them, and writes nowhere else", () => {
    const { app, config: appConfig } = freshApp();
    const decoy = mkdtempSync(join(tmpdir(), "forge-local-secrets-decoy-"));
    apps.push(decoy);
    const names = [
      "FORGE_SECRETS",
      "FORGE_SECRETS_DIR",
      "FORGE_SECRETS_PATH",
      "FORGE_DIR",
      "FORGE_HOME",
      "FORGE_LOCAL_SECRETS",
      "HOME",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_STATE_HOME",
      "PWD",
      "INIT_CWD",
    ];
    const saved = new Map(names.map((name) => [name, process.env[name]]));
    try {
      for (const name of names) process.env[name] = decoy;
      const paths = localSecretPaths(appConfig);
      const synced = syncGenerated(appConfig, DEFINITIONS);
      expect([paths.generated, synced.ok, existsSync(join(app, ".forge/secrets/generated.json")), readdirSync(decoy)]).toEqual([
        join(app, ".forge/secrets/generated.json"),
        true,
        true,
        [],
      ]);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe("syncGenerated — first and later runs", () => {
  it("writes both slots on the first run as distinct 64-hex keys, the file holding exactly what it returns", () => {
    const { config: appConfig, generated } = freshApp();
    const synced = syncGenerated(appConfig, DEFINITIONS);
    if (!synced.ok) throw new Error("expected the first run to generate");
    const { APP_KEY_A: a = "", APP_KEY_B: b = "" } = synced.data.values;
    expect([
      synced.data.generated,
      synced.data.pruned,
      Object.keys(synced.data.values),
      /^[0-9a-f]{64}$/.test(a) && /^[0-9a-f]{64}$/.test(b),
      a === b,
      JSON.parse(readFileSync(generated, "utf-8")),
    ]).toEqual([["APP_KEY_A", "APP_KEY_B"], [], ["APP_KEY_A", "APP_KEY_B"], true, false, synced.data.values]);
  });

  it("keeps both slots on a second run, generating and pruning nothing and leaving the file unwritten", () => {
    const { config: appConfig, generated } = freshApp();
    const first = syncGenerated(appConfig, DEFINITIONS);
    utimesSync(generated, 1_000, 1_000);
    const second = syncGenerated(appConfig, DEFINITIONS);
    expect([second.ok && second.data, statSync(generated).mtimeMs]).toEqual([
      { values: first.ok ? first.data.values : {}, generated: [], pruned: [] },
      1_000_000,
    ]);
  });

  it("generates only the slot a new root adds, keeping the root already there", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }));
    const definitions: SecretDefinitions = { ...DEFINITIONS, AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "at-rest" }] } };
    const synced = syncGenerated(appConfig, definitions);
    expect([synced.ok && synced.data.generated, synced.ok && [synced.data.values.APP_KEY_A, synced.data.values.APP_KEY_B]]).toEqual([
      ["AUTH_KEY_A", "AUTH_KEY_B"],
      [KEY_A, KEY_B],
    ]);
  });

  const replaced: { name: string; stored: Record<string, string>; expected: string[] }[] = [
    { name: "a slot that is no hex key", stored: { APP_KEY_A: "not-a-key", APP_KEY_B: KEY_B }, expected: ["APP_KEY_A"] },
    { name: "a slot shorter than 64 hex characters", stored: { APP_KEY_A: KEY_A, APP_KEY_B: "abcd" }, expected: ["APP_KEY_B"] },
    { name: "an empty slot", stored: { APP_KEY_A: "", APP_KEY_B: KEY_B }, expected: ["APP_KEY_A"] },
    { name: "a B slot equal to A", stored: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_A }, expected: ["APP_KEY_B"] },
    { name: "a B slot equal to A but for case", stored: { APP_KEY_A: KEY_C, APP_KEY_B: KEY_C.toUpperCase() }, expected: ["APP_KEY_B"] },
  ];

  for (const { name, stored, expected } of replaced) {
    it(`replaces ${name}, keeping the valid sibling`, () => {
      const { config: appConfig, generated } = freshApp();
      plant(generated, JSON.stringify(stored));
      const synced = syncGenerated(appConfig, DEFINITIONS);
      if (!synced.ok) throw new Error("expected the slot to be replaced");
      const kept = Object.keys(stored).filter((slot) => !expected.includes(slot));
      expect([
        synced.data.generated,
        kept.map((slot) => synced.data.values[slot] === stored[slot]),
        expected.map((slot) => /^[0-9a-f]{64}$/.test(synced.data.values[slot] ?? "")),
        JSON.parse(readFileSync(generated, "utf-8")),
      ]).toEqual([expected, kept.map(() => true), expected.map(() => true), synced.data.values]);
    });
  }
});

describe("syncGenerated — an undeclared key", () => {
  it("prunes a key no root declares, returning its name and dropping its value from the file", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, OLD_KEY_A: STALE }));
    const synced = syncGenerated(appConfig, DEFINITIONS);
    const file = readFileSync(generated, "utf-8");
    expect([synced.ok && synced.data.pruned, synced.ok && synced.data.generated, JSON.parse(file), file.includes(STALE)]).toEqual([
      ["OLD_KEY_A"],
      [],
      { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B },
      false,
    ]);
  });

  it("returns no pruned value: the result holds the pruned key's name and never its value", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, OLD_KEY_A: STALE }));
    expect(JSON.stringify(syncGenerated(appConfig, DEFINITIONS)).includes(STALE)).toBe(false);
  });

  it("prunes a provided secret's name too, since only key roots belong in generated.json", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B, TURNSTILE_SECRET_KEY: TURNSTILE }));
    const synced = syncGenerated(appConfig, ROOTS_AND_PROVIDED);
    expect([synced.ok && synced.data.pruned, JSON.parse(readFileSync(generated, "utf-8"))]).toEqual([
      ["TURNSTILE_SECRET_KEY"],
      { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B },
    ]);
  });
});

describe("syncGenerated — a malformed generated.json", () => {
  const malformed: { name: string; content: string; key: string | null }[] = [
    { name: "text that is not JSON", content: `APP_KEY_A=${STALE}\n`, key: null },
    { name: "a JSON array", content: JSON.stringify([STALE]), key: null },
    { name: "JSON null", content: "null", key: null },
    { name: "an object holding a value that is not a string", content: JSON.stringify({ APP_KEY_A: 7, APP_KEY_B: STALE }), key: "APP_KEY_A" },
  ];

  for (const { name, content, key } of malformed) {
    it(`refuses ${name} as malformed, leaving the file byte-identical and its folder holding nothing else`, () => {
      const { config: appConfig, secrets, generated } = freshApp();
      plant(generated, content);
      const before = readFileSync(generated);
      const synced = syncGenerated(appConfig, DEFINITIONS);
      expect([synced, readFileSync(generated).equals(before), readdirSync(secrets)]).toEqual([
        { ok: false, error: [{ kind: "malformed", path: generated, key }] },
        true,
        ["generated.json"],
      ]);
    });
  }
});

describe("readGenerated", () => {
  it("reads nothing as an empty object when generated.json is absent", () => {
    expect(readGenerated(freshApp().config)).toEqual({ ok: true, data: {} });
  });

  it("reads the stored slots", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }));
    expect(readGenerated(appConfig)).toEqual({ ok: true, data: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B } });
  });

  const malformed: { name: string; content: string; key: string | null }[] = [
    { name: "text that is not JSON", content: `{"APP_KEY_A": "${STALE}"`, key: null },
    { name: "a JSON array", content: JSON.stringify([STALE]), key: null },
    { name: "a value that is not a string", content: JSON.stringify({ APP_KEY_A: 7, APP_KEY_B: STALE }), key: "APP_KEY_A" },
  ];

  for (const { name, content, key } of malformed) {
    it(`refuses ${name} as malformed, naming ${key ?? "no key"} and quoting none of the file`, () => {
      const { config: appConfig, generated } = freshApp();
      plant(generated, content);
      const result = readGenerated(appConfig);
      expect([result, leaked(JSON.stringify(result))]).toEqual([{ ok: false, error: [{ kind: "malformed", path: generated, key }] }, []]);
    });
  }
});

describe("writeGenerated", () => {
  it("creates the folder 0700 and the file 0600, holding the values as JSON", () => {
    const { config: appConfig, secrets, generated } = freshApp();
    writeGenerated(appConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    expect([modeOf(secrets), modeOf(generated), JSON.parse(readFileSync(generated, "utf-8"))]).toEqual([
      0o700,
      0o600,
      { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B },
    ]);
  });

  it("leaves nothing but the file in the folder: no temp file survives the write", () => {
    const { config: appConfig, secrets } = freshApp();
    writeGenerated(appConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    writeGenerated(appConfig, { APP_KEY_A: KEY_C, APP_KEY_B: KEY_B });
    expect(readdirSync(secrets)).toEqual(["generated.json"]);
  });

  it("replaces the file by rename, so a link to the old file keeps the old values whole", () => {
    const { config: appConfig, secrets, generated } = freshApp();
    writeGenerated(appConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    const before = join(secrets, "before.json");
    execFileSync("ln", [generated, before]);
    writeGenerated(appConfig, { APP_KEY_A: KEY_C, APP_KEY_B: KEY_B });
    expect([JSON.parse(readFileSync(before, "utf-8")), JSON.parse(readFileSync(generated, "utf-8"))]).toEqual([
      { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B },
      { APP_KEY_A: KEY_C, APP_KEY_B: KEY_B },
    ]);
  });

  it("writes a fresh owner-only temp file even where a group-readable one was left behind, and removes it", () => {
    const { config: appConfig, secrets, generated } = freshApp();
    const temp = join(secrets, `.generated.json.forge-${process.pid}.tmp`);
    plant(temp, "left over", 0o644);
    writeGenerated(appConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    expect([readdirSync(secrets), modeOf(generated)]).toEqual([["generated.json"], 0o600]);
  });

  /** The pid of a shell that printed it and exited, so no process holds it. */
  const exitedPid = (): number => Number(String(execFileSync("sh", ["-c", "echo $$"])).trim());

  it("sweeps a temp file a crashed write to the same file left, once its process is gone", () => {
    const { config: appConfig, secrets, generated } = freshApp();
    const gone = exitedPid();
    plant(join(secrets, `.generated.json.forge-${gone}.tmp`), "left by a crashed write");
    writeGenerated(appConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    expect([readdirSync(secrets), JSON.parse(readFileSync(generated, "utf-8"))]).toEqual([
      ["generated.json"],
      { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B },
    ]);
  });

  it("keeps a temp file whose process is still running, another file's temp file, and a name that is no forge temp file", () => {
    const { config: appConfig, secrets } = freshApp();
    const gone = exitedPid();
    const running = spawn("sleep", ["30"]);
    const kept = [
      `.generated.json.forge-${running.pid}.tmp`,
      `.provided.json.forge-${gone}.tmp`,
      ".generated.json.forge-notapid.tmp",
      `.generated.json.forge-${gone}.tmp.bak`,
    ];
    for (const name of kept) plant(join(secrets, name), "not this write's to sweep");
    try {
      writeGenerated(appConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    } finally {
      running.kill();
    }
    expect([typeof running.pid, readdirSync(secrets).sort()]).toEqual(["number", [...kept, "generated.json"].sort()]);
  });

  it("removes its temp file and passes the failure on when the rename cannot land", () => {
    const { config: appConfig, secrets, generated } = freshApp();
    mkdirSync(join(generated, "blocker"), { recursive: true, mode: 0o700 });
    expect(() => writeGenerated(appConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B })).toThrow();
    expect(readdirSync(secrets)).toEqual(["generated.json"]);
  });
});

describe("loose permissions — refused, never chmodded", () => {
  it("refuses a group-readable folder in syncGenerated, leaving its mode and creating no file", () => {
    const { config: appConfig, secrets, generated } = freshApp();
    mkdirSync(secrets, { recursive: true });
    chmodSync(secrets, 0o750);
    expect([syncGenerated(appConfig, DEFINITIONS), modeOf(secrets), existsSync(generated)]).toEqual([
      { ok: false, error: [{ kind: "loose-permissions", path: secrets, mode: 0o750 }] },
      0o750,
      false,
    ]);
  });

  it("refuses a world-readable generated.json in syncGenerated, leaving its mode and its values", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }), 0o644);
    const result = syncGenerated(appConfig, DEFINITIONS);
    expect([result, modeOf(generated), JSON.parse(readFileSync(generated, "utf-8")), leaked(JSON.stringify(result))]).toEqual([
      { ok: false, error: [{ kind: "loose-permissions", path: generated, mode: 0o644 }] },
      0o644,
      { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B },
      [],
    ]);
  });

  it("refuses a group-writable generated.json in readGenerated, never reading it", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }), 0o620);
    expect([readGenerated(appConfig), modeOf(generated)]).toEqual([
      { ok: false, error: [{ kind: "loose-permissions", path: generated, mode: 0o620 }] },
      0o620,
    ]);
  });

  it("refuses a group-readable provided.json in readProvided, returning no value", () => {
    const { config: appConfig, provided } = freshApp();
    plant(provided, JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE }), 0o640);
    const result = readProvided(appConfig, ROOTS_AND_PROVIDED);
    expect([result, modeOf(provided), leaked(JSON.stringify(result))]).toEqual([
      { ok: false, error: [{ kind: "loose-permissions", path: provided, mode: 0o640 }] },
      0o640,
      [],
    ]);
  });

  it("refuses to write provided.json into a world-readable folder, leaving the folder's mode and writing nothing", () => {
    const { config: appConfig, secrets, provided } = freshApp();
    mkdirSync(secrets, { recursive: true });
    chmodSync(secrets, 0o755);
    expect([writeProvided(appConfig, ROOTS_AND_PROVIDED, { TURNSTILE_SECRET_KEY: TURNSTILE }), modeOf(secrets), existsSync(provided)]).toEqual([
      { ok: false, error: [{ kind: "loose-permissions", path: secrets, mode: 0o755 }] },
      0o755,
      false,
    ]);
  });

  it("takes a folder and files that only their owner can reach", () => {
    const { config: appConfig, generated, provided } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }), 0o600);
    plant(provided, JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE }), 0o600);
    expect([readGenerated(appConfig).ok, readProvided(appConfig, ROOTS_AND_PROVIDED).ok]).toEqual([true, true]);
  });
});

describe("readProvided", () => {
  it("reads nothing as an empty object when provided.json is absent", () => {
    expect(readProvided(freshApp().config, ROOTS_AND_PROVIDED)).toEqual({ ok: true, data: {} });
  });

  it("reads each declared provided value", () => {
    const { config: appConfig, provided } = freshApp();
    plant(provided, JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE, ACCOUNT_ID: ACCOUNT }));
    expect(readProvided(appConfig, ROOTS_AND_PROVIDED)).toEqual({ ok: true, data: { TURNSTILE_SECRET_KEY: TURNSTILE, ACCOUNT_ID: ACCOUNT } });
  });

  it("reads a read-only provided.json, which dev never needs to write", () => {
    const { config: appConfig, provided } = freshApp();
    plant(provided, JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE }), 0o400);
    expect(readProvided(appConfig, ROOTS_AND_PROVIDED)).toEqual({ ok: true, data: { TURNSTILE_SECRET_KEY: TURNSTILE } });
  });

  const undeclared: { name: string; stored: Record<string, string>; keys: string[] }[] = [
    { name: "a key no declaration holds", stored: { TURNSTILE_SECRET_KEY: TURNSTILE, TURNSTYLE_KEY: STALE }, keys: ["TURNSTYLE_KEY"] },
    { name: "a root's slot, which belongs in generated.json", stored: { APP_KEY_A: KEY_A }, keys: ["APP_KEY_A"] },
    { name: "each of several undeclared keys", stored: { OLD_ONE: STALE, OLD_TWO: KEY_B }, keys: ["OLD_ONE", "OLD_TWO"] },
  ];

  for (const { name, stored, keys } of undeclared) {
    it(`refuses ${name}, naming the key and no value`, () => {
      const { config: appConfig, provided } = freshApp();
      plant(provided, JSON.stringify(stored));
      const result = readProvided(appConfig, ROOTS_AND_PROVIDED);
      expect([result, leaked(JSON.stringify(result))]).toEqual([
        { ok: false, error: keys.map((key) => ({ kind: "undeclared-provided", path: provided, key })) },
        [],
      ]);
    });
  }

  it("refuses a provided.json that is not JSON as malformed, quoting none of it", () => {
    const { config: appConfig, provided } = freshApp();
    plant(provided, `TURNSTILE_SECRET_KEY=${TURNSTILE}\n`);
    const result = readProvided(appConfig, ROOTS_AND_PROVIDED);
    expect([result, leaked(JSON.stringify(result))]).toEqual([{ ok: false, error: [{ kind: "malformed", path: provided, key: null }] }, []]);
  });

  it("refuses a provided value that is not a string as malformed, naming its key", () => {
    const { config: appConfig, provided } = freshApp();
    plant(provided, JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE, ACCOUNT_ID: 4242 }));
    expect(readProvided(appConfig, ROOTS_AND_PROVIDED)).toEqual({ ok: false, error: [{ kind: "malformed", path: provided, key: "ACCOUNT_ID" }] });
  });
});

describe("a read-only provided.json and generation together", () => {
  it("still lets generated.json be written and both slots generated", () => {
    const { config: appConfig, generated, provided } = freshApp();
    plant(provided, JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE }), 0o400);
    const synced = syncGenerated(appConfig, ROOTS_AND_PROVIDED);
    expect([synced.ok && synced.data.generated, modeOf(generated), modeOf(provided), readProvided(appConfig, ROOTS_AND_PROVIDED)]).toEqual([
      ["APP_KEY_A", "APP_KEY_B"],
      0o600,
      0o400,
      { ok: true, data: { TURNSTILE_SECRET_KEY: TURNSTILE } },
    ]);
  });
});

describe("writeProvided", () => {
  it("writes the declared values 0600 into a 0700 folder, leaving no temp file", () => {
    const { config: appConfig, secrets, provided } = freshApp();
    const written = writeProvided(appConfig, ROOTS_AND_PROVIDED, { TURNSTILE_SECRET_KEY: TURNSTILE });
    expect([written, modeOf(secrets), modeOf(provided), readdirSync(secrets), JSON.parse(readFileSync(provided, "utf-8"))]).toEqual([
      { ok: true, data: undefined },
      0o700,
      0o600,
      ["provided.json"],
      { TURNSTILE_SECRET_KEY: TURNSTILE },
    ]);
  });

  it("refuses an undeclared key, naming it and no value, and writes nothing", () => {
    const { config: appConfig, provided } = freshApp();
    const written = writeProvided(appConfig, ROOTS_AND_PROVIDED, { TURNSTILE_SECRET_KEY: TURNSTILE, STRAY_KEY: STALE });
    expect([written, leaked(JSON.stringify(written)), existsSync(provided)]).toEqual([
      { ok: false, error: [{ kind: "undeclared-provided", path: provided, key: "STRAY_KEY" }] },
      [],
      false,
    ]);
  });
});

describe("rotateGeneratedSlot", () => {
  it("replaces only the named slot with a fresh key, keeping the other and the file owner-only", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }));
    const rotated = rotateGeneratedSlot(appConfig, DEFINITIONS, "APP_KEY_B");
    if (!rotated.ok) throw new Error("expected the rotation to write");
    const fresh = rotated.data.values.APP_KEY_B ?? "";
    expect([
      rotated.data.generated,
      rotated.data.values.APP_KEY_A,
      /^[0-9a-f]{64}$/.test(fresh),
      fresh === KEY_B,
      JSON.parse(readFileSync(generated, "utf-8")),
      modeOf(generated),
    ]).toEqual([["APP_KEY_B"], KEY_A, true, false, rotated.data.values, 0o600]);
  });

  it("settles a missing file first, naming each slot it generated once", () => {
    const { config: appConfig } = freshApp();
    const rotated = rotateGeneratedSlot(appConfig, DEFINITIONS, "APP_KEY_A");
    expect(rotated.ok && rotated.data.generated).toEqual(["APP_KEY_A", "APP_KEY_B"]);
  });

  it("refuses a world-readable generated.json, leaving its values", () => {
    const { config: appConfig, generated } = freshApp();
    const content = JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    plant(generated, content, 0o644);
    expect([rotateGeneratedSlot(appConfig, DEFINITIONS, "APP_KEY_B"), readFileSync(generated, "utf-8")]).toEqual([
      { ok: false, error: [{ kind: "loose-permissions", path: generated, mode: 0o644 }] },
      content,
    ]);
  });
});

const IGNORED = ".forge/\n";
const UNRELATED = "node_modules/\n";

describe("localSecretsExposure", () => {
  it("answers nothing outside a git work tree", () => {
    const { config: appConfig, provided } = freshApp();
    plant(provided, "{}");
    expect(localSecretsExposure(appConfig)).toEqual([]);
  });

  it("answers nothing when `.forge/` is ignored", () => {
    const { app, config: appConfig } = freshApp();
    gitWorkTree(app, { ignore: IGNORED });
    expect(localSecretsExposure(appConfig)).toEqual([]);
  });

  it("names both value files as unignored when no rule ignores them, though neither exists yet", () => {
    const { app, config: appConfig, generated, provided } = freshApp();
    gitWorkTree(app, { ignore: UNRELATED });
    expect(localSecretsExposure(appConfig)).toEqual([
      { kind: "unignored", path: generated },
      { kind: "unignored", path: provided },
    ]);
  });

  it("names a tracked provided.json as tracked and not again as unignored", () => {
    const { app, config: appConfig, generated, provided } = freshApp();
    plant(provided, "{}");
    gitWorkTree(app, { ignore: UNRELATED, track: [".forge/secrets/provided.json"] });
    expect(localSecretsExposure(appConfig)).toEqual([
      { kind: "tracked", path: provided },
      { kind: "unignored", path: generated },
    ]);
  });

  it("names a tracked file under `.forge/` even when `.forge/` is ignored", () => {
    const { app, config: appConfig, provided } = freshApp();
    plant(provided, "{}");
    gitWorkTree(app, { ignore: IGNORED, track: [".forge/secrets/provided.json"] });
    expect(localSecretsExposure(appConfig)).toEqual([{ kind: "tracked", path: provided }]);
  });
});

describe("writing a value git could commit — refused", () => {
  it("refuses syncGenerated in a work tree that does not ignore `.forge/`, creating no folder", () => {
    const { app, config: appConfig, secrets, generated, provided } = freshApp();
    gitWorkTree(app, { ignore: UNRELATED });
    expect([syncGenerated(appConfig, DEFINITIONS), existsSync(secrets)]).toEqual([
      {
        ok: false,
        error: [
          { kind: "unignored", path: generated },
          { kind: "unignored", path: provided },
        ],
      },
      false,
    ]);
  });

  it("refuses syncGenerated while git tracks a file under `.forge/secrets`, leaving generated.json unwritten", () => {
    const { app, config: appConfig, generated, provided } = freshApp();
    plant(provided, "{}");
    gitWorkTree(app, { ignore: IGNORED, track: [".forge/secrets/provided.json"] });
    expect([syncGenerated(appConfig, DEFINITIONS), existsSync(generated)]).toEqual([
      { ok: false, error: [{ kind: "tracked", path: provided }] },
      false,
    ]);
  });

  it("generates both slots when `.forge/` is ignored", () => {
    const { app, config: appConfig } = freshApp();
    gitWorkTree(app, { ignore: IGNORED });
    const synced = syncGenerated(appConfig, DEFINITIONS);
    expect(synced.ok && synced.data.generated).toEqual(["APP_KEY_A", "APP_KEY_B"]);
  });

  it("refuses writeProvided in a work tree that does not ignore `.forge/`, naming no value and creating no folder", () => {
    const { app, config: appConfig, secrets, generated, provided } = freshApp();
    gitWorkTree(app, { ignore: UNRELATED });
    const written = writeProvided(appConfig, ROOTS_AND_PROVIDED, { TURNSTILE_SECRET_KEY: TURNSTILE });
    expect([written, leaked(JSON.stringify(written)), existsSync(secrets)]).toEqual([
      {
        ok: false,
        error: [
          { kind: "unignored", path: generated },
          { kind: "unignored", path: provided },
        ],
      },
      [],
      false,
    ]);
  });

  it("refuses writeProvided over a tracked provided.json, leaving it as it was", () => {
    const { app, config: appConfig, provided } = freshApp();
    plant(provided, "{}");
    gitWorkTree(app, { ignore: IGNORED, track: [".forge/secrets/provided.json"] });
    expect([writeProvided(appConfig, ROOTS_AND_PROVIDED, { TURNSTILE_SECRET_KEY: TURNSTILE }), readFileSync(provided, "utf-8")]).toEqual([
      { ok: false, error: [{ kind: "tracked", path: provided }] },
      "{}",
    ]);
  });

  it("writes provided.json when `.forge/` is ignored", () => {
    const { app, config: appConfig, provided } = freshApp();
    gitWorkTree(app, { ignore: IGNORED });
    expect([
      writeProvided(appConfig, ROOTS_AND_PROVIDED, { TURNSTILE_SECRET_KEY: TURNSTILE }),
      JSON.parse(readFileSync(provided, "utf-8")),
    ]).toEqual([{ ok: true, data: undefined }, { TURNSTILE_SECRET_KEY: TURNSTILE }]);
  });
});

describe("adoptGeneratedSlot", () => {
  it("writes the key into an absent slot of a fresh app, owner-only", () => {
    const { config: appConfig, secrets, generated } = freshApp();
    expect([
      adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_A),
      JSON.parse(readFileSync(generated, "utf-8")),
      modeOf(secrets),
      modeOf(generated),
    ]).toEqual([{ ok: true, data: undefined }, { APP_KEY_A: KEY_A }, 0o700, 0o600]);
  });

  it("keeps every other value in generated.json", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_B: KEY_B }));
    expect([adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_A), JSON.parse(readFileSync(generated, "utf-8"))]).toEqual([
      { ok: true, data: undefined },
      { APP_KEY_B: KEY_B, APP_KEY_A: KEY_A },
    ]);
  });

  it("fills a slot that holds an empty string, which holds no key", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, JSON.stringify({ APP_KEY_A: "" }));
    expect([adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_A), JSON.parse(readFileSync(generated, "utf-8"))]).toEqual([
      { ok: true, data: undefined },
      { APP_KEY_A: KEY_A },
    ]);
  });

  it("refuses a slot that holds a key, leaving the file byte-identical", () => {
    const { config: appConfig, generated } = freshApp();
    const content = JSON.stringify({ APP_KEY_A: KEY_C });
    plant(generated, content);
    const adopted = adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_A);
    expect([adopted, leaked(JSON.stringify(adopted)), readFileSync(generated, "utf-8")]).toEqual([
      { ok: false, error: { kind: "present", path: generated } },
      [],
      content,
    ]);
  });

  it("refuses a key equal to the sibling slot's, compared without case", () => {
    const { config: appConfig, generated } = freshApp();
    const content = JSON.stringify({ APP_KEY_B: KEY_B });
    plant(generated, content);
    expect([adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_B.toUpperCase()), readFileSync(generated, "utf-8")]).toEqual([
      { ok: false, error: { kind: "equals-sibling", sibling: "APP_KEY_B" } },
      content,
    ]);
  });

  it("refuses a group-readable generated.json, leaving its mode and values", () => {
    const { config: appConfig, generated } = freshApp();
    const content = JSON.stringify({ APP_KEY_B: KEY_B });
    plant(generated, content, 0o640);
    expect([adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_A), modeOf(generated), readFileSync(generated, "utf-8")]).toEqual([
      { ok: false, error: { kind: "problems", problems: [{ kind: "loose-permissions", path: generated, mode: 0o640 }] } },
      0o640,
      content,
    ]);
  });

  it("refuses in a work tree that does not ignore `.forge/`, creating no folder", () => {
    const { app, config: appConfig, secrets, generated, provided } = freshApp();
    gitWorkTree(app, { ignore: UNRELATED });
    expect([adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_A), existsSync(secrets)]).toEqual([
      {
        ok: false,
        error: {
          kind: "problems",
          problems: [
            { kind: "unignored", path: generated },
            { kind: "unignored", path: provided },
          ],
        },
      },
      false,
    ]);
  });

  it("refuses a malformed generated.json rather than rewriting it", () => {
    const { config: appConfig, generated } = freshApp();
    plant(generated, "not json");
    expect([adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_A), readFileSync(generated, "utf-8")]).toEqual([
      { ok: false, error: { kind: "problems", problems: [{ kind: "malformed", path: generated, key: null }] } },
      "not json",
    ]);
  });
});

const folderLink = (path: string): string =>
  `${path} is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory`;
const fileLink = (path: string): string =>
  `${path} is a symbolic link; forge keeps its local files as real files, so replace the link with the file itself`;

/** A call's `CliError` as its kind and message; whatever else it threw or returned, as itself. */
function refusal(call: () => unknown): unknown {
  try {
    return call();
  } catch (caught: unknown) {
    return caught instanceof CliError ? { kind: caught.kind, message: caught.message } : caught;
  }
}

/** Each path under `folder` with its mode, and each file's bytes, so a test can pin that a call changed nothing there. */
function contents(folder: string): [string, number, string | null][] {
  return readdirSync(folder, { recursive: true })
    .map(String)
    .sort()
    .map((path): [string, number, string | null] => {
      const full = join(folder, path);
      return [path, modeOf(full), statSync(full).isFile() ? readFileSync(full, "utf-8") : null];
    });
}

/** A fresh folder outside every app, the target a link points at. */
function elsewhereDir(): string {
  const elsewhere = mkdtempSync(join(tmpdir(), "forge-local-secrets-elsewhere-"));
  apps.push(elsewhere);
  return elsewhere;
}

describe("localFolder", () => {
  it("returns the deepest folder's absolute path for an app with no `.forge`, creating nothing", () => {
    const { app, secrets } = freshApp();
    expect([localFolder(app, [".forge", "secrets"]), existsSync(join(app, ".forge"))]).toEqual([secrets, false]);
  });

  it("returns an absolute path for a relative app directory", () => {
    const { app, secrets } = freshApp();
    expect(localFolder(relative(process.cwd(), app), [".forge", "secrets"])).toBe(secrets);
  });

  it("takes real `.forge` and `.forge/secrets` folders", () => {
    const { app, secrets } = freshApp();
    mkdirSync(secrets, { recursive: true, mode: 0o700 });
    expect(refusal(() => localFolder(app, [".forge", "secrets"]))).toBe(secrets);
  });

  it("refuses a linked `.forge`, naming it, and leaves the folder it points at as it was", () => {
    const { app } = freshApp();
    const elsewhere = elsewhereDir();
    plant(join(elsewhere, "secrets", "generated.json"), JSON.stringify({ APP_KEY_A: KEY_A }));
    const before = contents(elsewhere);
    symlinkSync(elsewhere, join(app, ".forge"));
    expect([refusal(() => localFolder(app, [".forge", "secrets"])), contents(elsewhere)]).toEqual([
      { kind: "invalid-args", message: folderLink(join(app, ".forge")) },
      before,
    ]);
  });

  it("refuses a linked `.forge/secrets` under a real `.forge`, naming the inner link", () => {
    const { app, secrets } = freshApp();
    mkdirSync(join(app, ".forge"), { mode: 0o700 });
    symlinkSync(elsewhereDir(), secrets);
    expect(refusal(() => localFolder(app, [".forge", "secrets"]))).toEqual({ kind: "invalid-args", message: folderLink(secrets) });
  });

  it("names the outermost link when `.forge` is a link to a folder whose `secrets` is a link too", () => {
    const { app } = freshApp();
    const elsewhere = elsewhereDir();
    symlinkSync(elsewhereDir(), join(elsewhere, "secrets"));
    symlinkSync(elsewhere, join(app, ".forge"));
    expect(refusal(() => localFolder(app, [".forge", "secrets"]))).toEqual({ kind: "invalid-args", message: folderLink(join(app, ".forge")) });
  });

  it("refuses a dangling `.forge` link without creating its target", () => {
    const { app } = freshApp();
    const target = join(elsewhereDir(), "never-created");
    symlinkSync(target, join(app, ".forge"));
    expect([refusal(() => localFolder(app, [".forge", "secrets"])), existsSync(target)]).toEqual([
      { kind: "invalid-args", message: folderLink(join(app, ".forge")) },
      false,
    ]);
  });

  it("walks only the folders below the app directory, so an app reached through a link is taken", () => {
    const { app } = freshApp();
    const linkedApp = join(elsewhereDir(), "linked-app");
    symlinkSync(app, linkedApp);
    expect(refusal(() => localFolder(linkedApp, [".forge"]))).toBe(join(linkedApp, ".forge"));
  });
});

describe("guardedSecretPaths", () => {
  it("answers the same paths as localSecretPaths while nothing on them is a link", () => {
    const { config: appConfig, generated, provided } = freshApp();
    plant(generated, "{}");
    plant(provided, "{}");
    expect(guardedSecretPaths(appConfig)).toEqual(localSecretPaths(appConfig));
  });

  it("names the absolute link for a relative config path", () => {
    const { app, config: appConfig } = freshApp();
    symlinkSync(elsewhereDir(), join(app, ".forge"));
    expect(refusal(() => guardedSecretPaths(relative(process.cwd(), appConfig)))).toEqual({
      kind: "invalid-args",
      message: folderLink(join(app, ".forge")),
    });
  });

  it("refuses a linked generated.json as a file, not a folder", () => {
    const { config: appConfig, generated } = freshApp();
    const target = join(elsewhereDir(), "generated.json");
    plant(target, "{}");
    mkdirSync(join(generated, ".."), { recursive: true, mode: 0o700 });
    symlinkSync(target, generated);
    expect(refusal(() => guardedSecretPaths(appConfig))).toEqual({ kind: "invalid-args", message: fileLink(generated) });
  });

  it("refuses a linked provided.json as a file, not a folder", () => {
    const { config: appConfig, provided } = freshApp();
    const target = join(elsewhereDir(), "provided.json");
    plant(target, "{}");
    mkdirSync(join(provided, ".."), { recursive: true, mode: 0o700 });
    symlinkSync(target, provided);
    expect(refusal(() => guardedSecretPaths(appConfig))).toEqual({ kind: "invalid-args", message: fileLink(provided) });
  });
});

const PLANTED_GENERATED = JSON.stringify({ APP_KEY_B: KEY_B });
const PLANTED_PROVIDED = JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE });

interface LinkLayout {
  name: string;
  /** Links one path of `app` to `target`, readying the real folders above it, and answers the link's path. */
  link: (app: string, target: string) => string;
  /** Plants the values the link exposes under `elsewhere`, and answers the path the link points at. */
  plantTarget: (elsewhere: string) => string;
  message: (link: string) => string;
}

const LAYOUTS: LinkLayout[] = [
  {
    name: "`.forge`",
    link: (app, target) => {
      symlinkSync(target, join(app, ".forge"));
      return join(app, ".forge");
    },
    plantTarget: (elsewhere) => {
      plant(join(elsewhere, "secrets", "generated.json"), PLANTED_GENERATED);
      plant(join(elsewhere, "secrets", "provided.json"), PLANTED_PROVIDED);
      return elsewhere;
    },
    message: folderLink,
  },
  {
    name: "`.forge/secrets`",
    link: (app, target) => {
      mkdirSync(join(app, ".forge"), { mode: 0o700 });
      symlinkSync(target, join(app, ".forge", "secrets"));
      return join(app, ".forge", "secrets");
    },
    plantTarget: (elsewhere) => {
      plant(join(elsewhere, "generated.json"), PLANTED_GENERATED);
      plant(join(elsewhere, "provided.json"), PLANTED_PROVIDED);
      return elsewhere;
    },
    message: folderLink,
  },
  {
    name: "generated.json",
    link: (app, target) => {
      mkdirSync(join(app, ".forge", "secrets"), { recursive: true, mode: 0o700 });
      symlinkSync(target, join(app, ".forge", "secrets", "generated.json"));
      return join(app, ".forge", "secrets", "generated.json");
    },
    plantTarget: (elsewhere) => {
      plant(join(elsewhere, "generated.json"), PLANTED_GENERATED);
      return join(elsewhere, "generated.json");
    },
    message: fileLink,
  },
  {
    name: "provided.json",
    link: (app, target) => {
      mkdirSync(join(app, ".forge", "secrets"), { recursive: true, mode: 0o700 });
      symlinkSync(target, join(app, ".forge", "secrets", "provided.json"));
      return join(app, ".forge", "secrets", "provided.json");
    },
    plantTarget: (elsewhere) => {
      plant(join(elsewhere, "provided.json"), PLANTED_PROVIDED);
      return join(elsewhere, "provided.json");
    },
    message: fileLink,
  },
];

const WRITERS: { name: string; call: (config: string) => unknown }[] = [
  { name: "writeGenerated", call: (appConfig) => writeGenerated(appConfig, { APP_KEY_A: KEY_C, APP_KEY_B: STALE }) },
  {
    name: "writeProvided",
    call: (appConfig) => writeProvided(appConfig, ROOTS_AND_PROVIDED, { TURNSTILE_SECRET_KEY: TURNSTILE, ACCOUNT_ID: ACCOUNT }),
  },
  { name: "syncGenerated", call: (appConfig) => syncGenerated(appConfig, ROOTS_AND_PROVIDED) },
  { name: "adoptGeneratedSlot", call: (appConfig) => adoptGeneratedSlot(appConfig, "APP_KEY_A", "APP_KEY_B", KEY_C) },
  { name: "rotateGeneratedSlot", call: (appConfig) => rotateGeneratedSlot(appConfig, ROOTS_AND_PROVIDED, "APP_KEY_B") },
];

const CALLS: { name: string; call: (config: string) => unknown }[] = [
  { name: "readGenerated", call: (appConfig) => readGenerated(appConfig) },
  { name: "readProvided", call: (appConfig) => readProvided(appConfig, ROOTS_AND_PROVIDED) },
  { name: "readDeclaredProvided", call: (appConfig) => readDeclaredProvided(appConfig, ROOTS_AND_PROVIDED) },
  ...WRITERS,
];

describe("a linked `.forge`, `.forge/secrets` or value file — refused, the link target untouched", () => {
  for (const layout of LAYOUTS) {
    for (const { name, call } of CALLS) {
      it(`refuses ${name} through a linked ${layout.name}, naming the link and leaving its target byte-identical`, () => {
        const { app, config: appConfig } = freshApp();
        const elsewhere = elsewhereDir();
        const link = layout.link(app, layout.plantTarget(elsewhere));
        const before = contents(elsewhere);
        const refused = refusal(() => call(appConfig));
        expect([refused, contents(elsewhere), leaked(JSON.stringify(refused))]).toEqual([
          { kind: "invalid-args", message: layout.message(link) },
          before,
          [],
        ]);
      });

      it(`refuses ${name} through a dangling ${layout.name} link without creating its target`, () => {
        const { app, config: appConfig } = freshApp();
        const target = join(elsewhereDir(), "never-created");
        const link = layout.link(app, target);
        expect([refusal(() => call(appConfig)), existsSync(target)]).toEqual([{ kind: "invalid-args", message: layout.message(link) }, false]);
      });
    }
  }

  for (const layout of LAYOUTS.slice(0, 2)) {
    for (const { name, call } of WRITERS) {
      it(`refuses ${name} through a linked ${layout.name} to an empty folder, writing nothing there`, () => {
        const { app, config: appConfig } = freshApp();
        const elsewhere = elsewhereDir();
        const link = layout.link(app, elsewhere);
        expect([refusal(() => call(appConfig)), readdirSync(elsewhere)]).toEqual([{ kind: "invalid-args", message: layout.message(link) }, []]);
      });
    }
  }

  it("round-trips generated.json through real `.forge` and `.forge/secrets` folders", () => {
    const { config: appConfig, secrets } = freshApp();
    mkdirSync(secrets, { recursive: true, mode: 0o700 });
    writeGenerated(appConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    expect(readGenerated(appConfig)).toEqual({ ok: true, data: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B } });
  });

  it("writes and reads an app reached through a linked parent, since only the folders below the app are walked", () => {
    const { app } = freshApp();
    const linkedApp = join(elsewhereDir(), "linked-app");
    symlinkSync(app, linkedApp);
    const linkedConfig = join(linkedApp, "wrangler.jsonc");
    writeGenerated(linkedConfig, { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B });
    expect([readGenerated(linkedConfig), JSON.parse(readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8"))]).toEqual([
      { ok: true, data: { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B } },
      { APP_KEY_A: KEY_A, APP_KEY_B: KEY_B },
    ]);
  });
});
