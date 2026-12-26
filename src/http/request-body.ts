import { err, ok } from "../result/result";
import type { Result } from "../result/types";
import type { BodyMeter, RequestBodyFailure, RequestBodyOptions } from "./types";

const LOST_CODE = "http/body-lost";

/** The error to throw for a body whose client left before it had all arrived, which the app's error boundary answers `499` without a record. @internal */
export function createBodyLostError(cause: unknown): Error & { code: string } {
  return Object.assign(new Error("The request body stopped arriving before its end, because the client left.", { cause }), { code: LOST_CODE });
}

/** Whether `error` is `createBodyLostError`'s. @internal */
export function isBodyLost(error: unknown): boolean {
  return (error as { code?: unknown } | null | undefined)?.code === LOST_CODE;
}

const TOO_LARGE: RequestBodyFailure = { reason: "too-large", status: 413 };

/** Whether the request's `Content-Length` declares more than `maxBytes`. @internal */
export function isDeclaredOverCap(request: Request, maxBytes: number): boolean {
  const contentLength = request.headers.get("content-length");
  if (contentLength === null) return false;
  const length = Number(contentLength);
  return Number.isFinite(length) && length > maxBytes;
}

/** Locks `body` to one reader that counts what arrives against `maxBytes`. @internal */
export function createBodyMeter(body: ReadableStream<Uint8Array>, maxBytes: number): BodyMeter {
  // A reader, because only the read itself tells a client that left from a body that does not parse.
  const reader = body.getReader();
  let seen = 0;
  return {
    size: () => seen,
    async read() {
      try {
        const step = await reader.read();
        if (step.done) return ok(null);
        seen += step.value.byteLength;
        return seen > maxBytes ? err(TOO_LARGE) : ok(step.value);
      } catch (cause) {
        return err({ reason: "lost", status: 499, cause });
      }
    },
    cancel: (reason) => reader.cancel(reason),
  };
}

function joinChunks(chunks: readonly Uint8Array[], size: number): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

async function collectBody(request: Request, maxBytes: number): Promise<Result<Uint8Array<ArrayBuffer>, RequestBodyFailure>> {
  if (isDeclaredOverCap(request, maxBytes)) return err(TOO_LARGE);
  if (request.body === null) return ok(new Uint8Array(0));
  const meter = createBodyMeter(request.body, maxBytes);
  const chunks: Uint8Array[] = [];
  while (true) {
    const step = await meter.read();
    if (!step.ok) {
      // Not awaited: a cloned request's cancel settles only once both branches cancel.
      if (step.error.reason === "too-large") meter.cancel(step.error.reason).catch(() => {});
      return step;
    }
    if (step.data === null) return ok(joinChunks(chunks, meter.size()));
    chunks.push(step.data);
  }
}

/** Reads a request body as bytes, refusing one over `maxBytes` by its declared length or as it streams, before the rest is buffered; throws on a body already read. @public */
export function readRequestBody(request: Request, options: RequestBodyOptions): Promise<Result<Uint8Array<ArrayBuffer>, RequestBodyFailure>> {
  const { maxBytes } = options;
  if (!Number.isInteger(maxBytes)) throw new Error(`readRequestBody: maxBytes is ${maxBytes}, which is not a whole number.`);
  if (maxBytes < 1)
    throw new Error(`readRequestBody: maxBytes is ${maxBytes}, below the 1-byte floor — a zero ceiling refuses every request with a body.`);
  if (request.bodyUsed || request.body?.locked === true)
    throw new Error("readRequestBody: the body was already read, or a reader holds it — a request body is readable once.");
  return collectBody(request, maxBytes);
}
