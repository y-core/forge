import { afterAll, describe, expect, it } from "bun:test";

import { resolveDbContext } from "../db/context";
import { createFakeDbIo, REMOTE_ENV } from "../db/db.fixture";
import type { FakeDbIo } from "../db/db.fixture";
import { authHostRoot, localSecret, relyingAppRoot, removeAuthRoots } from "./auth.fixture";
import { assertDeliverable, deliverClientSecret } from "./deliver";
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

describe("deliverClientSecret()", () => {
  it("sets the secret in the app's provided.json through `forge cf secret set`, answering its line without the value", async () => {
    const app = relyingAppRoot();

    const line = await deliverClientSecret(SECRET, delivery(app), await runOn(createFakeDbIo()));

    expect(localSecret(app)).toBe(SECRET);
    expect(line).toBe("set AUTH_CLIENT_SECRET in .forge/secrets/provided.json");
  });
});
