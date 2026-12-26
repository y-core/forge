import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { derivePkceChallenge, verifyPkceProof } from "../auth/clients/pkce";
import { hashClientSecret, verifyClientSecret } from "../auth/clients/secret";
import { AuthStoreError } from "../auth/errors";
import { createAuthClientStore } from "../auth/issuer/stores/clients";
import { createAuthClientEventStore } from "../auth/issuer/stores/events";
import type { AuthClientAccess } from "../auth/issuer/types";
import { ok } from "../result/result";
import { createD1Client } from "../storage/db/client";
import { generateUuidv7 } from "../storage/db/uuid";
import { createPkcePair, registerTestAuthClient } from "./auth-client";
import { nullLogger } from "./context";
import { openBunD1 } from "./d1/bun";
import type { TestD1 } from "./d1/bun";

const SUPPLIED_SECRET = "Ym9va3MtZml4dHVyZS1jbGllbnQtc2VjcmV0LTMyYnk";

let sqlite: TestD1;
let root: string;
let slugs = 0;

function inputFor(slug: string) {
  return {
    slug,
    name: `App ${slug}`,
    redirectUris: [`https://${slug}.example.test/auth/callback`],
    postLogoutUris: [`https://${slug}.example.test/`],
    access: { policy: "invite" as const },
  };
}

function freshSlug(): string {
  slugs += 1;
  return `app-${slugs}`;
}

async function countClients(): Promise<number> {
  const listed = await store().list({ limit: 200 });
  return listed.ok ? listed.data.length : -1;
}

async function refusalOf(input: Parameters<typeof registerTestAuthClient>[1]): Promise<[string, number]> {
  const before = await countClients();
  const refusal = await registerTestAuthClient(sqlite.binding, input).catch((error: unknown) => error);
  return [refusal instanceof Error ? refusal.message : String(refusal), (await countClients()) - before];
}

function store() {
  return createAuthClientStore(createD1Client(sqlite.binding, { logger: nullLogger }));
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "forge-testing-auth-client-"));
  mkdirSync(join(root, "migrations"));
  writeFileSync(join(root, "migrations", "0001_auth.sql"), readFileSync(new URL("../auth/schema.sql", import.meta.url)));
  writeFileSync(join(root, "migrations", "0002_auth_issuer.sql"), readFileSync(new URL("../auth/issuer/schema.sql", import.meta.url)));
  sqlite = await openBunD1({ root, migrations: "migrations" });
});

afterAll(async () => {
  await sqlite.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe("registerTestAuthClient", () => {
  it("registers the client with a generated secret, holding its hash as the current one", async () => {
    const slug = freshSlug();
    const input = inputFor(slug);
    const created = await registerTestAuthClient(sqlite.binding, input);
    const found = await store().findBySlug(slug);
    const row = found.ok ? found.data : null;
    expect({
      id: created.id,
      secretLength: created.secret.length,
      secretHash: row?.secretHash,
      previousSecretHash: row?.previousSecretHash,
      registered: { name: row?.name, redirectUris: row?.redirectUris, postLogoutUris: row?.postLogoutUris, access: row?.access },
      verified: row === null ? null : await verifyClientSecret(created.secret, row),
    }).toStrictEqual({
      id: row?.id,
      secretLength: 43,
      secretHash: await hashClientSecret(created.secret),
      previousSecretHash: null,
      registered: { name: input.name, redirectUris: input.redirectUris, postLogoutUris: input.postLogoutUris, access: input.access },
      verified: ok("current"),
    });
  });

  it("hashes the secret it is given and answers that secret", async () => {
    const slug = freshSlug();
    const created = await registerTestAuthClient(sqlite.binding, { ...inputFor(slug), secret: SUPPLIED_SECRET });
    const found = await store().findBySlug(slug);
    expect([created.secret, found.ok ? found.data?.secretHash : null]).toEqual([SUPPLIED_SECRET, await hashClientSecret(SUPPLIED_SECRET)]);
  });

  it("registers under the id it is given", async () => {
    const id = generateUuidv7();
    expect((await registerTestAuthClient(sqlite.binding, { ...inputFor(freshSlug()), id })).id).toBe(id);
  });

  it("records one client-created event stamped by no administrator", async () => {
    const { id } = await registerTestAuthClient(sqlite.binding, inputFor(freshSlug()));
    const events = await createAuthClientEventStore(createD1Client(sqlite.binding, { logger: nullLogger })).listByClient(id);
    const held = events.ok ? events.data : [];
    expect(held.map((event) => [event.action, event.adminId, event.userId])).toEqual([["client-created", null, null]]);
  });

  it("throws the store's conflict for a slug already held, keeping the first registration", async () => {
    const slug = freshSlug();
    await registerTestAuthClient(sqlite.binding, inputFor(slug));
    const refusal = await registerTestAuthClient(sqlite.binding, inputFor(slug)).catch((error: unknown) => error);
    const listed = await store().list({ limit: 200 });
    expect([
      refusal instanceof AuthStoreError ? refusal.code : refusal,
      (listed.ok ? listed.data : []).filter((row) => row.slug === slug).length,
    ]).toEqual(["conflict", 1]);
  });

  it("refuses a secret that is not the unpadded base64url of 32 bytes, writing no row", async () => {
    expect(await refusalOf({ ...inputFor(freshSlug()), secret: `${SUPPLIED_SECRET}=` })).toEqual([
      "registerTestAuthClient: secret is not the unpadded base64url of 32 bytes",
      0,
    ]);
  });

  it("refuses a redirect URI that is not https, writing no row", async () => {
    const uri = "http://app.example.test/auth/callback";
    expect(await refusalOf({ ...inputFor(freshSlug()), redirectUris: [uri] })).toEqual([
      `registerTestAuthClient: redirectUris URI ${uri} is not https`,
      0,
    ]);
  });

  it("names the host as a possible cause when it refuses a redirect URI for its host, writing no row", async () => {
    const uri = "https://a;b.example/cb";
    expect(await refusalOf({ ...inputFor(freshSlug()), redirectUris: [uri] })).toEqual([
      `registerTestAuthClient: redirectUris URI ${uri} is not written as https://host/path with no fragment, userinfo, space or backslash, or its host holds a character such as * or ;`,
      0,
    ]);
  });

  it("refuses a slug that is not a client slug, writing no row", async () => {
    expect(await refusalOf(inputFor("Bad_Slug"))).toEqual([
      'registerTestAuthClient: slug "Bad_Slug" is not a client slug: lowercase letters, digits and inner hyphens, at most 64 characters',
      0,
    ]);
  });

  it("refuses an id that is not a UUID, writing no row", async () => {
    expect(await refusalOf({ ...inputFor(freshSlug()), id: "client-1" })).toEqual(['registerTestAuthClient: id "client-1" is not a UUID', 0]);
  });

  it("refuses an access policy that is neither open nor invite, writing no row", async () => {
    const access = { policy: "public" } as unknown as AuthClientAccess;
    expect(await refusalOf({ ...inputFor(freshSlug()), access })).toEqual([
      'registerTestAuthClient: access.policy "public" is neither open nor invite',
      0,
    ]);
  });

  it("refuses an open policy whose default role is not a role, writing no row", async () => {
    expect(await refusalOf({ ...inputFor(freshSlug()), access: { policy: "open", defaultRole: "Editor" } })).toEqual([
      'registerTestAuthClient: access.defaultRole "Editor" is not a role: 1 to 32 lowercase letters, digits, dashes and underscores, starting with a letter',
      0,
    ]);
  });
});

describe("registerTestAuthClient — the roles a client lists", () => {
  it("registers the roles it is given", async () => {
    const { id } = await registerTestAuthClient(sqlite.binding, { ...inputFor(freshSlug()), roles: ["admin", "member"] });
    expect(await sqlite.rows(`SELECT roles FROM auth_clients WHERE hex(id) = '${id.replaceAll("-", "").toUpperCase()}'`)).toEqual([
      { roles: '["admin","member"]' },
    ]);
  });

  const TOO_MANY = Array.from({ length: 21 }, (_, index) => `role-${index}`);

  it.each([
    ["too many roles", { roles: TOO_MANY }, "roles names 21 roles; name at most 20"],
    [
      "a malformed role",
      { roles: ["Admin"] },
      'roles names "Admin", which is not a role: 1 to 32 lowercase letters, digits, dashes and underscores, starting with a letter',
    ],
    ["a role named twice", { roles: ["admin", "admin"] }, 'roles names "admin" twice'],
    [
      "a default role the list leaves out",
      { roles: ["admin"], access: { policy: "open", defaultRole: "member" } as const },
      'access.defaultRole "member" is not one of roles',
    ],
  ])("refuses %s, writing no row", async (_name, change, message) => {
    expect(await refusalOf({ ...inputFor(freshSlug()), ...change })).toEqual([`registerTestAuthClient: ${message}`, 0]);
  });
});

describe("createPkcePair", () => {
  it("answers a verifier and the S256 challenge derivePkceChallenge derives from it, which verifyPkceProof accepts", async () => {
    const { verifier, challenge } = await createPkcePair();
    expect([verifier.length, challenge, await verifyPkceProof({ method: "S256", verifier, challenge })]).toEqual([
      43,
      await derivePkceChallenge(verifier),
      ok(),
    ]);
  });

  it("draws a fresh verifier on each call", async () => {
    const [first, second] = await Promise.all([createPkcePair(), createPkcePair()]);
    expect(first.verifier).not.toBe(second.verifier);
  });
});
