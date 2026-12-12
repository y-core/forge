// Provisions an empty central-fixture auth host only through `forge auth`, then signs the provisioned account in to the notes app by
// a TOTP step-up, so the rows the verbs write are proven to be the rows the auth host's own sign-in reads.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { expect, test } from "@playwright/test";

import { CSRF_FIELD_DEFAULT, TURNSTILE_FIELD_DEFAULT } from "../../src/form/constants";
import type { D1Database } from "../../src/storage/db/types";
import { applyTestMigrations } from "../../src/testing/d1/migrations";
import { serveWorker } from "../../src/testing/harness";
import type { ServedWorker } from "../../src/testing/harness";
import { deriveTotpCodes } from "../../src/testing/totp";
import { createAuthCommands } from "../../src/tooling/auth/commands";
import { execute } from "../../src/tooling/cli/execute";
import type { BackupDatabase } from "../../src/tooling/db/backup/types";
import { bufferedIO, createFakeDbIo } from "../../src/tooling/db/db.fixture";
import type { FakeDbIo } from "../../src/tooling/db/db.fixture";
import { fixtures as notesSecrets } from "../fixtures/auth-central/app/secrets.fixtures";
import type { IssuerEnv } from "../fixtures/auth-central/issuer/app";
import { secrets } from "../fixtures/auth-central/issuer/secrets";
import { fixtures as issuerFixtures } from "../fixtures/auth-central/issuer/secrets.fixtures";
import { TURNSTILE_STAND_IN_PREFIX } from "../fixtures/turnstile-stand-in";
import { fleetBrowser, issuerSessionCookie } from "./auth-central.fixture";

const fixture = new URL("../fixtures/auth-central/", import.meta.url);
const ISSUER = "https://auth.devbox.test:8443";
const NOTES = "https://notes.devbox.test:8443";
const WORKER = { issuer: "auth-central-issuer", notes: "auth-central-notes" } as const;
const HOSTS = { [new URL(ISSUER).host]: WORKER.issuer, [new URL(NOTES).host]: WORKER.notes };
const NOTES_ID = "0190a5c2-7b1e-7c3d-8e4f-5a6b7c8d9e01";
const EMAIL = "ada@example.test";
const TOTP_BASE32 = "JBSWY3DPEHPK3PXP";

let fleet: ServedWorker;
let issuerEnv: IssuerEnv;
let hostRoot: string;

test.describe.configure({ mode: "serial", timeout: 180_000 });

function schema(path: string): { name: string; sql: string } {
  const url = new URL(path, fixture);
  return { name: url.pathname, sql: readFileSync(url, "utf-8") };
}

function provisioningRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-auth-provision-"));
  const config = readFileSync(new URL("issuer/wrangler.jsonc", fixture), "utf-8");
  // `forge db` refuses a D1 entry without forge's `migrations_dir`, which the served fixture does not need; `env.test` repeats the entry.
  const migrated = config.replaceAll(
    '"database_id": "auth-central-issuer-local"',
    '"database_id": "auth-central-issuer-local", "migrations_dir": "config/db/migrations"',
  );
  if (migrated === config) throw new Error("provisioningRoot: the issuer's config no longer names its D1 as auth-central-issuer-local");
  writeFileSync(join(root, "wrangler.jsonc"), migrated);
  mkdirSync(join(root, "config"));
  // Under Playwright the verbs import a declaration through `require`, which reaches no forge module, so the copies are CommonJS,
  // written from the fixture's own modules as `exports.<name>`, the form an ES import of CommonJS detects as a named export.
  writeFileSync(join(root, "config", "secrets.ts"), `exports.secrets = ${JSON.stringify({ definitions: secrets.definitions })};\n`);
  writeFileSync(join(root, "config", "secrets.fixtures.ts"), `exports.fixtures = ${JSON.stringify(issuerFixtures)};\n`);
  return root;
}

async function forgeAuth(io: FakeDbIo, argv: readonly string[], stdin = ""): Promise<{ code: number | null; out: string[]; err: string[] }> {
  const cli = bufferedIO();
  const input = new PassThrough();
  input.end(stdin);
  try {
    await execute(createAuthCommands({ io }, { input }), [...argv, "--root", hostRoot], cli);
  } catch (thrown) {
    if ((thrown as Error).message !== "exit 1") throw thrown;
  }
  return { code: cli.code, out: [...cli.out], err: [...cli.err] };
}

function at(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

function formAt(html: string, pathname: string): { action: string; csrf: string } {
  for (const form of html.matchAll(/<form\b[^>]*\baction="([^"]*)"[^>]*>([\s\S]*?)<\/form>/g)) {
    const action = (form[1] ?? "").replaceAll("&amp;", "&");
    if (new URL(action, ISSUER).pathname !== pathname) continue;
    const csrf = new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(form[2] ?? "")?.[1];
    if (csrf === undefined) throw new Error(`formAt: the form posting to ${pathname} holds no CSRF token`);
    return { action, csrf };
  }
  throw new Error(`formAt: no form posts to ${pathname}`);
}

function textAt(html: string, ref: string): string {
  return (new RegExp(`data-ref="${ref}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? "").replaceAll("&amp;", "&").trim();
}

test.beforeAll(async () => {
  fleet = await serveWorker({
    config: new URL("issuer/wrangler.jsonc", fixture).pathname,
    secretsModule: "secrets.ts",
    with: [{ config: new URL("notes/wrangler.jsonc", fixture).pathname, secretsModule: "../app/secrets.ts" }],
  });
  const issuerDb = (await fleet.harness.getWorker<IssuerEnv>(WORKER.issuer).getEnv()).DB as D1Database;
  await applyTestMigrations(issuerDb, [schema("../../../src/auth/schema.sql"), schema("../../../src/auth/issuer/schema.sql")], "auth-central");
  const { DB } = await fleet.harness.getWorker<{ DB: D1Database }>(WORKER.notes).getEnv();
  await applyTestMigrations(DB, [schema("../../../src/auth/relying/schema.sql"), schema("app/schema.sql")], "auth-central");
  await fleet.setVars({ [WORKER.notes]: { AUTH_CLIENT_ID: NOTES_ID } });
  // A reload poisons every binding stub read before it, so the spec reads the env again, over the storage the reload kept.
  issuerEnv = await fleet.harness.getWorker<IssuerEnv>(WORKER.issuer).getEnv();
  hostRoot = provisioningRoot();
});

test.afterAll(async () => {
  await fleet?.harness.close();
  if (hostRoot !== undefined) rmSync(hostRoot, { recursive: true, force: true });
});

test("provisions a client, a TOTP account and its grant through forge auth --tests, and the account signs in to notes by a step-up", async () => {
  const io = createFakeDbIo({}, { now: new Date() });
  io.databases.set("DB", issuerEnv.DB as unknown as BackupDatabase);

  const client = await forgeAuth(
    io,
    [
      "client",
      "add",
      "notes",
      "--tests",
      "--id",
      NOTES_ID,
      "--name",
      "Notes",
      "--redirect-uri",
      `${NOTES}/auth/callback`,
      "--post-logout-uri",
      `${NOTES}/`,
    ],
    notesSecrets.AUTH_CLIENT_SECRET,
  );
  const user = await forgeAuth(io, ["user", "add", EMAIL, "--tests", "--totp", "--secrets", "config/secrets.ts", "--json"], `${TOTP_BASE32}\n`);
  const added = (JSON.parse(user.out[0] ?? "{}") as { added?: { id?: string } }).added ?? {};
  const userId = added.id ?? "";
  const grant = await forgeAuth(io, ["client", "grant", "notes", EMAIL, "--role", "member", "--tests"]);

  expect([client.code, client.err, client.out.join("\n").split("\n")[0]]).toEqual([null, [], "added notes on auth-central-issuer (tests)"]);
  expect([user.code, user.err, JSON.parse(user.out[0] ?? "{}")]).toEqual([
    null,
    [],
    { target: "local", database: "auth-central-issuer", added: { id: userId, email: EMAIL, admin: false, totp: true } },
  ]);
  expect([grant.code, grant.err, grant.out]).toEqual([null, [], [`granted ${EMAIL} the role member on notes on auth-central-issuer (tests)`]]);
  expect(
    [...client.out, ...client.err, ...user.out, ...user.err, ...io.logs].some(
      (line) => line.includes(notesSecrets.AUTH_CLIENT_SECRET) || line.includes(TOTP_BASE32),
    ),
  ).toBe(false);

  const browser = fleetBrowser(fleet.harness, HOSTS);
  const [name, value] = (await issuerSessionCookie(issuerEnv, ISSUER, userId)).split("=") as [string, string];
  browser.jar(new URL(ISSUER).host).set(name, value);

  const started = await browser.follow(`${NOTES}/notes`);
  const authorize = new URL(started.visited[2] ?? "");
  const authorizePath = `${authorize.pathname}${authorize.search}`;
  const stepUp = new URL(started.visited.at(-1) ?? "");
  expect([started.visited.map(at), authorize.searchParams.get("client_id"), stepUp.searchParams.get("next"), started.res.status]).toEqual([
    [`${NOTES}/notes`, `${NOTES}/auth/signin`, `${ISSUER}/authorize`, `${ISSUER}/auth/verify`],
    NOTES_ID,
    authorizePath,
    200,
  ]);

  const verify = formAt(await started.res.text(), "/auth/verify");
  const verified = await browser.post(new URL(verify.action, ISSUER).href, {
    code: (await deriveTotpCodes(`otpauth://totp/forge:${EMAIL}?secret=${TOTP_BASE32}`, Date.now())).current,
    [TURNSTILE_FIELD_DEFAULT]: `${TURNSTILE_STAND_IN_PREFIX}auth-verify@auth.devbox.test`,
    [CSRF_FIELD_DEFAULT]: verify.csrf,
  });
  const toCodes = new URL(verified.headers.get("location") ?? "", ISSUER);
  expect([verified.status, toCodes.pathname, toCodes.searchParams.get("next")]).toEqual([303, "/account/recovery-codes", authorizePath]);

  const generate = formAt(await (await browser.send(toCodes.href)).text(), "/account/recovery-codes");
  const generated = await browser.post(new URL(generate.action, ISSUER).href, { [CSRF_FIELD_DEFAULT]: generate.csrf });
  const codesPage = await generated.text();
  const [code = ""] = textAt(codesPage, "recovery-codes")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const confirm = formAt(codesPage, "/account/recovery-codes/confirm");
  const confirmed = await browser.post(new URL(confirm.action, ISSUER).href, { code, [CSRF_FIELD_DEFAULT]: confirm.csrf });
  await confirmed.body?.cancel();
  expect([generated.status, confirmed.status, confirmed.headers.get("location")]).toEqual([200, 303, authorizePath]);

  const back = await browser.follow(new URL(authorizePath, ISSUER).href);
  expect(back.visited.map(at)).toEqual([`${ISSUER}/authorize`, `${NOTES}/auth/callback`, `${NOTES}/notes`]);
  expect([back.res.status, await back.res.json()]).toEqual([200, { userId, role: "member" }]);
});
