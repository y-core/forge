import { pdfEncoder } from "./objects";

// Bytes are not re-encoded: UTF-8 would rewrite every byte from 0x80 up and shift every offset after it.
/** One stream deflated, as the bytes a `/FlateDecode` entry then declares. @internal */
export async function deflate(stream: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const compressor = new CompressionStream("deflate");
  const written = new Blob([typeof stream === "string" ? pdfEncoder.encode(stream) : stream]).stream().pipeThrough(compressor);
  return new Uint8Array(await new Response(written).arrayBuffer());
}
