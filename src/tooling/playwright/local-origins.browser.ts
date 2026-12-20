import { expect, test } from "@playwright/test";

const config = new URL("../../../tests/fixtures/auth-d1/wrangler.jsonc", import.meta.url).pathname;
const entry = new URL("../../../tests/fixtures/harness-entry/worker.ts", import.meta.url).pathname;

test.use({ ignoreHTTPSErrors: true });

test("the remote browser reaches two local Workers, each on its own *.localhost host", async ({ page }) => {
  // Imported after the browser connects, as a later spec in the same worker imports wrangler.
  const { serveWorker } = await import("../../testing/harness");
  const app = await serveWorker({ config, entry, protocol: "https", vars: { MODE: "app" } });
  try {
    const auth = await serveWorker({ config, entry, protocol: "https", vars: { MODE: "auth" } });
    try {
      const appOrigin = `https://app.localhost:${new URL(app.origin).port}`;
      const authOrigin = `https://auth.localhost:${new URL(auth.origin).port}`;
      const modeAt = async (origin: string): Promise<unknown> => {
        const response = await page.goto(`${origin}/`);
        return [response?.status(), ((await response?.json()) as { mode?: unknown } | undefined)?.mode];
      };
      expect({ app: await modeAt(appOrigin), auth: await modeAt(authOrigin) }).toEqual({ app: [200, "app"], auth: [200, "auth"] });
    } finally {
      await auth.harness.close();
    }
  } finally {
    await app.harness.close();
  }
});
