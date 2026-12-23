import { afterAll, describe, expect, it } from "bun:test";

import { CliError } from "../cli/errors";
import { resolveDbContext } from "../db/context";
import { cfEnvelope, cfRefusal, createFakeDbIo, REMOTE_ENV } from "../db/db.fixture";
import type { FakeDbIo } from "../db/db.fixture";
import { authHostRoot, localSecret, relyingAppRoot, removeAuthRoots } from "./auth.fixture";
import { assertAppSecretUnset, assertDeliverable, deliverClientSecret } from "./deliver";
import type { ClientSecretDelivery } from "./types";

const SECRET = "c2VjcmV0LXZhbHVlLXRoYXQtbXVzdC1uZXZlci1wcmludA";

afterAll(removeAuthRoots);

function runOn(io: FakeDbIo) {
  return resolveDbContext(
    { target: "local", db: undefined, config: "wrangler.jsonc", env: undefined, root: authHostRoot(), json: false, yes: false },
    undefined,
    { io },
  );
}

function delivery(appRoot: string, over: Partial<ClientSecretDelivery> = {}): ClientSecretDelivery {
  return { appRoot, remote: false, appEnv: undefined, secretName: "AUTH_CLIENT_SECRET", ...over };
}

describe("assertDeliverable()", () => {
  it("admits an app declaring the secret as provided", async () => {
    expect(await assertDeliverable(delivery(relyingAppRoot()), await runOn(createFakeDbIo()))).toBeUndefined();
  });

  it("refuses an app declaring no such provided secret", async () => {
    await expect(assertDeliverable(delivery(relyingAppRoot(false)), await runOn(createFakeDbIo()))).rejects.toThrow(
      "declares no provided secret AUTH_CLIENT_SECRET",
    );
  });

  it("refuses a directory holding no wrangler config", async () => {
    await expect(assertDeliverable(delivery(authHostRoot().concat("/missing")), await runOn(createFakeDbIo()))).rejects.toThrow("--app");
  });

  it("refuses a deployed Worker's secret inside a workspace", async () => {
    const io = createFakeDbIo({}, { env: { ...REMOTE_ENV, IS_SANDBOX: "1" } });
    await expect(assertDeliverable(delivery(relyingAppRoot(), { remote: true }), await runOn(io))).rejects.toThrow("never from a workspace");
  });
});

describe("assertDeliverable() under a remote delivery", () => {
  it.each([
    { appEnv: undefined, scriptName: "notes" },
    { appEnv: "staging", scriptName: "notes-staging" },
  ])("answers the deployed Worker $scriptName, the one --app-env names or the top level", async ({ appEnv, scriptName }) => {
    const target = await assertDeliverable(delivery(relyingAppRoot(), { remote: true, appEnv }), await runOn(createFakeDbIo()));

    expect(target?.scriptName).toBe(scriptName);
  });

  it.each([
    { appEnv: "production", refusal: "--app-env production is not an environment" },
    { appEnv: "dev", refusal: "--app-env dev is served only by `forge cf dev` and never deployed" },
  ])("refuses --app-env $appEnv, which no deployed Worker answers", async ({ appEnv, refusal }) => {
    await expect(assertDeliverable(delivery(relyingAppRoot(), { remote: true, appEnv }), await runOn(createFakeDbIo()))).rejects.toThrow(refusal);
  });
});

describe("assertAppSecretUnset()", () => {
  const target = { env: null, prefix: "", scriptName: "notes", compatibilityDate: undefined, accountId: undefined };

  function answering(reply: () => Response): FakeDbIo {
    const io = createFakeDbIo();
    io.restRules.push({ match: (url) => new URL(url).pathname.endsWith("/workers/scripts/notes/secrets"), reply });
    return io;
  }

  it.each([
    { what: "holds other secrets only", reply: () => cfEnvelope([{ name: "OTHER_KEY", type: "secret_text" }]) },
    { what: "holds no secret", reply: () => cfEnvelope([]) },
    { what: "is not deployed yet", reply: () => cfRefusal(10007, "workers.api.error.script_not_found", 404) },
  ])("admits a Worker that $what", async ({ reply }) => {
    const io = answering(reply);

    await assertAppSecretUnset(target, "AUTH_CLIENT_SECRET", await runOn(io));

    expect(io.restCalls.map((call) => [call.method, new URL(call.url).pathname])).toEqual([
      ["GET", "/client/v4/accounts/acct/workers/scripts/notes/secrets"],
    ]);
  });

  it("refuses a Worker already holding the secret as an invalid-args error", async () => {
    const io = answering(() => cfEnvelope([{ name: "AUTH_CLIENT_SECRET", type: "secret_text" }]));

    await expect(assertAppSecretUnset(target, "AUTH_CLIENT_SECRET", await runOn(io))).rejects.toMatchObject({
      kind: "invalid-args",
      message: expect.stringContaining("notes already holds AUTH_CLIENT_SECRET"),
    });
  });

  it("names a failed read as an external error", async () => {
    const io = answering(() => cfRefusal(10000, "Authentication error", 403));

    await expect(assertAppSecretUnset(target, "AUTH_CLIENT_SECRET", await runOn(io))).rejects.toMatchObject({
      kind: "external",
      message: expect.stringContaining("reading the secret names of notes failed"),
    });
  });
});

describe("assertAppSecretUnset() on a refusal that echoes the request", () => {
  it("names the failed read without quoting Cloudflare's message", async () => {
    const io = createFakeDbIo();
    const echoed = "GET /workers/scripts/notes/secrets x-request-body: c2VjcmV0";
    io.restRules.push({ match: (url) => new URL(url).pathname.endsWith("/secrets"), reply: () => cfRefusal(10021, echoed, 400) });
    const target = { env: null, prefix: "", scriptName: "notes", compatibilityDate: undefined, accountId: undefined };

    const refused = await assertAppSecretUnset(target, "AUTH_CLIENT_SECRET", await runOn(io)).then(
      () => "admitted",
      (cause: unknown) => (cause instanceof CliError ? `${cause.kind}: ${cause.message}` : "not a CliError"),
    );

    expect(refused).toStartWith("external: reading the secret names of notes failed: ");
    expect(refused).toContain("message withheld");
    expect(refused).not.toContain("x-request-body");
  });
});

describe("deliverClientSecret()", () => {
  it("sets the secret in the app's provided.json through `forge cf secret set`, answering its line without the value", async () => {
    const app = relyingAppRoot();

    const line = await deliverClientSecret(SECRET, delivery(app), await runOn(createFakeDbIo()));

    expect(localSecret(app)).toBe(SECRET);
    expect(line).toBe("set AUTH_CLIENT_SECRET in .forge/secrets/provided.json");
  });
});
