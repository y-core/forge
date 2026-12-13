import { serveWorker } from "../../src/testing/harness";
import { expect, test } from "./harness.fixture";

const phaseConfig = new URL("../fixtures/harness-phase/wrangler.jsonc", import.meta.url).pathname;
const formConfig = new URL("../fixtures/workers-form/wrangler.jsonc", import.meta.url).pathname;

test("serves env.test where the config declares it, so the Worker sees env.test's vars and not the top level's", async () => {
  const { harness, origin } = await serveWorker({ config: phaseConfig });
  try {
    const res = await fetch(origin);

    expect(await res.json()).toEqual({ phase: "test", testOnly: "declared-in-env-test" });
  } finally {
    await harness.close();
  }
});

test("names a Worker served from env.test `<name>-test`, the name wrangler gives that environment", async () => {
  const { harness } = await serveWorker({ config: formConfig, with: [{ config: phaseConfig }] });
  try {
    const env = await harness.getWorker<{ PHASE: string; TEST_ONLY: string }>("harness-phase-test").getEnv();

    expect([env.PHASE, env.TEST_ONLY]).toEqual(["test", "declared-in-env-test"]);
  } finally {
    await harness.close();
  }
});
