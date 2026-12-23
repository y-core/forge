import type { RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "../context/accessor";
import { FORM_MAX_BYTES_DEFAULT } from "./config";
import type { ParseFormDataOptions, ReadonlyFormData } from "./types";

interface ParsedBody {
  formData: ReadonlyFormData;
  size: number;
}

interface CachedParse {
  parsed: Promise<ParsedBody>;
  meteredAt: number | null;
}

const parseCtx = createContextVar<CachedParse | null>("formParse");

const CAP_CONFLICT_CODE = "form/body-cap-conflict";
const REFUSED_CODE = "form/body-refused";
const LOST_CODE = "form/body-lost";

/** Throws unless `maxBytes` is a whole number of at least one byte, naming `operation` as the function the consumer called. @internal */
export function assertFormMaxBytes(operation: string, maxBytes: number | undefined): void {
  if (maxBytes === undefined) return;
  if (!Number.isInteger(maxBytes)) throw new Error(`${operation}: maxBytes is ${maxBytes}, which is not a whole number.`);
  if (maxBytes < 1)
    throw new Error(`${operation}: maxBytes is ${maxBytes}, below the 1-byte floor — a zero ceiling refuses every form with a body.`);
}

function tooLarge(maxBytes: number): Error & { status: number } {
  return Object.assign(new Error(`Form body exceeds ${maxBytes} byte limit`), { status: 413, code: REFUSED_CODE });
}

function malformed(cause: unknown): Error & { status: number } {
  const message = "Form body is not form data its Content-Type describes — send multipart/form-data or application/x-www-form-urlencoded.";
  return Object.assign(new Error(message, { cause }), { status: 400, code: REFUSED_CODE });
}

function bodyLost(cause: unknown): Error & { code: string } {
  return Object.assign(new Error("Form body stopped arriving before its end, because the client left.", { cause }), { code: LOST_CODE });
}

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null | undefined)?.code;
}

function capConflict(meteredAt: number, maxBytes: number): Error & { code: string } {
  return Object.assign(
    new Error(
      `Form body was metered at ${meteredAt} bytes by an earlier parseFormData caller on this request and refused, so this ${maxBytes}-byte request cannot be served: the stream is gone. Raise the earlier caller's maxBytes — usually the CSRF policy's — to at least ${maxBytes}.`,
    ),
    { code: CAP_CONFLICT_CODE },
  );
}

/** Whether `error` is the misconfiguration a later, larger `maxBytes` hits against an already-refused body, rather than an oversize submission. @public */
export function isFormCapConflict(error: unknown): boolean {
  return codeOf(error) === CAP_CONFLICT_CODE;
}

/** Whether `error` is `parseFormData`'s for a body whose client left before it had all arrived. @internal */
export function isFormBodyLost(error: unknown): boolean {
  return codeOf(error) === LOST_CODE;
}

/** The status `parseFormData` refused a submission's body with, or `null` for any other error. @internal */
export function formRefusalStatus(error: unknown): 400 | 413 | null {
  return codeOf(error) === REFUSED_CODE ? (error as { status: 400 | 413 }).status : null;
}

function meteringCap(req: Request, maxBytes: number): number | null {
  if (req.body !== null) return maxBytes;
  const contentLength = req.headers.get("content-length");
  return contentLength !== null && Number.isFinite(Number(contentLength)) ? maxBytes : null;
}

async function parseWithByteLimit(req: Request, maxBytes: number): Promise<ParsedBody> {
  const contentLength = req.headers.get("content-length");
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (Number.isFinite(length) && length > maxBytes) throw tooLarge(maxBytes);
  }

  if (!req.body) return { formData: await req.formData().catch((cause: unknown) => Promise.reject(malformed(cause))), size: 0 };

  // The streaming count, not `Content-Length`, is what caps a chunked body whose header is absent or lying.
  let seen = 0;
  let failure: Error | undefined;
  // A reader, because only the read itself tells a client that left from a body that does not parse.
  const reader = req.body.getReader();
  const metered = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const step = await reader.read().catch((cause: unknown) => {
        failure = bodyLost(cause);
        throw failure;
      });
      if (step.done) return controller.close();
      seen += step.value.byteLength;
      if (seen <= maxBytes) return controller.enqueue(step.value);
      failure = tooLarge(maxBytes);
      controller.error(failure);
      await reader.cancel(failure).catch(() => {});
    },
    cancel: (reason) => reader.cancel(reason),
  });
  try {
    // A `Response`, not a `Request`, wraps the metered stream: no `duplex` option is needed.
    const formData = await new Response(metered, { headers: req.headers }).formData();
    return { formData, size: seen };
  } catch (cause) {
    throw failure ?? malformed(cause);
  }
}

/** Reads the request body as form data once per request, capped at `maxBytes`; throws an error whose `status` is `413` over the cap and `400` when the body is no form. @public */
export function parseFormData(
  // eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for form-data parsing
  context: RequestContext<any, any>,
  options: ParseFormDataOptions = {},
): Promise<ReadonlyFormData> {
  const req = context.request;
  const maxBytes = options.maxBytes ?? FORM_MAX_BYTES_DEFAULT;
  assertFormMaxBytes("parseFormData", maxBytes);
  let cached = parseCtx.getOptional(context) ?? null;
  if (!cached) {
    cached = { parsed: parseWithByteLimit(req, maxBytes), meteredAt: meteringCap(req, maxBytes) };
    // Pre-attached so a cache entry nobody awaits cannot surface as an unhandled rejection.
    cached.parsed.catch(() => {});
    parseCtx.set(context, cached);
  }
  const entry = cached;
  return entry.parsed.then(
    (parsed) => {
      if (parsed.size > maxBytes) throw tooLarge(maxBytes);
      return parsed.formData;
    },
    (error: unknown) => {
      const refused = (error as { status?: unknown } | null | undefined)?.status === 413;
      // `bodyUsed: false` means the refusal came off the `Content-Length` header and never opened the
      // stream, so dropping the cached rejection lets a later, larger cap meter the body for itself.
      if (refused && !req.bodyUsed) {
        if (parseCtx.getOptional(context) === entry) parseCtx.set(context, null);
        throw error;
      }
      if (refused && entry.meteredAt !== null && maxBytes > entry.meteredAt) {
        throw capConflict(entry.meteredAt, maxBytes);
      }
      throw error;
    },
  );
}
