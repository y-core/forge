import { createR2Backend } from "../../../src/storage/r2/r2-backend";
import { serveObject } from "../../../src/storage/r2/serve";
import type { R2Bucket } from "../../../src/storage/r2/types";

interface Env {
  ASSETS: R2Bucket;
}

const KEY = "notes.txt";

async function gzip(text: string): Promise<ArrayBuffer> {
  const compressed = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(compressed).arrayBuffer();
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/seed") {
      const text = url.searchParams.get("text") ?? "";
      await env.ASSETS.put(KEY, await gzip(text), { httpMetadata: { contentType: "text/plain", contentEncoding: "gzip" } });
      return new Response("seeded");
    }
    return serveObject(createR2Backend(env.ASSETS), request, KEY);
  },
};
