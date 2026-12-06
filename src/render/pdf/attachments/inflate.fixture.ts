/** What `run` settles to, with how many `DecompressionStream`s it opened, each write fed in, and the bytes produced. @internal */
export async function inflatedDuring<T>(run: () => Promise<T>): Promise<{ settled: T; produced: number; opened: number; fed: number[] }> {
  const Real = globalThis.DecompressionStream;
  let produced = 0;
  let opened = 0;
  const fed: number[] = [];
  class CountingDecompressionStream implements DecompressionStream {
    readonly writable: WritableStream<BufferSource>;
    readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;
    constructor(format: CompressionFormat) {
      const real = new Real(format);
      opened += 1;
      const sink = real.writable.getWriter();
      this.writable = new WritableStream<BufferSource>({
        write(chunk) {
          fed.push(chunk.byteLength);
          return sink.write(chunk);
        },
        close: () => sink.close(),
        abort: (reason) => sink.abort(reason),
      });
      this.readable = real.readable.pipeThrough(
        new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          transform(chunk, controller) {
            produced += chunk.length;
            controller.enqueue(chunk);
          },
        }),
      );
    }
  }
  globalThis.DecompressionStream = CountingDecompressionStream;
  try {
    return { settled: await run(), produced, opened, fed };
  } finally {
    globalThis.DecompressionStream = Real;
  }
}
