import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { openBunD1 } from "../../testing/d1/bun";
import type { TestD1 } from "../../testing/d1/bun";
import { execute } from "../cli/execute";
import type { BackupDatabase } from "../db/backup/types";
import { bufferedIO, cfEnvelope, createFakeDbIo, minimalWranglerConfig } from "../db/db.fixture";
import type { FakeDbIo } from "../db/db.fixture";
import { createAuthCommands } from "./commands";

const secretsSource = join(import.meta.dir, "../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../validation/validation.ts");
const baseSchema = join(import.meta.dir, "../../auth/schema.sql");
const issuerSchema = join(import.meta.dir, "../../auth/issuer/schema.sql");

const AUTH_DB_ID = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";

const roots: string[] = [];

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

/** Removes every root this fixture made. */
export function removeAuthRoots(): void {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}

function writeAuthHostConfig(root: string, over: Record<string, unknown> = {}): void {
  const { path, text } = minimalWranglerConfig(root, { name: "auth-forge", ...over });
  const config = JSON.parse(text) as { d1_databases: unknown[]; vars?: unknown };
  // `--tests` opens only `env.test`, so it repeats the top level's D1 and vars for a tests run to reach the same `DB` and selectors.
  const withTests = {
    ...config,
    env: {
      test: { d1_databases: config.d1_databases, ...(config.vars === undefined ? {} : { vars: config.vars }) },
      staging: { d1_databases: config.d1_databases },
    },
  };
  writeFileSync(path, `${JSON.stringify(withTests, null, 2)}\n`, "utf-8");
}

/** An auth host's root: a wrangler config binding its D1 as `DB`, at the top level, in `env.test` and in `env.staging`. */
export function authHostRoot(): string {
  const root = tempRoot("forge-auth-host-");
  writeAuthHostConfig(root);
  return root;
}

/** The hex slots `testsAuthHostRoot` commits as the `AUTH_KEY` root's fixtures. */
export const TESTS_AUTH_KEY_SLOTS = { AUTH_KEY_A: "0123456789abcdef".repeat(4), AUTH_KEY_B: "fedcba9876543210".repeat(4) } as const;

const TESTS_ROOTS = {
  auth: ['AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "at-rest" }] },'],
  none: ['APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },'],
  two: [
    'AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "at-rest" }] },',
    'SESSION_KEY: { kind: "root", domain: "auth", guards: [{ kind: "at-rest" }] },',
  ],
} as const;

/** An auth host's root whose committed fixtures hold one `auth`-domain root, `AUTH_KEY`; under `none` an `app` root only, under `two` a second `auth` root. */
export function testsAuthHostRoot(shape: "auth" | "none" | "two" = "auth"): string {
  const root = tempRoot("forge-auth-tests-host-");
  const declared = TESTS_ROOTS[shape];
  const names = declared.map((line) => line.slice(0, line.indexOf(":")));
  const vars = Object.fromEntries(names.map((name) => [`${name}_ACTIVE`, "A"]));
  writeAuthHostConfig(root, { vars });
  mkdirSync(join(root, "src", "app"), { recursive: true });
  writeFileSync(
    join(root, "src", "app", "secrets.ts"),
    `import { defineSecrets } from ${JSON.stringify(secretsSource)};\n\nexport const secrets = defineSecrets({\n  ${declared.join("\n  ")}\n});\n`,
  );
  const [slotA, slotB] = [TESTS_AUTH_KEY_SLOTS.AUTH_KEY_A, TESTS_AUTH_KEY_SLOTS.AUTH_KEY_B];
  const fixtures = Object.fromEntries(
    names.flatMap((name, index) => [
      [`${name}_A`, index === 0 ? slotA : slotB],
      [`${name}_B`, index === 0 ? slotB : slotA],
    ]),
  );
  writeFileSync(join(root, "src", "app", "secrets.fixtures.ts"), `export const fixtures = ${JSON.stringify(fixtures)};\n`);
  return root;
}

/** A relying app named `notes` whose secrets declaration holds `AUTH_CLIENT_SECRET` as a provided secret, unless `declared` is false. */
export function relyingAppRoot(declared = true): string {
  const root = tempRoot("forge-auth-app-");
  writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify({ name: "notes", compatibility_date: "2026-01-01", env: { staging: {} } }));
  mkdirSync(join(root, "src", "app"), { recursive: true });
  const secrets = declared ? `AUTH_CLIENT_SECRET: { kind: "provided", source: "forge auth client add", schema: v.string() },` : "";
  writeFileSync(
    join(root, "src", "app", "secrets.ts"),
    `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  ${secrets}
  OTHER_KEY: { kind: "provided", source: "another dashboard", schema: v.string() },
});
`,
  );
  return root;
}

/** The value the app's `.forge/secrets/provided.json` holds for `name`. */
export function localSecret(appRoot: string, name = "AUTH_CLIENT_SECRET"): string | undefined {
  const parsed = JSON.parse(readFileSync(join(appRoot, ".forge", "secrets", "provided.json"), "utf-8")) as Record<string, string>;
  return parsed[name];
}

/** An in-memory auth host database holding the base and issuer schemas. */
export async function openIssuerD1(): Promise<TestD1> {
  const root = tempRoot("forge-auth-d1-");
  mkdirSync(join(root, "migrations"));
  writeFileSync(join(root, "migrations", "0001_auth.sql"), readFileSync(baseSchema));
  writeFileSync(join(root, "migrations", "0002_auth_issuer.sql"), readFileSync(issuerSchema));
  return openBunD1({ root, migrations: "migrations" });
}

/** A fake I/O whose local `DB` is `d1`, and whose D1 REST queries and Worker secret calls are answered: queries run on `d1`, a Worker holds no secret, writes succeed. */
export function authIo(d1: TestD1, env?: Record<string, string>): FakeDbIo {
  const io = createFakeDbIo({}, env === undefined ? {} : { env });
  // The fake types its bindings by the backup verbs' narrower surface; `forge auth` reads this one as D1.
  io.databases.set("DB", d1.binding as unknown as BackupDatabase);
  io.restRules.push({
    match: (url) => new URL(url).pathname.endsWith(`/d1/database/${AUTH_DB_ID}/query`),
    reply: async (_url, init) => {
      const { batch } = JSON.parse(String(init?.body)) as { batch: { sql: string }[] };
      const answers = [];
      for (const { sql } of batch) answers.push({ results: (await d1.binding.prepare(sql).all()).results, success: true, meta: {} });
      return cfEnvelope(answers);
    },
  });
  io.restRules.push({
    match: (url, init) => (init?.method ?? "GET") === "GET" && new URL(url).pathname.endsWith("/secrets"),
    reply: () => cfEnvelope([]),
  });
  io.restRules.push({ match: (url) => new URL(url).pathname.includes("/workers/scripts/"), reply: () => cfEnvelope(null) });
  return io;
}

/** Runs `forge auth …argv` in process, with `input` piped in on stdin when given, answering the buffered streams and the exit code. */
export async function runAuth(io: FakeDbIo, argv: string[], input?: string): Promise<ReturnType<typeof bufferedIO>> {
  const cli = bufferedIO();
  const piped = new PassThrough();
  piped.end(input ?? "");
  try {
    await execute(createAuthCommands({ io }, { input: piped }), argv, cli);
  } catch (thrown) {
    if ((thrown as Error).message !== "exit 1") throw thrown;
  }
  return cli;
}

/** Everything a run printed or logged, joined. */
export function everythingPrinted(io: FakeDbIo, cli: ReturnType<typeof bufferedIO>): string {
  return [...cli.out, ...cli.err, ...io.logs].join("\n");
}

/** The client row's secret slots, as bytes. */
export async function clientSlots(
  d1: TestD1,
  slug: string,
): Promise<{ secretHash: Uint8Array; previousSecretHash: Uint8Array | null; disabledAt: number | null }> {
  const [row] = await d1.rows<{ secret_hash: number[]; previous_secret_hash: number[] | null; disabled_at: number | null }>(
    `SELECT secret_hash, previous_secret_hash, disabled_at FROM auth_clients WHERE slug = '${slug}'`,
  );
  if (row === undefined) throw new Error(`no client ${slug}`);
  return {
    secretHash: new Uint8Array(row.secret_hash),
    previousSecretHash: row.previous_secret_hash === null ? null : new Uint8Array(row.previous_secret_hash),
    disabledAt: row.disabled_at,
  };
}
