import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-health/wrangler.jsonc", import.meta.url).pathname });

test("answers a health check after the request that started the held run has ended, and the one after it", async ({ served }) => {
  expect(await (await fetch(`${served.origin}/health/leave`)).text()).toBe("left");
  const answers = [];
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${served.origin}/health`);
    answers.push([res.status, await res.json().catch(() => null)]);
  }
  expect(answers).toEqual([
    [200, { ok: true, checks: { slow: true } }],
    [200, { ok: true, checks: { slow: true } }],
  ]);
});

test("reads the schema afresh after the request that started the shared read has ended", async ({ served }) => {
  expect(await (await fetch(`${served.origin}/schema/leave`)).text()).toBe("left");
  const answers = [];
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${served.origin}/schema`);
    answers.push([res.status, await res.json().catch(() => null)]);
  }
  expect(answers).toEqual([
    [200, { healthy: true }],
    [200, { healthy: true }],
  ]);
});
