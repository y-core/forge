const INFLATE_FLOOR = 64 * 1024;
const INFLATE_SLICE = 64 * 1024;

// One slice at a time, each awaited, so the runtime holds at most one slice's expansion ahead of the
// reader: a single whole write would leave it free to inflate far past `limit` before `cancel()`.
async function feed(writer: WritableStreamDefaultWriter<BufferSource>, deflated: Uint8Array<ArrayBuffer>): Promise<void> {
  for (let at = 0; at < deflated.length; at += INFLATE_SLICE) await writer.write(deflated.subarray(at, at + INFLATE_SLICE));
  await writer.close();
}

/** One `/FlateDecode` payload back as the bytes it was deflated from, canceled once it passes `limit`. @internal */
export async function inflate(
  deflated: Uint8Array<ArrayBuffer>,
  limit = Number.POSITIVE_INFINITY,
  refusal = `a stream inflates past the ${limit}-byte limit`,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new DecompressionStream("deflate");
  feed(stream.writable.getWriter(), deflated).catch(() => undefined);
  const reader = stream.readable.getReader();
  let out = new Uint8Array(Math.min(limit, Math.max(INFLATE_FLOOR, deflated.length)));
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out.subarray(0, at);
    const end = at + value.length;
    if (end > limit) {
      await reader.cancel();
      throw new Error(refusal);
    }
    if (end > out.length) {
      const grown = new Uint8Array(Math.min(limit, Math.max(end, out.length * 2)));
      grown.set(out.subarray(0, at));
      out = grown;
    }
    out.set(value, at);
    at = end;
  }
}
