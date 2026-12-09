import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-health/wrangler.jsonc", import.meta.url).pathname });

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test("answers a request awaiting the held run after the request that started it is canceled", async ({ served }) => {
  const dropped = fetch(`${served.origin}/canceled/drop`).then((res) => res.text());
  await pause(150);
  const second = fetch(`${served.origin}/canceled/health`, { signal: AbortSignal.timeout(10_000) });

  expect(await dropped).toBe("aborted");
  const res = await second;
  expect([res.status, await res.json()]).toEqual([200, { ok: true, checks: { slow: true } }]);
  expect(await (await fetch(`${served.origin}/canceled/runs`)).json()).toEqual({ runs: 2, starterAborted: true });
});
