import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { createAuthIssuerClientSchema } from "../../auth/issuer/admin/schemas";
import type { AuthClient } from "../../auth/issuer/types";
import type { TestD1 } from "../../testing/d1/bun";
import { v } from "../../validation/validation";
import { CliError } from "../cli/errors";
import { resolveDbContext } from "../db/context";
import type { DbRunContext } from "../db/types";
import { authHostRoot, authIo, openIssuerD1, relyingAppRoot, removeAuthRoots } from "./auth.fixture";
import {
  addTestsClient,
  assertClientAccess,
  assertClientName,
  assertClientSlug,
  assertClientUris,
  describeStoreFailure,
  disableClient,
  grantClientRole,
  reportClient,
  retirePreviousSecret,
  rotateClient,
  updateClient,
} from "./client";

function refusalOf(check: () => void): [string, string] | null {
  try {
    check();
    return null;
  } catch (cause) {
    return cause instanceof CliError ? [cause.kind, cause.message] : ["not a CliError", String(cause)];
  }
}

describe("assertClientSlug()", () => {
  it("admits lowercase letters, digits and inner hyphens", () => {
    for (const slug of ["notes", "task-forge", "a", "app2", "9lives"]) expect(() => assertClientSlug(slug)).not.toThrow();
  });

  it("refuses an uppercase, edge-hyphened, spaced or over-long slug", () => {
    for (const slug of ["Notes", "-notes", "notes-", "my notes", "", "a".repeat(65)])
      expect(() => assertClientSlug(slug)).toThrow("is not a client slug");
  });
});

describe("assertClientUris()", () => {
  it("admits https devbox origins with a port", () => {
    expect(() => assertClientUris("--redirect-uri", ["https://task-forge.devbox.test:8443/auth/callback"], true)).not.toThrow();
  });

  it("refuses an empty required list, an http URI, userinfo and a repeat", () => {
    expect(() => assertClientUris("--redirect-uri", [], true)).toThrow("name at least one --redirect-uri");
    expect(() => assertClientUris("--redirect-uri", ["http://localhost:8787/cb"], true)).toThrow("is not https");
    expect(() => assertClientUris("--redirect-uri", ["https://u:p@app.test/cb"], true)).toThrow("with no fragment, userinfo, space or backslash");
    expect(() => assertClientUris("--redirect-uri", ["https://a;b.example/cb"], true)).toThrow("its host holds a character such as * or ;");
    expect(() => assertClientUris("--post-logout-uri", ["https://app.test/", "https://app.test/"], false)).toThrow("is named twice");
  });

  it("admits an empty list that is not required", () => {
    expect(() => assertClientUris("--post-logout-uri", [], false)).not.toThrow();
  });

  it("refuses an eleventh URI and a URI past 2048 characters", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `https://app.test/${i}`);
    expect(() => assertClientUris("--redirect-uri", eleven, true)).toThrow("name at most 10 --redirect-uris; 11 were named");
    expect(() => assertClientUris("--redirect-uri", [`https://app.test/${"x".repeat(2048)}`], true)).toThrow("is longer than 2048 characters");
  });
});

describe("assertClientName()", () => {
  it("refuses a blank name and one past 100 characters", () => {
    expect(() => assertClientName(" ")).toThrow("--name is empty");
    expect(() => assertClientName("n".repeat(101))).toThrow("--name is longer than 100 characters");
    expect(() => assertClientName("n".repeat(100))).not.toThrow();
  });
});

describe("assertClientAccess()", () => {
  it.each([
    ["an invite client with no role", "invite", undefined],
    ["an open client with a default role", "open", "member"],
    ["an open client with the longest default role", "open", "r".repeat(32)],
  ])("admits %s", (_name, policy, role) => {
    expect(refusalOf(() => assertClientAccess(policy, role))).toBeNull();
  });

  it.each([
    ["a policy neither open nor invite", "public", undefined, '--policy "public" is neither open nor invite'],
    ["a default role beside invite", "invite", "member", "--default-role is granted only by an open client; drop it, or pass --policy open"],
    [
      "an open client with no default role",
      "open",
      undefined,
      "--policy open needs --default-role, the role an account is granted the first time it signs in",
    ],
    [
      "an uppercase default role",
      "open",
      "Admin",
      '--default-role "Admin" is not a role: 1 to 32 lowercase letters, digits, dashes and underscores, starting with a letter',
    ],
    [
      "a default role past 32 characters",
      "open",
      "r".repeat(33),
      `--default-role "${"r".repeat(33)}" is not a role: 1 to 32 lowercase letters, digits, dashes and underscores, starting with a letter`,
    ],
  ])("refuses %s as invalid arguments, saying what to pass", (_name, policy, role, message) => {
    expect(refusalOf(() => assertClientAccess(policy, role))).toEqual(["invalid-args", message]);
  });
});

describe("the CLI and the admin registration form", () => {
  const URI = "https://notes.example.test/cb";
  const REGISTRATION = { name: "Notes", slug: "notes", redirectUris: [URI], postLogoutUris: [] as string[], policy: "invite" };
  type Registration = typeof REGISTRATION & { readonly defaultRole?: string | undefined };
  const LONG_URI = `https://notes.example.test/${"x".repeat(2049 - "https://notes.example.test/".length)}`;

  function cliAdmits(registration: Registration): boolean {
    try {
      assertClientSlug(registration.slug);
      assertClientName(registration.name);
      assertClientUris("--redirect-uri", registration.redirectUris, true);
      assertClientUris("--post-logout-uri", registration.postLogoutUris, false);
      assertClientAccess(registration.policy, registration.defaultRole);
      return true;
    } catch {
      return false;
    }
  }

  function adminAdmits(registration: Registration): boolean {
    return v.is(createAuthIssuerClientSchema(), {
      name: registration.name,
      slug: registration.slug,
      redirect_uris: registration.redirectUris.join("\n"),
      post_logout_uris: registration.postLogoutUris.join("\n"),
      access_policy: registration.policy,
      default_role: registration.defaultRole ?? "",
    });
  }

  it.each([
    ["a plain registration", {}, true],
    ["slug 9lives", { slug: "9lives" }, true],
    ["slug notes-", { slug: "notes-" }, false],
    ["a 100-character name", { name: "n".repeat(100) }, true],
    ["a 101-character name", { name: "n".repeat(101) }, false],
    ["ten redirect URIs", { redirectUris: Array.from({ length: 10 }, (_, i) => `${URI}/${i}`) }, true],
    ["eleven redirect URIs", { redirectUris: Array.from({ length: 11 }, (_, i) => `${URI}/${i}`) }, false],
    ["eleven post-logout URIs", { postLogoutUris: Array.from({ length: 11 }, (_, i) => `${URI}/${i}`) }, false],
    ["a 2048-character URI", { redirectUris: [LONG_URI.slice(0, 2048)] }, true],
    ["a 2049-character URI", { redirectUris: [LONG_URI] }, false],
    ["an open client with a default role", { policy: "open", defaultRole: "member" }, true],
    ["an open client with no default role", { policy: "open" }, false],
    ["an open client with an uppercase default role", { policy: "open", defaultRole: "Admin" }, false],
    ["a policy neither open nor invite", { policy: "public" }, false],
  ])("give %s the same verdict", (_name, change, admitted) => {
    const registration: Registration = { ...REGISTRATION, ...change };
    expect([cliAdmits(registration), adminAdmits(registration)]).toEqual([admitted, admitted]);
  });
});

describe("reportClient()", () => {
  it("carries no secret hash, only whether a previous secret is still accepted", () => {
    const client: AuthClient = {
      id: "01920000-0000-7000-8000-0000000000c1",
      slug: "notes",
      name: "Notes",
      redirectUris: ["https://notes.test/cb"],
      postLogoutUris: [],
      secretHash: new Uint8Array(32),
      previousSecretHash: new Uint8Array(32),
      disabledAt: null,
      access: { policy: "invite" },
      roles: [],
      createdAt: 1,
      updatedAt: 1,
    };

    const report = reportClient(client);

    expect(report).toEqual({
      id: client.id,
      slug: "notes",
      name: "Notes",
      redirectUris: ["https://notes.test/cb"],
      postLogoutUris: [],
      disabled: false,
      previousSecretValid: true,
      access: { policy: "invite" },
      roles: [],
    });
  });
});

describe("describeStoreFailure()", () => {
  it("names the cause after the store's own message", () => {
    expect(describeStoreFailure(new Error("auth store unavailable", { cause: new Error("D1 refused") }))).toBe(
      "auth store unavailable: D1 refused",
    );
    expect(describeStoreFailure(new Error("plain"))).toBe("plain");
  });
});

describe("a client write that does not land", () => {
  const SECRET = "A".repeat(43);
  const REDIRECT = "https://notes.example.test/cb";
  const MOVED = { redirectUris: ["https://notes.example.test/moved"], postLogoutUris: [] };
  const NO_ACCESS = { policy: undefined, defaultRole: undefined, roles: undefined };

  let d1: TestD1;

  beforeAll(async () => {
    d1 = await openIssuerD1();
  });

  afterAll(async () => {
    await d1.dispose();
    removeAuthRoots();
  });

  afterEach(() => d1.reset());

  async function registeredRun(): Promise<DbRunContext> {
    const run = await resolveDbContext(
      { target: "local", db: undefined, config: "wrangler.jsonc", env: undefined, root: authHostRoot(), json: false, yes: true },
      undefined,
      { io: authIo(d1) },
    );
    await addTestsClient(
      run,
      {
        id: undefined,
        slug: "notes",
        name: "Notes",
        redirectUris: [REDIRECT],
        postLogoutUris: [],
        policy: "invite",
        defaultRole: undefined,
        roles: [],
      },
      SECRET,
    );
    return run;
  }

  async function failureOf(write: Promise<unknown>): Promise<string> {
    return write.then(
      () => "reported as done",
      (cause: unknown) => (cause instanceof CliError ? `${cause.kind}: ${cause.message}` : `not a CliError: ${String(cause)}`),
    );
  }

  const failWrites = (table: string, event: "UPDATE" | "INSERT", raise: "ABORT, 'refused'") =>
    d1.binding.prepare(`CREATE TRIGGER fail_write BEFORE ${event} ON ${table} BEGIN SELECT RAISE(${raise}); END`).run();

  async function failureAsClientGoes(run: () => Promise<unknown>, nth = 1): Promise<string> {
    const batch = d1.binding.batch.bind(d1.binding);
    let batches = 0;
    const write = spyOn(d1.binding, "batch").mockImplementation(async (statements) => {
      batches += 1;
      if (batches === nth) await d1.binding.prepare("DELETE FROM auth_clients WHERE slug = 'notes'").run();
      return batch(statements);
    });
    return failureOf(run()).finally(() => write.mockRestore());
  }

  const WRITES: { write: string; what: string; arrange?: () => Promise<unknown>; run: (run: DbRunContext) => Promise<unknown> }[] = [
    { write: "disable", what: "disabling notes", run: (run) => disableClient(run, "notes") },
    { write: "update of the URIs", what: "replacing notes's URIs", run: (run) => updateClient(run, { slug: "notes", uris: MOVED, ...NO_ACCESS }) },
    {
      write: "update of the access",
      what: "setting notes's access",
      run: (run) => updateClient(run, { slug: "notes", uris: undefined, policy: "open", defaultRole: "member", roles: undefined }),
    },
    {
      write: "retiring of the previous secret",
      what: "retiring notes's previous secret",
      arrange: () => d1.binding.prepare("UPDATE auth_clients SET previous_secret_hash = secret_hash").run(),
      run: (run) => retirePreviousSecret(run, "notes"),
    },
  ];

  for (const { write, what, arrange, run } of WRITES) {
    it(`fails the ${write} that matched no row, because the client went after the read`, async () => {
      const context = await registeredRun();
      await arrange?.();
      expect(await failureAsClientGoes(() => run(context))).toBe(
        `external: ${what} on app-db (local) matched no row; the client went while this ran`,
      );
    });

    it(`fails the ${write} the database refused, naming its cause`, async () => {
      const context = await registeredRun();
      await arrange?.();
      await failWrites("auth_clients", "UPDATE", "ABORT, 'refused'");
      const failure = await failureOf(run(context));
      expect(failure).toStartWith(`external: ${what} on app-db (local) failed: `);
      expect(failure).toContain("refused");
    });
  }

  it("fails a rotation the database refused, setting no secret on the app", async () => {
    const context = await registeredRun();
    await failWrites("auth_clients", "UPDATE", "ABORT, 'refused'");
    const appRoot = relyingAppRoot();
    const delivery = { appRoot, remote: false, appEnv: undefined, secretName: "AUTH_CLIENT_SECRET" };
    expect(await failureOf(rotateClient(context, "notes", delivery))).toStartWith("external: rotating notes's secret on app-db (local) failed: ");
    expect(existsSync(join(appRoot, ".forge", "secrets", "provided.json"))).toBe(false);
  });

  it("fails a rotation whose client went after the read, setting no secret on the app", async () => {
    const context = await registeredRun();
    const appRoot = relyingAppRoot();
    const delivery = { appRoot, remote: false, appEnv: undefined, secretName: "AUTH_CLIENT_SECRET" };
    const failure = await failureAsClientGoes(() => rotateClient(context, "notes", delivery));
    expect(failure).toBe("external: rotating notes's secret on app-db (local) matched no row; the client went while this ran");
    expect(existsSync(join(appRoot, ".forge", "secrets", "provided.json"))).toBe(false);
  });

  it("fails an update whose URIs were replaced and whose access write matched no row, saying which part landed", async () => {
    const context = await registeredRun();
    const update = () => updateClient(context, { slug: "notes", uris: MOVED, policy: "open", defaultRole: "member", roles: undefined });
    expect(await failureAsClientGoes(update, 2)).toBe(
      "external: notes's URIs were replaced on app-db (local), but setting its access failed: it matched no row, so the client went while this ran. Run the same update again",
    );
  });

  it("fails a role grant the database refused, naming the account, the role and the client", async () => {
    const context = await registeredRun();
    await d1.binding
      .prepare(
        "INSERT INTO auth_users (id, email, email_key, email_verified_at, is_admin, created_at, updated_at) VALUES (x'01920000000070008000000000000001', 'ada@example.test', 'ada@example.test', 1, 0, 1, 1)",
      )
      .run();
    await failWrites("auth_client_grants", "INSERT", "ABORT, 'refused'");
    const failure = await failureOf(grantClientRole(context, { slug: "notes", email: "ada@example.test", role: "member" }));
    expect(failure).toStartWith("external: granting ada@example.test member on notes on app-db (local) failed: ");
  });
});
