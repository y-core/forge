import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";

import type { SecretDefinitions } from "../../../config/types";
import { v } from "../../../validation/validation";
import { localSecretPaths, readGenerated, readProvided, rotateGeneratedSlot, syncGenerated, writeGenerated, writeProvided } from "./local";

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
  const malformed: { name: string; content: string }[] = [
    { name: "text that is not JSON", content: `APP_KEY_A=${STALE}\n` },
    { name: "a JSON array", content: JSON.stringify([STALE]) },
    { name: "JSON null", content: "null" },
    { name: "an object holding a value that is not a string", content: JSON.stringify({ APP_KEY_A: 7, APP_KEY_B: STALE }) },
  ];

  for (const { name, content } of malformed) {
    it(`rewrites ${name} with both slots, rather than refusing`, () => {
      const { config: appConfig, generated } = freshApp();
      plant(generated, content);
      const synced = syncGenerated(appConfig, DEFINITIONS);
      if (!synced.ok) throw new Error("expected a malformed generated.json to be rewritten");
      expect([synced.data.generated, JSON.parse(readFileSync(generated, "utf-8")), modeOf(generated)]).toEqual([
        ["APP_KEY_A", "APP_KEY_B"],
        synced.data.values,
        0o600,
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
