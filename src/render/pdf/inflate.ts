const INFLATE_FLOOR = 64 * 1024;
const INFLATE_SLICE = 64 * 1024;

async function feed(writer: WritableStreamDefaultWriter<BufferSource>, deflated: Uint8Array<ArrayBuffer>): Promise<void> {
  // One awaited slice at a time: a single whole write leaves the runtime free to inflate far past `limit` before `cancel()`.
  for (let at = 0; at < deflated.length; at += INFLATE_SLICE) await writer.write(deflated.subarray(at, at + INFLATE_SLICE));
  await writer.close();
}

/** One `/FlateDecode` payload handed to `visit` a slice at a time, canceled once it passes `limit`; answers its inflated length. @internal */
export async function scanInflated(
  deflated: Uint8Array<ArrayBuffer>,
  limit: number,
  refusal: string,
  visit: (slice: Uint8Array, at: number) => void,
): Promise<number> {
  const stream = new DecompressionStream("deflate");
  feed(stream.writable.getWriter(), deflated).catch(() => undefined);
  const reader = stream.readable.getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return at;
    const end = at + value.length;
    if (end > limit) {
      await reader.cancel();
      throw new Error(refusal);
    }
    visit(value, at);
    at = end;
  }
}

/** One `/FlateDecode` payload back as the bytes it was deflated from, in a buffer of exactly their length, canceled once it passes `limit`. @internal */
export async function inflate(
  deflated: Uint8Array<ArrayBuffer>,
  limit = Number.POSITIVE_INFINITY,
  refusal = `a stream inflates past the ${limit}-byte limit`,
): Promise<Uint8Array<ArrayBuffer>> {
  let out = new Uint8Array(Math.min(limit, Math.max(INFLATE_FLOOR, deflated.length)));
  const length = await scanInflated(deflated, limit, refusal, (slice, at) => {
    const end = at + slice.length;
    if (end > out.length) {
      const grown = new Uint8Array(Math.min(limit, Math.max(end, out.length * 2)));
      grown.set(out.subarray(0, at));
      out = grown;
    }
    out.set(slice, at);
  });
  return length === out.length ? out : out.slice(0, length);
}
