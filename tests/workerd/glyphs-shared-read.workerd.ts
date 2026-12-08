import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-glyphs/wrangler.jsonc", import.meta.url).pathname });

test("reads the sprite after the request that started the shared read has ended, and the one after it", async ({ served }) => {
  expect(await (await fetch(`${served.origin}/leave`)).text()).toBe("left");
  const answers = [];
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${served.origin}/glyphs`, { signal: AbortSignal.timeout(10_000) });
    answers.push([res.status, await res.json().catch(() => null)]);
  }
  expect(answers).toEqual([
    [200, ["dot"]],
    [200, ["dot"]],
  ]);
});
