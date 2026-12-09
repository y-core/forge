import { expect, test } from "@playwright/test";

import { type ServedWorker, serveWorker } from "../../src/testing/harness";

const configUrl = new URL("../fixtures/auth-ml-dsa/wrangler.jsonc", import.meta.url).pathname;
const FLAG = "webcrypto_modern_algorithms";

test.describe.configure({ mode: "serial", timeout: 120_000 });

test.describe("with webcrypto_modern_algorithms", () => {
  let served: ServedWorker | undefined;

  test.beforeAll(async () => {
    served = await serveWorker({ config: configUrl, compatibilityFlags: [FLAG] });
  });

  test.afterAll(async () => {
    await served?.harness.close();
  });

  test("resolves auth services listing ML-DSA-44, ML-DSA-65 and ML-DSA-87", async () => {
    const response = await fetch(`${served?.origin}/services`);

    expect([response.status, await response.json()]).toEqual([200, { algorithms: [-48, -49, -50] }]);
  });

  test("verifies the Bun-minted ML-DSA-65 signature, and refuses it over a message one bit changed", async () => {
    const response = await fetch(`${served?.origin}/verify`);

    expect(await response.json()).toEqual({ genuine: true, tampered: false });
  });
});

test.describe("without webcrypto_modern_algorithms", () => {
  let served: ServedWorker | undefined;

  test.beforeAll(async () => {
    served = await serveWorker({ config: configUrl });
  });

  test.afterAll(async () => {
    await served?.harness.close();
  });

  test("refuses at startup when ML-DSA is configured, naming the flag", async () => {
    const response = await fetch(`${served?.origin}/services`);

    expect([response.status, await response.json()]).toEqual([
      500,
      {
        error:
          "resolveAuthServices: COSE -48 (ML-DSA-44) is configured but this runtime cannot import an ML-DSA-44 key — add the `webcrypto_modern_algorithms` compatibility flag to the Worker, or drop -48 from `algorithms`",
      },
    ]);
  });

  test("refuses the ML-DSA-65 signature rather than throwing", async () => {
    const response = await fetch(`${served?.origin}/verify`);

    expect([response.status, await response.json()]).toEqual([200, { genuine: false, tampered: false }]);
  });
});
