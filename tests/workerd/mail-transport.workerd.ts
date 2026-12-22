// Bun's `fetch` accepts `redirect: "error"`, which workerd refuses outright, so the co-located suite cannot see a
// send that never leaves the Worker; this runs the transport inside workerd against a stub provider.
import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-mail/wrangler.jsonc", import.meta.url).pathname });

test("sends a message the provider accepts with 202", async ({ served }) => {
  const res = await fetch(`${served.origin}/send/202`);
  expect(await res.json()).toEqual({ ok: true });
});

for (const status of [302, 307]) {
  test(`refuses a ${status} from the provider as unknown, without following it`, async ({ served }) => {
    const res = await fetch(`${served.origin}/send/${status}`);
    expect(await res.json()).toEqual({ ok: false, failure: "unknown", status });
  });
}
