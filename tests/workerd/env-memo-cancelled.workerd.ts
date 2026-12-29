import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-health/wrangler.jsonc", import.meta.url).pathname });

const read = async (url: string): Promise<unknown> => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  return [res.status, await res.json().catch(() => null)];
};

test("answers a request under a memoized env after the request that started the compute is canceled", async ({ served }) => {
  expect(await (await fetch(`${served.origin}/memo/drop`)).text()).toBe("aborted");
  expect(await read(`${served.origin}/memo`)).toEqual([200, { value: "object", computes: 2 }]);
});

test("resolves the auth services after the request that started reading the key ring is canceled", async ({ served }) => {
  expect(await (await fetch(`${served.origin}/services/drop`)).text()).toBe("aborted");
  expect(await read(`${served.origin}/services`)).toEqual([200, { algorithms: [-7], rings: 2 }]);
});
