import { request } from "node:http";

import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-r2-encoding/wrangler.jsonc", import.meta.url).pathname });

const TEXT = "a gzip-stored object, served once compressed";

function readWire(url: string): Promise<{ encoding: string | string[] | undefined; wire: Blob }> {
  return new Promise((resolve, reject) => {
    // `fetch` decodes a gzip body itself, so the wire bytes are read through `node:http`, which leaves them as sent.
    const sent = request(new URL(url), { headers: { "accept-encoding": "gzip" } });
    sent.on("response", (res) => {
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      res.on("data", (chunk) => chunks.push(chunk as unknown as Uint8Array<ArrayBuffer>));
      res.on("end", () => resolve({ encoding: res.headers["content-encoding"], wire: new Blob(chunks) }));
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

test("answers a HEAD with the stored object's length and encoding and no body", async ({ served }) => {
  expect(await (await fetch(`${served.origin}/seed?text=${encodeURIComponent(TEXT)}`)).text()).toBe("seeded");
  const res = await fetch(`${served.origin}/serve`, { method: "HEAD", headers: { "accept-encoding": "gzip" } });
  const stored = (await readWire(`${served.origin}/serve`)).wire.size;
  expect([res.status, res.headers.get("content-length"), res.headers.get("content-encoding")]).toEqual([200, String(stored), "gzip"]);
});
