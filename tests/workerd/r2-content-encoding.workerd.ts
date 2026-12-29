import { request } from "node:http";

import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-r2-encoding/wrangler.jsonc", import.meta.url).pathname });

const TEXT = "a gzip-stored object, served once compressed";

interface WireAnswer {
  readonly encoding: string | string[] | undefined;
  readonly chain: string | string[] | undefined;
  readonly wire: Blob;
}

function readWire(url: string): Promise<WireAnswer> {
  return new Promise((resolve, reject) => {
    // `fetch` decodes a gzip body itself, so the wire bytes are read through `node:http`, which leaves them as sent.
    const sent = request(new URL(url), { headers: { "accept-encoding": "gzip" } });
    sent.on("response", (res) => {
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      res.on("data", (chunk) => chunks.push(chunk as unknown as Uint8Array<ArrayBuffer>));
      res.on("end", () => resolve({ encoding: res.headers["content-encoding"], chain: res.headers["x-chain"], wire: new Blob(chunks) }));
    });
    sent.on("error", reject);
    sent.end();
  });
}

const gunzip = (wire: Blob): Promise<string> => new Response(wire.stream().pipeThrough(new DecompressionStream("gzip"))).text();

test("serves a gzip-stored object compressed once, so one gunzip restores the stored text", async ({ served }) => {
  expect(await (await fetch(`${served.origin}/seed?text=${encodeURIComponent(TEXT)}`)).text()).toBe("seeded");
  const { encoding, wire } = await readWire(`${served.origin}/serve`);
  expect({ encoding, text: await gunzip(wire) }).toEqual({ encoding: "gzip", text: TEXT });
});

for (const [name, path] of [
  ["a route behind middleware that rebuilds the response", "/app/serve"],
  ["a route whose own middleware builds a new response inside forge's", "/app/rewrapped"],
  ["a route whose own middleware clones the response and returns the original", "/app/cloned"],
  ["an `onError` answer, which gains the baseline headers", "/app/failed"],
] as const) {
  test(`serves a gzip-stored object compressed once from ${name}`, async ({ served }) => {
    expect(await (await fetch(`${served.origin}/seed?text=${encodeURIComponent(TEXT)}`)).text()).toBe("seeded");
    const { encoding, chain, wire } = await readWire(`${served.origin}${path}`);
    expect({ encoding, chain, text: await gunzip(wire) }).toEqual({ encoding: "gzip", chain: "seen", text: TEXT });
  });
}

test("answers a HEAD with the stored object's length and encoding and no body", async ({ served }) => {
  expect(await (await fetch(`${served.origin}/seed?text=${encodeURIComponent(TEXT)}`)).text()).toBe("seeded");
  const res = await fetch(`${served.origin}/serve`, { method: "HEAD", headers: { "accept-encoding": "gzip" } });
  const stored = (await readWire(`${served.origin}/serve`)).wire.size;
  expect([res.status, res.headers.get("content-length"), res.headers.get("content-encoding")]).toEqual([200, String(stored), "gzip"]);
});
