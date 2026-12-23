import { utf8Encode } from "../crypto/primitives/bytes";

/** A form POST to `url` whose client leaves after the first chunk, aborting the request's signal only when `abortsSignal` is true. */
export function lostFormRequest(url: string, abortsSignal: boolean): Request {
  const client = new AbortController();
  let chunks = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunks += 1;
      if (chunks === 1) return controller.enqueue(utf8Encode("name=Al"));
      if (abortsSignal) client.abort();
      controller.error(new Error("connection lost"));
    },
  });
  const headers = { "content-type": "application/x-www-form-urlencoded" };
  return new Request(url, { method: "POST", headers, body, duplex: "half", signal: client.signal } as RequestInit);
}
